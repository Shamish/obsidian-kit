import { locale, tr } from "./i18n";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { locateObsidianCli, locateObsidianExe } from "./cli";
import {
  collectTags,
  extractOutline,
  parseFrontmatter,
  patchMarkdown,
  patchSection,
  type SectionOperation,
  type SectionPosition,
  sliceSection,
  updateFrontmatterProps,
} from "./markdown";
import {
  dominantNewline,
  normalizeRelPath,
  readTextExact,
  samePath,
  toNewline,
  vaultFile,
  within,
  writeTextPreservingNewline,
} from "./paths";
import { PreviewError, VERSION } from "./protocol";
import { noteResourceUri } from "./uris";
import { readSettings } from "./config";
import { defaultVault, listVaults, resolveVault, type VaultInfo } from "./vaults";
import {
  queryGraph,
  reindexFile,
  searchVault,
  syncVault,
  vaultIndexStats,
  type GraphOptions,
  type SearchOptions,
} from "../index/store";
import {
  getCompanionStatus,
  moveInCompanion,
} from "../server/bridge";

export type MutateWrapper = <T>(absPath: string, fn: () => Promise<T>) => Promise<T>;

const fileQueues = new Map<string, Promise<void>>();

function lockKey(absPath: string): string {
  const resolved = path.resolve(absPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export const withLocalFileLock: MutateWrapper = async (absPath, fn) => {
  const key = lockKey(absPath);
  const prev = fileQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate, () => gate);
  fileQueues.set(key, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (fileQueues.get(key) === tail) {
      fileQueues.delete(key);
    }
  }
};

async function mutateOrderedPair<T>(
  mutate: MutateWrapper,
  pathA: string,
  pathB: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (samePath(pathA, pathB)) {
    return await mutate(pathA, fn);
  }
  const keyA = lockKey(pathA);
  const keyB = lockKey(pathB);
  const [first, second] = keyA <= keyB ? [pathA, pathB] : [pathB, pathA];
  return await mutate(first, () => mutate(second, fn));
}

export function stripAtPrefix(raw: string): string {
  return (raw || "").trim().replace(/^@+/, "");
}

const SKIP_LS_DIRS = new Set([
  ".obsidian",
  ".git",
  ".trash",
  ".agents",
  ".claude",
  ".codex",
  ".claudian",
  ".pi",
  ".opencode",
  "node_modules",
]);

export function formatDateYmd(input?: string): string {
  if (input) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) {
      throw new Error(tr("Use YYYY-MM-DD for dates."));
    }
    const [y, m, d] = input.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (
      dt.getUTCFullYear() !== y ||
      dt.getUTCMonth() + 1 !== m ||
      dt.getUTCDate() !== d
    ) {
      throw new Error(tr("Invalid date: {0}", input));
    }
    return input;
  }
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDailyPattern(pattern: string, ymd: string): string {
  const [yyyy, mm, dd] = ymd.split("-");
  return pattern
    .replaceAll("YYYY", yyyy)
    .replaceAll("YY", yyyy.slice(2))
    .replaceAll("MM", mm)
    .replaceAll("DD", dd);
}

export function resolveDailyNoteRel(vault: VaultInfo, ymd: string): string {
  let folder = "";
  let format = "YYYY-MM-DD";

  const dailyJson = path.join(vault.path, ".obsidian", "daily-notes.json");
  const periodicJson = path.join(
    vault.path,
    ".obsidian",
    "plugins",
    "periodic-notes",
    "data.json",
  );

  let usedPeriodic = false;
  try {
    if (existsSync(periodicJson)) {
      const parsed = JSON.parse(readFileSync(periodicJson, "utf8")) as {
        daily?: { enabled?: boolean; folder?: string; format?: string };
      };
      if (
        parsed.daily &&
        (parsed.daily.enabled === true ||
          (parsed.daily.enabled !== false &&
            (parsed.daily.folder !== undefined || parsed.daily.format !== undefined)))
      ) {
        usedPeriodic = true;
        if (parsed.daily.folder) folder = parsed.daily.folder;
        if (parsed.daily.format) format = parsed.daily.format;
      }
    }
  } catch {
    // Ignore invalid periodic-notes config.
  }

  if (!usedPeriodic) {
    try {
      if (existsSync(dailyJson)) {
        const parsed = JSON.parse(readFileSync(dailyJson, "utf8")) as {
          folder?: string;
          format?: string;
        };
        if (parsed.folder) folder = parsed.folder;
        if (parsed.format) format = parsed.format;
      }
    } catch {
      // Ignore invalid daily-notes config.
    }
  }

  const filePart = formatDailyPattern(format, ymd);
  const raw = folder ? `${folder.replace(/\/+$/, "")}/${filePart}` : filePart;
  return normalizeRelPath(raw, "daily_path");
}

export function listFolderEntries(
  vaultRoot: string,
  folder: string,
  recursive: boolean,
  ext: string | undefined,
  limit: number,
) {
  const startAbs = folder ? vaultFile(vaultRoot, folder) : path.resolve(vaultRoot);
  if (!existsSync(startAbs)) {
    throw new Error(tr("Folder not found: {0}", folder || "/"));
  }
  const wantedExt = ext ? ext.replace(/^\./, "").toLowerCase() : null;
  const dirs: string[] = [];
  const files: Array<{ path: string; size: number; mtime: string }> = [];
  let truncated = false;

  const walk = (absDir: string) => {
    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.name.startsWith(".") || SKIP_LS_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(absDir, entry.name);
      if (!within(vaultRoot, full)) continue;
      const rel = path.relative(vaultRoot, full).replaceAll("\\", "/");
      if (entry.isDirectory()) {
        if (dirs.length + files.length >= limit) {
          truncated = true;
          return;
        }
        dirs.push(rel + "/");
        if (recursive) walk(full);
      } else if (entry.isFile()) {
        if (wantedExt && path.extname(entry.name).replace(/^\./, "").toLowerCase() !== wantedExt) {
          continue;
        }
        if (dirs.length + files.length >= limit) {
          truncated = true;
          return;
        }
        const st = statSync(full);
        files.push({
          path: rel,
          size: st.size,
          mtime: new Date(st.mtimeMs).toISOString(),
        });
      }
      if (truncated) return;
    }
  };

  walk(startAbs);
  return {
    folder: folder || "/",
    directories: dirs,
    files,
    total_returned: dirs.length + files.length,
    truncated,
  };
}

export function noteSummary(relPath: string, text: string) {
  const parsed = parseFrontmatter(text);
  const outline = extractOutline(text);
  const tags = collectTags(parsed.frontmatter, parsed.body);
  return {
    path: relPath,
    title: path.posix.basename(relPath, path.posix.extname(relPath)),
    frontmatter: parsed.frontmatter,
    headings: outline.headings,
    blocks: outline.blocks,
    tags,
  };
}

export async function opNoteRead(params: {
  vault?: string;
  path: string;
  compact?: boolean;
  format?: "markdown" | "outline" | "frontmatter" | "section";
  section_type?: "heading" | "block" | "frontmatter";
  target?: string;
  cwd?: string | null;
}) {
  const v = resolveVault(params.vault, params.cwd);
  const rel = normalizeRelPath(stripAtPrefix(params.path));
  const abs = vaultFile(v.path, rel);
  const text = await readTextExact(abs);
  const format = params.format ?? "markdown";

  const uri = noteResourceUri(v.alias, rel);

  if (format === "markdown") {
    return { vault: v.alias, path: rel, uri, content: text };
  }
  if (format === "frontmatter") {
    const parsed = parseFrontmatter(text);
    return {
      vault: v.alias,
      path: rel,
      uri,
      has_frontmatter: parsed.hasFrontmatter,
      frontmatter: parsed.frontmatter,
    };
  }
  if (format === "outline") {
    const outline = extractOutline(text);
    if (params.compact !== false) {
      const { headings, blocks, frontmatterFields } = outline;
      return { vault: v.alias, path: rel, headings, blocks, frontmatterFields };
    }
    return {
      vault: v.alias,
      path: rel,
      uri,
      ...outline,
    };
  }
  if (!params.section_type || !params.target) {
    throw new Error(tr("format='section' requires section_type and target."));
  }
  const value = sliceSection(text, params.section_type, params.target);
  if (value === null) {
    throw new Error(tr("Section not found: {0}:{1}", params.section_type, params.target));
  }
  return {
    vault: v.alias,
    path: rel,
    uri,
    section_type: params.section_type,
    target: params.target,
    value,
  };
}

export async function opNoteWrite(
  params: {
    vault?: string;
    path: string;
    content: string;
    mode?: "create" | "overwrite" | "append";
    force?: boolean;
    cwd?: string | null;
  },
  mutate: MutateWrapper = withLocalFileLock,
) {
  const v = resolveVault(params.vault, params.cwd);
  const rel = normalizeRelPath(stripAtPrefix(params.path));
  const abs = vaultFile(v.path, rel);
  const mode = params.mode ?? "overwrite";
  const effectiveMode = mode === "create" && params.force ? "overwrite" : mode;

  return await mutate(abs, async () => {
    await writeTextPreservingNewline(abs, params.content, effectiveMode);
    await reindexFile(v, rel);
    const st = await stat(abs);
    return {
      vault: v.alias,
      path: rel,
      mode: effectiveMode,
      bytes: st.size,
      indexed: true,
    };
  });
}

export async function opNotePatch(
  params: {
    vault?: string;
    path: string;
    operation: "replace" | "append" | "prepend" | SectionOperation;
    target_type: "heading" | "block" | "frontmatter" | "text";
    target: string;
    content?: string;
    title?: string;
    destination?: string;
    position?: SectionPosition;
    other?: string;
    content_type?: string;
    create_if_missing?: boolean;
    cwd?: string | null;
  },
  mutate: MutateWrapper = withLocalFileLock,
) {
  const v = resolveVault(params.vault, params.cwd);
  const rel = normalizeRelPath(stripAtPrefix(params.path));
  const abs = vaultFile(v.path, rel);

  return await mutate(abs, async () => {
    const before = await readTextExact(abs);
    let after: string;

    if (params.operation === "insert_section" || params.operation === "move_section" || params.operation === "swap_sections") {
      if (params.target_type !== "heading") throw new Error(tr("Section operations require target_type=heading"));
      after = patchSection(before, params.operation, params);
    } else if (typeof params.content !== "string") {
      throw new Error(tr("content is required for replace, append and prepend"));
    } else if (params.target_type === "text") {
      if (!params.target) {
        throw new Error(tr("target_type='text' requires a nonempty target."));
      }
      const escaped = params.target
        .replace(/[.*+?^{}()$|[\]\\]/g, "\\$&")
        .replace(/\r\n|\n/g, "(?:\\r\\n|(?<!\\r)\\n)");
      const pattern = new RegExp(escaped, "g");
      const match = pattern.exec(before);
      if (!match) {
        throw new Error(tr("The specified text was not found in the note."));
      }
      const firstIdx = match.index;
      const endIdx = firstIdx + match[0].length;
      pattern.lastIndex = firstIdx + 1;
      if (pattern.test(before)) {
        throw new Error(tr("The target occurs more than once. Include more surrounding text."));
      }
      const nl = dominantNewline(before);
      const payload = toNewline(params.content, nl);
      if (params.operation === "replace") {
        after =
          before.slice(0, firstIdx) +
          payload +
          before.slice(endIdx);
      } else if (params.operation === "prepend") {
        after = before.slice(0, firstIdx) + payload + before.slice(firstIdx);
      } else {
        after = before.slice(0, endIdx) + payload + before.slice(endIdx);
      }
    } else {
      after = patchMarkdown(before, {
        targetType: params.target_type,
        target: params.target,
        operation: params.operation,
        content: params.content,
        contentType: params.content_type,
        createTargetIfMissing: Boolean(params.create_if_missing),
      });
    }

    if (before !== after) {
      await writeFile(abs, after, "utf8");
      await reindexFile(v, rel);
    }
    return {
      vault: v.alias,
      path: rel,
      operation: params.operation,
      target_type: params.target_type,
      target: params.target,
      changed: before !== after,
    };
  });
}

export async function opNoteProps(
  params: {
    vault?: string;
    path: string;
    action?: "get" | "set" | "remove";
    props?: Record<string, unknown>;
    keys?: string[];
    cwd?: string | null;
  },
  mutate: MutateWrapper = withLocalFileLock,
) {
  const v = resolveVault(params.vault, params.cwd);
  const rel = normalizeRelPath(stripAtPrefix(params.path));
  const abs = vaultFile(v.path, rel);
  const action = params.action ?? "get";

  if (action === "get") {
    const text = await readTextExact(abs);
    const parsed = parseFrontmatter(text);
    return {
      vault: v.alias,
      path: rel,
      has_frontmatter: parsed.hasFrontmatter,
      frontmatter: parsed.frontmatter,
    };
  }

  return await mutate(abs, async () => {
    const text = await readTextExact(abs);
    const updated = updateFrontmatterProps(text, {
      set: action === "set" ? params.props || {} : undefined,
      remove: action === "remove" ? params.keys || [] : undefined,
    });
    if (text !== updated.text) {
      await writeFile(abs, updated.text, "utf8");
      await reindexFile(v, rel);
    }
    return {
      vault: v.alias,
      path: rel,
      after: updated.after,
      removed: updated.removed,
      not_found: updated.notFound,
    };
  });
}

export async function opNoteMove(
  params: {
    vault?: string;
    path: string;
    destination: string;
    allow_overwrite?: boolean;
    cwd?: string | null;
  },
  mutate: MutateWrapper = withLocalFileLock,
) {
  const v = resolveVault(params.vault, params.cwd);
  const srcRel = normalizeRelPath(stripAtPrefix(params.path), "path");
  const dstRel = normalizeRelPath(stripAtPrefix(params.destination), "destination");
  const srcAbs = vaultFile(v.path, srcRel);
  const dstAbs = vaultFile(v.path, dstRel);
  const allowOverwrite = Boolean(params.allow_overwrite);

  if (srcRel === dstRel) {
    return await mutate(srcAbs, async () => {
      if (!existsSync(srcAbs)) throw new Error(tr("File not found: {0}", srcRel));
      return {
        vault: v.alias,
        moved: srcRel,
        destination: dstRel,
        links_updated: false,
      };
    });
  }

  return await mutateOrderedPair(mutate, srcAbs, dstAbs, async () => {
    const companionResult = await moveInCompanion(
      v.path,
      srcRel,
      dstRel,
      allowOverwrite,
    ).catch((err) => {
      if (
        err instanceof PreviewError &&
        (err.code === "NOT_FOUND" || err.code === "CONFLICT")
      ) {
        throw err;
      }
      return null;
    });

    if (!companionResult) {
      if (!existsSync(srcAbs)) throw new Error(tr("File not found: {0}", srcRel));
      if (!samePath(srcAbs, dstAbs) && existsSync(dstAbs) && !allowOverwrite) {
        throw new Error(tr("Destination file already exists: {0}", dstRel));
      }
      await mkdir(path.dirname(dstAbs), { recursive: true });
      await rename(srcAbs, dstAbs);
    }

    if (companionResult?.linksUpdated) {
      await syncVault(v);
    } else {
      await reindexFile(v, srcRel);
      await reindexFile(v, dstRel);
    }
    return {
      vault: v.alias,
      moved: srcRel,
      destination: dstRel,
      links_updated: companionResult?.linksUpdated ?? false,
    };
  });
}

export async function opNoteDelete(
  params: {
    vault?: string;
    path: string;
    confirm: boolean;
    cwd?: string | null;
  },
  mutate: MutateWrapper = withLocalFileLock,
) {
  if (!params.confirm) {
    throw new Error(tr("Set confirm=true to delete the note."));
  }
  const v = resolveVault(params.vault, params.cwd);
  const rel = normalizeRelPath(stripAtPrefix(params.path));
  const abs = vaultFile(v.path, rel);

  return await mutate(abs, async () => {
    await unlink(abs);
    await reindexFile(v, rel);
    return { vault: v.alias, deleted: rel };
  });
}

export async function opVaultSearch(
  params: SearchOptions & { vault?: string; cwd?: string | null; compact?: boolean },
) {
  const v = resolveVault(params.vault, params.cwd);
  const result = await searchVault(v, {
    text: params.text,
    tag: params.tag,
    type: params.type,
    path_prefix: params.path_prefix,
    modified_after: params.modified_after,
    orphans: params.orphans,
    query: params.query,
    limit: params.limit ?? 25,
    context_length: params.context_length ?? 120,
  });
  return {
    vault: v.alias,
    ...result,
    results: params.compact !== false
      ? result.results.map(({ path, context }) => ({ path, context }))
      : result.results.map((r) => ({ ...r, uri: noteResourceUri(v.alias, r.path) })),
  };
}

export async function opVaultGraph(params: {
  vault?: string;
  action: GraphOptions["action"];
  path?: string;
  limit?: number;
  cwd?: string | null;
}) {
  const v = resolveVault(params.vault, params.cwd);
  const rel = params.path ? normalizeRelPath(stripAtPrefix(params.path)) : undefined;
  const res = await queryGraph(v, {
    action: params.action,
    path: rel,
    limit: params.limit ?? 100,
  });
  return { vault: v.alias, action: params.action, ...res };
}

export async function opVaultLs(params: {
  vault?: string;
  folder?: string;
  recursive?: boolean;
  ext?: string;
  limit?: number;
  cwd?: string | null;
}) {
  const v = resolveVault(params.vault, params.cwd);
  const cleanFolder = stripAtPrefix(params.folder || "")
    .replaceAll("\\", "/")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (cleanFolder.split("/").includes("..")) {
    throw new Error(tr("Folder paths cannot contain '..'"));
  }
  return {
    vault: v.alias,
    ...listFolderEntries(
      v.path,
      cleanFolder,
      Boolean(params.recursive),
      params.ext,
      params.limit ?? 200,
    ),
  };
}

export async function opVaultStatus(params: {
  vault?: string;
  sync?: boolean;
  cwd?: string | null;
}) {
  const allVaults = listVaults(true);
  const v = params.vault?.trim() ? resolveVault(params.vault, params.cwd) : defaultVault(params.cwd);
  const inventory = {
    version: VERSION,
    vaults: Object.values(allVaults),
    locale,
    workflows: readSettings().workflows,
    obsidian_cli: locateObsidianCli(),
    obsidian_exe: locateObsidianExe(),
  };
  if (!v) return { ...inventory, selected: null, index: null, sync: null, companion_online: null, active_file: null };
  const syncResult = params.sync ? await syncVault(v) : null;
  const [stats, companion] = await Promise.all([
    vaultIndexStats(v, Boolean(params.sync)),
    getCompanionStatus(v.path),
  ]);
  return {
    ...inventory,
    selected: v,
    index: stats,
    sync: syncResult,
    companion_online: companion.online,
    active_file: companion.activeFile,
  };
}

export async function opDaily(
  params: {
    vault?: string;
    action?: "read" | "append" | "path";
    date?: string;
    content?: string;
    heading?: string;
    cwd?: string | null;
  },
  mutate: MutateWrapper = withLocalFileLock,
) {
  const v = resolveVault(params.vault, params.cwd);
  const ymd = formatDateYmd(params.date);
  const rel = resolveDailyNoteRel(v, ymd);
  const uri = noteResourceUri(v.alias, rel);
  const abs = vaultFile(v.path, rel);
  const action = params.action ?? "read";

  if (action === "path") {
    return {
      vault: v.alias,
      date: ymd,
      path: rel,
      uri,
      exists: existsSync(abs),
    };
  }

  if (action === "read") {
    if (!existsSync(abs)) {
      return {
        vault: v.alias,
        date: ymd,
        path: rel,
        uri,
        exists: false,
        content: null,
      };
    }
    return {
      vault: v.alias,
      date: ymd,
      path: rel,
      uri,
      exists: true,
      content: await readTextExact(abs),
    };
  }

  const appendContent = params.content;
  if (!appendContent) {
    throw new Error(tr("action='append' requires content."));
  }

  return await mutate(abs, async () => {
    if (!existsSync(abs)) {
      const initial = params.heading
        ? `# ${ymd}\n\n## ${params.heading}\n${appendContent}\n`
        : `# ${ymd}\n\n${appendContent}\n`;
      await writeTextPreservingNewline(abs, initial, "create");
    } else if (params.heading) {
      const before = await readTextExact(abs);
      const after = patchMarkdown(before, {
        targetType: "heading",
        target: params.heading,
        operation: "append",
        content: appendContent,
        createTargetIfMissing: true,
      });
      await writeFile(abs, after, "utf8");
    } else {
      await writeTextPreservingNewline(abs, appendContent, "append");
    }
    await reindexFile(v, rel);
    return {
      vault: v.alias,
      date: ymd,
      path: rel,
      uri,
      appended: true,
    };
  });
}
