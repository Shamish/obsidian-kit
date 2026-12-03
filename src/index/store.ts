import { tr } from "../core/i18n";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  canonicalAnchor,
  collectTags,
  extractLinks,
  extractOutline,
  parseFrontmatter,
} from "../core/markdown";
import { vaultFile } from "../core/paths";
import { stateDir, type VaultInfo } from "../core/vaults";
import { evalJsonLogic } from "./jsonlogic";

const SKIP_DIRS = new Set([
  ".obsidian",
  ".trash",
  ".git",
  ".agents",
  ".claude",
  ".codex",
  ".claudian",
  ".pi",
  ".opencode",
  ".pytest_cache",
  "node_modules",
  "Resources",
]);

const SKIP_ATTACHMENT_DIRS = new Set(
  [...SKIP_DIRS].filter((d) => d !== "Resources"),
);

function isIndexableMarkdown(relPath: string): boolean {
  return relPath.endsWith(".md") && !relPath.endsWith(".excalidraw.md");
}

export interface SearchOptions {
  text?: string;
  query?: Record<string, unknown>;
  tag?: string | string[];
  type?: string;
  path_prefix?: string;
  modified_after?: string | number;
  orphans?: boolean;
  limit?: number;
  context_length?: number;
}

export interface SearchHit {
  path: string;
  title: string;
  context?: string[];
  score?: number;
}

export interface GraphOptions {
  action: "backlinks" | "outgoing" | "unresolved" | "orphans" | "deadends" | "tags";
  path?: string;
  limit?: number;
}

interface DiskNote {
  rel: string;
  abs: string;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
}

interface VaultSession {
  db: DatabaseSync;
  dirty: boolean;
  watcher?: FSWatcher;
  assetNames?: Set<string>;
  assetPaths?: Set<string>;
  pendingUpdate?: Promise<unknown>;
  inflightSync?: Promise<SyncResult>;
}

interface SyncResult {
  indexed: number;
  updated: number;
  removed: number;
  durationMs: number;
}

export type VaultChangeListener = (vault: VaultInfo, relPath: string | null) => void;

const sessions = new Map<string, VaultSession>();
const changeListeners = new Set<VaultChangeListener>();

export function onVaultChange(listener: VaultChangeListener): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

function notifyVaultChange(vault: VaultInfo, relPath: string | null): void {
  for (const listener of [...changeListeners]) {
    try {
      listener(vault, relPath);
    } catch {
      // Never break file watching or indexing when a listener throws.
    }
  }
}

function vaultKey(vault: VaultInfo): string {
  const absolute = path.resolve(vault.path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function dbFileFor(key: string): string {
  const dir = path.join(stateDir(), "index");
  mkdirSync(dir, { recursive: true });
  const hash = createHash("sha256")
    .update(key)
    .digest("hex")
    .slice(0, 16);
  return path.join(dir, `${hash}.db`);
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS notes (
      path TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      basename_lc TEXT NOT NULL,
      mtime_ms INTEGER NOT NULL,
      ctime_ms INTEGER NOT NULL,
      size INTEGER NOT NULL,
      type TEXT,
      status TEXT,
      state TEXT,
      updated TEXT,
      frontmatter_json TEXT NOT NULL,
      body_chars INTEGER NOT NULL,
      body_text TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS aliases (
      note_path TEXT NOT NULL,
      alias TEXT NOT NULL,
      alias_lc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_aliases_path ON aliases(note_path);
    CREATE INDEX IF NOT EXISTS idx_aliases_lc ON aliases(alias_lc);
    CREATE TABLE IF NOT EXISTS tags (
      note_path TEXT NOT NULL,
      tag TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tags_path ON tags(note_path);
    CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
    CREATE TABLE IF NOT EXISTS headings (
      note_path TEXT NOT NULL,
      level INTEGER NOT NULL,
      heading_path TEXT NOT NULL,
      title TEXT NOT NULL,
      anchor_lc TEXT NOT NULL,
      line INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_headings_path ON headings(note_path);
    CREATE TABLE IF NOT EXISTS links (
      src_path TEXT NOT NULL,
      raw_target TEXT NOT NULL,
      target_lc TEXT NOT NULL,
      anchor TEXT,
      is_embed INTEGER NOT NULL,
      resolved_path TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_links_src ON links(src_path);
    CREATE INDEX IF NOT EXISTS idx_links_resolved ON links(resolved_path);
    CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
      path UNINDEXED,
      title,
      headings,
      tags,
      body,
      tokenize='unicode61'
    );
  `);
}

function getSession(vault: VaultInfo): VaultSession {
  const key = vaultKey(vault);
  let session = sessions.get(key);
  if (session) return session;
  const db = new DatabaseSync(dbFileFor(key));
  initSchema(db);
  session = { db, dirty: true };
  try {
    session.watcher = watch(vault.path, { recursive: true }, (_event, filename) => {
      if (!filename) {
        session!.dirty = true;
        notifyVaultChange(vault, null);
        return;
      }
      const norm = String(filename).replaceAll("\\", "/");
      if (norm.startsWith(".obsidian/") || norm.startsWith(".git/") || norm.startsWith(".trash/")) {
        return;
      }
      session!.dirty = true;
      session!.assetNames = undefined;
      session!.assetPaths = undefined;
      notifyVaultChange(vault, isIndexableMarkdown(norm) ? norm : null);
    });
    session.watcher.unref();
  } catch {
    /* ignore watch limits; syncVault still validates mtime/size */
  }
  sessions.set(key, session);
  return session;
}

export function closeAllIndexes(): void {
  for (const s of sessions.values()) {
    try {
      s.watcher?.close();
    } catch {
      /* ignore */
    }
    try {
      s.db.close();
    } catch {
      /* ignore */
    }
  }
  sessions.clear();
}

function walkVaultMarkdown(vaultRoot: string): DiskNote[] {
  const root = path.resolve(vaultRoot);
  const out: DiskNote[] = [];

  const visit = (dir: string, relPrefix: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
        visit(path.join(dir, ent.name), relPrefix ? `${relPrefix}/${ent.name}` : ent.name);
        continue;
      }
      if (!ent.isFile() || !isIndexableMarkdown(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      out.push({
        rel: relPrefix ? `${relPrefix}/${ent.name}` : ent.name,
        abs,
        mtimeMs: Math.trunc(st.mtimeMs),
        ctimeMs: Math.trunc(st.ctimeMs || st.birthtimeMs),
        size: st.size,
      });
    }
  };

  visit(root, "");
  return out;
}

function collectAttachments(vaultRoot: string): { paths: Set<string>; names: Set<string> } {
  const root = path.resolve(vaultRoot);
  const paths = new Set<string>();
  const names = new Set<string>();

  const visit = (dir: string, relPrefix: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (SKIP_ATTACHMENT_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
        visit(path.join(dir, ent.name), relPrefix ? `${relPrefix}/${ent.name}` : ent.name);
      } else if (ent.isFile()) {
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        paths.add(rel.toLowerCase());
        names.add(ent.name.toLowerCase());
      }
    }
  };
  visit(root, "");
  return { paths, names };
}

function titleOf(relPath: string): string {
  const base = relPath.split("/").pop() || relPath;
  return base.endsWith(".md") ? base.slice(0, -3) : base;
}

function extractAliases(fm: Record<string, unknown>): string[] {
  const raw = fm.aliases ?? fm.alias;
  if (typeof raw === "string") return raw.trim() ? [raw.trim()] : [];
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x).trim()).filter(Boolean);
  }
  return [];
}

function resolveAllLinks(db: DatabaseSync): void {
  const notes = db.prepare("SELECT path, basename_lc FROM notes ORDER BY path").all() as Array<{
    path: string;
    basename_lc: string;
  }>;
  const byPathLc = new Map<string, string>();
  const byBase = new Map<string, string[]>();
  for (const n of notes) {
    byPathLc.set(n.path.toLowerCase(), n.path);
    const arr = byBase.get(n.basename_lc) || [];
    arr.push(n.path);
    byBase.set(n.basename_lc, arr);
  }

  const aliasRows = db.prepare("SELECT note_path, alias_lc FROM aliases ORDER BY note_path").all() as Array<{
    note_path: string;
    alias_lc: string;
  }>;
  const byAlias = new Map<string, string[]>();
  for (const a of aliasRows) {
    const arr = byAlias.get(a.alias_lc) || [];
    arr.push(a.note_path);
    byAlias.set(a.alias_lc, arr);
  }

  const rawLinks = db.prepare("SELECT rowid, src_path, target_lc FROM links").all() as Array<{
    rowid: number;
    src_path: string;
    target_lc: string;
  }>;

  const upd = db.prepare("UPDATE links SET resolved_path = ? WHERE rowid = ?");
  for (const row of rawLinks) {
    let resolved: string | null = null;
    if (!row.target_lc) {
      resolved = row.src_path;
    } else {
      const clean = row.target_lc.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
      const withMd = clean.endsWith(".md") ? clean : `${clean}.md`;
      if (clean.includes("/")) {
        const direct = byPathLc.get(withMd) || byPathLc.get(clean);
        if (direct) {
          resolved = direct;
        } else {
          const srcDir = path.posix.dirname(row.src_path.toLowerCase());
          const joined = path.posix.normalize(srcDir === "." ? withMd : `${srcDir}/${withMd}`);
          resolved = byPathLc.get(joined) || null;
        }
      } else {
        const baseKey = clean.endsWith(".md") ? clean.slice(0, -3) : clean;
        const baseMatches = byBase.get(baseKey);
        if (baseMatches?.length) {
          resolved = baseMatches[0];
        } else {
          const aliasMatches = byAlias.get(baseKey);
          if (aliasMatches?.length) resolved = aliasMatches[0];
        }
      }
    }
    upd.run(resolved, row.rowid);
  }
}

function clearCircularAliases(value: object, ancestors = new WeakSet<object>()): void {
  ancestors.add(value);
  const properties = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(properties)) {
    if (!child || typeof child !== "object") continue;
    if (ancestors.has(child)) {
      properties[key] = null;
    } else {
      clearCircularAliases(child, ancestors);
    }
  }
  ancestors.delete(value);
}

function upsertNoteInTx(
  db: DatabaseSync,
  note: DiskNote,
  text: string,
): void {
  const parsed = parseFrontmatter(text);
  const fm = parsed.frontmatter;
  clearCircularAliases(fm);
  const outline = extractOutline(text);
  const tags = collectTags(fm, parsed.body);
  const aliases = extractAliases(fm);
  const links = extractLinks(text, parsed);
  const title = titleOf(note.rel);

  const strVal = (v: unknown): string | null =>
    typeof v === "string" ? v.trim() || null : typeof v === "number" ? String(v) : null;

  db.prepare(`
    INSERT OR REPLACE INTO notes(
      path, title, basename_lc, mtime_ms, ctime_ms, size, type, status, state, updated,
      frontmatter_json, body_chars, body_text
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    note.rel,
    title,
    title.toLowerCase(),
    note.mtimeMs,
    note.ctimeMs,
    note.size,
    strVal(fm.type),
    strVal(fm.Статус ?? fm.status),
    strVal(fm.состояние ?? fm.развёртывание),
    strVal(fm.обновлено ?? fm.updated),
    JSON.stringify(fm),
    parsed.body.length,
    parsed.body,
  );

  db.prepare("DELETE FROM aliases WHERE note_path = ?").run(note.rel);
  const insAlias = db.prepare("INSERT INTO aliases(note_path, alias, alias_lc) VALUES (?, ?, ?)");
  for (const a of aliases) insAlias.run(note.rel, a, a.toLowerCase());

  db.prepare("DELETE FROM tags WHERE note_path = ?").run(note.rel);
  const insTag = db.prepare("INSERT INTO tags(note_path, tag) VALUES (?, ?)");
  for (const t of tags) insTag.run(note.rel, t);

  db.prepare("DELETE FROM headings WHERE note_path = ?").run(note.rel);
  const insHead = db.prepare(
    "INSERT INTO headings(note_path, level, heading_path, title, anchor_lc, line) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const h of outline.headingEntries) {
    insHead.run(note.rel, h.level, h.path, h.title, canonicalAnchor(h.title), h.line);
  }

  db.prepare("DELETE FROM links WHERE src_path = ?").run(note.rel);
  const insLink = db.prepare(
    "INSERT INTO links(src_path, raw_target, target_lc, anchor, is_embed, resolved_path) VALUES (?, ?, ?, ?, ?, NULL)",
  );
  for (const l of links) {
    insLink.run(note.rel, l.rawTarget, l.target.toLowerCase(), l.anchor, l.isEmbed ? 1 : 0);
  }

  db.prepare("DELETE FROM notes_fts WHERE path = ?").run(note.rel);
  db.prepare("INSERT INTO notes_fts(path, title, headings, tags, body) VALUES (?, ?, ?, ?, ?)").run(
    note.rel,
    title,
    outline.headingEntries.map((h) => h.title).join(" "),
    tags.join(" "),
    parsed.body,
  );
}

function queueIndexUpdate<T>(session: VaultSession, update: () => Promise<T>): Promise<T> {
  const pending = session.pendingUpdate;
  const run = (pending ? pending.then(update, update) : update()).finally(() => {
    if (session.pendingUpdate === run) session.pendingUpdate = undefined;
  });
  session.pendingUpdate = run;
  return run;
}

export async function syncVault(vault: VaultInfo, force = false): Promise<SyncResult> {
  const session = getSession(vault);
  if (!force && session.inflightSync) {
    return session.inflightSync;
  }

  const run = queueIndexUpdate(session, async () => {
    const started = performance.now();
    const db = session.db;

    const diskNotes = walkVaultMarkdown(vault.path);
    const diskMap = new Map<string, DiskNote>(diskNotes.map((n) => [n.rel, n]));

    const existing = db
      .prepare("SELECT path, mtime_ms, ctime_ms, size FROM notes")
      .all() as Array<{ path: string; mtime_ms: number; ctime_ms: number; size: number }>;
    const existingMap = new Map(existing.map((r) => [r.path, r]));

    const toDelete: string[] = [];
    for (const r of existing) {
      if (!diskMap.has(r.path)) toDelete.push(r.path);
    }

    const toUpsert: DiskNote[] = [];
    for (const n of diskNotes) {
      const prev = existingMap.get(n.rel);
      if (force || !prev || prev.mtime_ms !== n.mtimeMs || prev.ctime_ms !== n.ctimeMs || prev.size !== n.size) {
        toUpsert.push(n);
      }
    }

    if (toDelete.length === 0 && toUpsert.length === 0) {
      session.dirty = false;
      return {
        indexed: existing.length,
        updated: 0,
        removed: 0,
        durationMs: Math.round(performance.now() - started),
      };
    }

    const contents = await Promise.all(
      toUpsert.map(async (n) => ({
        note: n,
        text: await readFile(n.abs, "utf8").catch(() => null),
      })),
    );

    const delNotes = db.prepare("DELETE FROM notes WHERE path = ?");
    const delAliases = db.prepare("DELETE FROM aliases WHERE note_path = ?");
    const delTags = db.prepare("DELETE FROM tags WHERE note_path = ?");
    const delHeadings = db.prepare("DELETE FROM headings WHERE note_path = ?");
    const delLinks = db.prepare("DELETE FROM links WHERE src_path = ?");
    const delFts = db.prepare("DELETE FROM notes_fts WHERE path = ?");

    db.exec("BEGIN");
    try {
      for (const del of toDelete) {
        delNotes.run(del);
        delAliases.run(del);
        delTags.run(del);
        delHeadings.run(del);
        delLinks.run(del);
        delFts.run(del);
      }
      for (const item of contents) {
        if (item.text !== null) upsertNoteInTx(db, item.note, item.text);
      }
      resolveAllLinks(db);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    session.dirty = false;
    session.assetNames = undefined;
    session.assetPaths = undefined;
    return {
      indexed: diskMap.size,
      updated: toUpsert.length,
      removed: toDelete.length,
      durationMs: Math.round(performance.now() - started),
    };
  });

  const sync = run.finally(() => {
    if (session.inflightSync === sync) session.inflightSync = undefined;
  });
  session.inflightSync = sync;
  return sync;
}

export async function reindexFile(vault: VaultInfo, relPath: string): Promise<void> {
  const session = getSession(vault);
  session.inflightSync = undefined;
  return queueIndexUpdate(session, () => reindexFileInSession(session, vault, relPath));
}

async function reindexFileInSession(session: VaultSession, vault: VaultInfo, relPath: string): Promise<void> {
  const abs = vaultFile(vault.path, relPath);
  let st;
  try {
    st = statSync(abs);
  } catch {
    st = null;
  }
  let text: string | null = null;
  const shouldIndex = Boolean(st && st.isFile() && isIndexableMarkdown(relPath));
  if (shouldIndex) {
    try {
      text = await readFile(abs, "utf8");
    } catch {
      text = null;
    }
  }

  const db = session.db;
  db.exec("BEGIN");
  try {
    if (!shouldIndex || text === null || !st) {
      db.prepare("DELETE FROM notes WHERE path = ?").run(relPath);
      db.prepare("DELETE FROM aliases WHERE note_path = ?").run(relPath);
      db.prepare("DELETE FROM tags WHERE note_path = ?").run(relPath);
      db.prepare("DELETE FROM headings WHERE note_path = ?").run(relPath);
      db.prepare("DELETE FROM links WHERE src_path = ?").run(relPath);
      db.prepare("DELETE FROM notes_fts WHERE path = ?").run(relPath);
    } else {
      upsertNoteInTx(
        db,
        {
          rel: relPath,
          abs,
          mtimeMs: Math.trunc(st.mtimeMs),
          ctimeMs: Math.trunc(st.ctimeMs || st.birthtimeMs),
          size: st.size,
        },
        text,
      );
    }
    resolveAllLinks(db);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  session.assetNames = undefined;
  session.assetPaths = undefined;
  notifyVaultChange(vault, isIndexableMarkdown(relPath) ? relPath : null);
}

export async function findByTitle(vault: VaultInfo, title: string): Promise<string[]> {
  await syncVault(vault);
  const db = getSession(vault).db;
  const clean = title.trim().replaceAll("\\", "/").split("/").pop() || "";
  const key = (clean.endsWith(".md") ? clean.slice(0, -3) : clean).toLowerCase();
  const baseHits = db
    .prepare("SELECT path FROM notes WHERE basename_lc = ? ORDER BY path")
    .all(key) as Array<{ path: string }>;
  if (baseHits.length) return baseHits.map((r) => r.path);

  const aliasHits = db
    .prepare("SELECT DISTINCT note_path FROM aliases WHERE alias_lc = ? ORDER BY note_path")
    .all(key) as Array<{ note_path: string }>;
  return aliasHits.map((r) => r.note_path);
}

function parseEpochMs(val: string | number): number {
  if (typeof val === "number") {
    return Math.abs(val) < 1e11 ? Math.trunc(val * 1000) : Math.trunc(val);
  }
  const s = val.trim();
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const num = Number(s);
    return Math.abs(num) < 1e11 ? Math.trunc(num * 1000) : Math.trunc(num);
  }
  const ts = Date.parse(s);
  if (Number.isNaN(ts)) throw new Error(tr("modified_after: invalid date {0}", JSON.stringify(val)));
  return ts;
}

function buildFtsQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, ""))
    .filter(Boolean);
  if (!tokens.length) return null;
  return tokens.map((t) => `"${t}"`).join(" AND ");
}

function clipSnippetAround(line: string, matchStart: number, matchLen: number, maxLen: number): string {
  const flat = line.trim().replace(/\s+/g, " ");
  if (flat.length <= maxLen) return flat;
  const center = Math.max(0, matchStart + Math.floor(matchLen / 2));
  let start = Math.max(0, center - Math.floor(maxLen / 2));
  let end = start + maxLen;
  if (end > flat.length) {
    end = flat.length;
    start = Math.max(0, end - maxLen);
  }
  const prefix = start > 0 ? "…" : "";
  const suffix = end < flat.length ? "…" : "";
  const innerBudget = Math.max(10, maxLen - prefix.length - suffix.length);
  const innerEnd = Math.min(flat.length, start + innerBudget);
  return `${prefix}${flat.slice(start, innerEnd).trim()}${suffix}`;
}

function makeSnippet(body: string, needle: string, maxLen: number): string[] {
  const out: string[] = [];
  const lowNeedle = needle.trim().toLowerCase();
  const tokens = lowNeedle.split(/\s+/).filter(Boolean);
  const lines = body.split(/\r?\n/);

  const scored: Array<{ line: string; score: number; pos: number; matchLen: number }> = [];
  for (const rawLine of lines) {
    const flat = rawLine.trim().replace(/\s+/g, " ");
    if (!flat) continue;
    const lowLine = flat.toLowerCase();
    const exactIdx = lowNeedle ? lowLine.indexOf(lowNeedle) : -1;
    if (exactIdx >= 0) {
      scored.push({ line: flat, score: tokens.length + 100, pos: exactIdx, matchLen: lowNeedle.length });
      continue;
    }
    if (tokens.length > 1) {
      let matched = 0;
      let firstPos = -1;
      let firstLen = 0;
      for (const tok of tokens) {
        const idx = lowLine.indexOf(tok);
        if (idx >= 0) {
          matched++;
          if (firstPos < 0 || idx < firstPos) {
            firstPos = idx;
            firstLen = tok.length;
          }
        }
      }
      if (matched > 0) {
        scored.push({ line: flat, score: matched, pos: firstPos, matchLen: firstLen });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  for (const item of scored.slice(0, 2)) {
    out.push(clipSnippetAround(item.line, item.pos, item.matchLen, maxLen));
  }

  if (!out.length && lines.length) {
    const first = lines.find((l) => l.trim()) || "";
    if (first) {
      out.push(clipSnippetAround(first, 0, 0, maxLen));
    }
  }
  return out;
}

export async function searchVault(vault: VaultInfo, opts: SearchOptions): Promise<{
  results: SearchHit[];
  total_found: number;
  truncated: boolean;
}> {
  await syncVault(vault);
  const db = getSession(vault).db;
  const limit = Math.max(1, Math.min(200, opts.limit || 20));
  const maxLen = Math.max(40, Math.min(400, opts.context_length || 120));

  const tags = opts.tag
    ? (Array.isArray(opts.tag) ? opts.tag : [opts.tag]).map((t) => t.trim().replace(/^#/, "")).filter(Boolean)
    : [];
  const prefix = opts.path_prefix
    ? opts.path_prefix.replaceAll("\\", "/").replace(/^\/+/, "")
    : null;
  const typeFilter = opts.type?.trim() || null;
  const mtimeMs = opts.modified_after !== undefined ? parseEpochMs(opts.modified_after) : null;
  const text = (opts.text || "").trim();
  const needBody = Boolean(text || opts.query);

  let candidateRows = db
    .prepare(
      needBody
        ? "SELECT path, title, mtime_ms, ctime_ms, size, type, frontmatter_json, body_text FROM notes ORDER BY path"
        : "SELECT path, title, mtime_ms, ctime_ms, size, type, frontmatter_json, '' AS body_text FROM notes ORDER BY path",
    )
    .all() as Array<{
    path: string;
    title: string;
    mtime_ms: number;
    ctime_ms: number;
    size: number;
    type: string | null;
    frontmatter_json: string;
    body_text: string;
  }>;

  if (prefix) {
    const lowPrefix = prefix.toLowerCase();
    candidateRows = candidateRows.filter((r) => r.path.toLowerCase().startsWith(lowPrefix));
  }
  if (typeFilter) {
    candidateRows = candidateRows.filter((r) => r.type === typeFilter);
  }
  if (mtimeMs !== null) {
    candidateRows = candidateRows.filter((r) => r.mtime_ms > mtimeMs);
  }

  let tagMap: Map<string, string[]> | null = null;
  const ensureTagMap = () => {
    if (tagMap) return tagMap;
    tagMap = new Map<string, string[]>();
    const rows = db.prepare("SELECT note_path, tag FROM tags").all() as Array<{
      note_path: string;
      tag: string;
    }>;
    for (const r of rows) {
      const arr = tagMap.get(r.note_path) || [];
      arr.push(r.tag);
      tagMap.set(r.note_path, arr);
    }
    return tagMap;
  };

  if (tags.length) {
    const tm = ensureTagMap();
    candidateRows = candidateRows.filter((r) => {
      const nt = tm.get(r.path) || [];
      return tags.every((t) => nt.includes(t));
    });
  }

  let backlinkMap: Map<string, string[]> | null = null;
  const ensureBacklinks = () => {
    if (backlinkMap) return backlinkMap;
    backlinkMap = new Map<string, string[]>();
    const rows = db
      .prepare("SELECT src_path, resolved_path FROM links WHERE resolved_path IS NOT NULL")
      .all() as Array<{ src_path: string; resolved_path: string }>;
    for (const r of rows) {
      if (r.src_path === r.resolved_path) continue;
      const arr = backlinkMap.get(r.resolved_path) || [];
      if (!arr.includes(r.src_path)) arr.push(r.src_path);
      backlinkMap.set(r.resolved_path, arr);
    }
    return backlinkMap;
  };

  if (opts.orphans) {
    const bm = ensureBacklinks();
    candidateRows = candidateRows.filter((r) => !(bm.get(r.path)?.length));
  }

  if (opts.query) {
    const tm = ensureTagMap();
    const bm = ensureBacklinks();
    const outgoingRows = db
      .prepare("SELECT src_path, resolved_path FROM links WHERE resolved_path IS NOT NULL")
      .all() as Array<{ src_path: string; resolved_path: string }>;
    const outMap = new Map<string, string[]>();
    for (const r of outgoingRows) {
      const arr = outMap.get(r.src_path) || [];
      arr.push(r.resolved_path);
      outMap.set(r.src_path, arr);
    }
    candidateRows = candidateRows.filter((r) => {
      let fm: Record<string, unknown> = {};
      try {
        fm = JSON.parse(r.frontmatter_json);
      } catch {
        fm = {};
      }
      const ctx = {
        path: r.path,
        content: r.body_text,
        tags: tm.get(r.path) || [],
        frontmatter: fm,
        stat: { ctime: r.ctime_ms, mtime: r.mtime_ms, size: r.size },
        links: outMap.get(r.path) || [],
        backlinks: bm.get(r.path) || [],
      };
      return Boolean(evalJsonLogic(opts.query, ctx));
    });
  }

  if (!text) {
    const total = candidateRows.length;
    return {
      results: candidateRows.slice(0, limit).map((r) => ({ path: r.path, title: r.title })),
      total_found: total,
      truncated: total > limit,
    };
  }

  const candidateSet = new Set(candidateRows.map((r) => r.path));
  const rowMap = new Map(candidateRows.map((r) => [r.path, r]));

  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const ftsQuery = buildFtsQuery(text);
  if (ftsQuery && !/[+*():^]/.test(text)) {
    try {
      const ftsRows = db
        .prepare("SELECT path, bm25(notes_fts) AS rank FROM notes_fts WHERE notes_fts MATCH ? ORDER BY rank")
        .all(ftsQuery) as Array<{ path: string; rank: number }>;
      for (const fr of ftsRows) {
        if (!candidateSet.has(fr.path)) continue;
        const row = rowMap.get(fr.path)!;
        seen.add(fr.path);
        hits.push({
          path: row.path,
          title: row.title,
          context: makeSnippet(row.body_text, text, maxLen),
          score: Number(Math.abs(fr.rank).toFixed(4)),
        });
      }
    } catch {
      /* fallback to literal substring */
    }
  }

  // Exact literal substring pass catches punctuation-heavy queries ('C++', 'llama.cpp', '(draft')
  const lowText = text.toLowerCase();
  const aliasRows = db.prepare("SELECT note_path FROM aliases WHERE alias_lc = ?")
    .all(lowText) as Array<{ note_path: string }>;
  const exactAliases = new Set(aliasRows.map((row) => row.note_path));
  for (const row of candidateRows) {
    if (seen.has(row.path)) continue;
    if (exactAliases.has(row.path) || row.title.toLowerCase().includes(lowText) || row.body_text.toLowerCase().includes(lowText)) {
      hits.push({
        path: row.path,
        title: row.title,
        context: makeSnippet(row.body_text, text, maxLen),
      });
    }
  }

  // Stable sort preserves BM25 order within each group, including ambiguous aliases.
  const namePriority = (hit: SearchHit) => {
    if (hit.title.toLowerCase() === lowText) return 0;
    return exactAliases.has(hit.path) ? 1 : 2;
  };
  hits.sort((a, b) => namePriority(a) - namePriority(b));

  const total = hits.length;
  return {
    results: hits.slice(0, limit),
    total_found: total,
    truncated: total > limit,
  };
}

export async function queryGraph(vault: VaultInfo, opts: GraphOptions): Promise<Record<string, unknown>> {
  await syncVault(vault);
  const session = getSession(vault);
  const db = session.db;
  const limit = Math.max(1, Math.min(500, opts.limit || 100));

  switch (opts.action) {
    case "backlinks": {
      if (!opts.path) throw new Error(tr("action='backlinks' requires path"));
      const rows = db
        .prepare(
          "SELECT src_path, raw_target, anchor, is_embed FROM links WHERE resolved_path = ? AND src_path != ? ORDER BY src_path",
        )
        .all(opts.path, opts.path) as Array<{
        src_path: string;
        raw_target: string;
        anchor: string | null;
        is_embed: number;
      }>;
      return {
        path: opts.path,
        backlinks: rows.slice(0, limit).map((r) => ({
          source: r.src_path,
          raw_target: r.raw_target,
          anchor: r.anchor,
          embed: Boolean(r.is_embed),
        })),
        total: rows.length,
      };
    }

    case "outgoing": {
      if (!opts.path) throw new Error(tr("action='outgoing' requires path"));
      const rows = db
        .prepare(
          "SELECT raw_target, anchor, is_embed, resolved_path FROM links WHERE src_path = ? ORDER BY rowid",
        )
        .all(opts.path) as Array<{
        raw_target: string;
        anchor: string | null;
        is_embed: number;
        resolved_path: string | null;
      }>;
      return {
        path: opts.path,
        outgoing: rows.slice(0, limit).map((r) => ({
          raw_target: r.raw_target,
          anchor: r.anchor,
          embed: Boolean(r.is_embed),
          resolved_path: r.resolved_path,
        })),
        total: rows.length,
      };
    }

    case "unresolved": {
      if (!session.assetPaths || !session.assetNames) {
        const att = collectAttachments(vault.path);
        session.assetPaths = att.paths;
        session.assetNames = att.names;
      }
      const raw = db
        .prepare("SELECT src_path, raw_target, target_lc, anchor, resolved_path FROM links ORDER BY src_path")
        .all() as Array<{
        src_path: string;
        raw_target: string;
        target_lc: string;
        anchor: string | null;
        resolved_path: string | null;
      }>;

      const headingSet = new Set<string>();
      const hRows = db
        .prepare("SELECT note_path, anchor_lc FROM headings")
        .all() as Array<{ note_path: string; anchor_lc: string }>;
      for (const h of hRows) headingSet.add(`${h.note_path}\0${h.anchor_lc}`);

      const broken: Array<{ source: string; target: string; reason: string }> = [];
      for (const l of raw) {
        if (!l.resolved_path) {
          const clean = l.target_lc.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
          if (
            session.assetPaths.has(clean) ||
            session.assetNames.has(clean.split("/").pop() || "")
          ) {
            continue;
          }
          broken.push({ source: l.src_path, target: l.raw_target, reason: "missing_target" });
        } else if (l.anchor && !l.anchor.startsWith("^")) {
          const anchorLeaf = l.anchor.split("#").pop() || l.anchor;
          const key = `${l.resolved_path}\0${canonicalAnchor(anchorLeaf)}`;
          if (!headingSet.has(key)) {
            broken.push({ source: l.src_path, target: l.raw_target, reason: "missing_anchor" });
          }
        }
      }
      return {
        unresolved: broken.slice(0, limit),
        total: broken.length,
        truncated: broken.length > limit,
      };
    }

    case "orphans": {
      const rows = db
        .prepare(`
          SELECT n.path, n.title FROM notes n
          WHERE NOT EXISTS (
            SELECT 1 FROM links l WHERE l.resolved_path = n.path AND l.src_path != n.path
          )
          ORDER BY n.path
        `)
        .all() as Array<{ path: string; title: string }>;
      return {
        orphans: rows.slice(0, limit),
        total: rows.length,
        truncated: rows.length > limit,
      };
    }

    case "deadends": {
      const rows = db
        .prepare(`
          SELECT n.path, n.title FROM notes n
          WHERE NOT EXISTS (
            SELECT 1 FROM links l WHERE l.src_path = n.path AND l.resolved_path IS NOT NULL
          )
          ORDER BY n.path
        `)
        .all() as Array<{ path: string; title: string }>;
      return {
        deadends: rows.slice(0, limit),
        total: rows.length,
        truncated: rows.length > limit,
      };
    }

    case "tags": {
      const rows = db
        .prepare("SELECT tag, COUNT(DISTINCT note_path) AS count FROM tags GROUP BY tag ORDER BY count DESC, tag ASC")
        .all() as Array<{ tag: string; count: number }>;
      return {
        tags: rows.slice(0, limit),
        total: rows.length,
        truncated: rows.length > limit,
      };
    }
  }
}

export async function listRecentNotes(vault: VaultInfo, limit = 30): Promise<Array<{
  path: string;
  title: string;
  mtime_ms: number;
  type: string | null;
}>> {
  await syncVault(vault);
  const db = getSession(vault).db;
  return db
    .prepare("SELECT path, title, mtime_ms, type FROM notes ORDER BY mtime_ms DESC LIMIT ?")
    .all(limit) as Array<{ path: string; title: string; mtime_ms: number; type: string | null }>;
}

export async function vaultIndexStats(vault: VaultInfo, skipSync = false): Promise<{
  notes: number;
  links: number;
  tags: number;
}> {
  if (!skipSync) await syncVault(vault);
  const db = getSession(vault).db;
  const notes = (db.prepare("SELECT COUNT(*) AS c FROM notes").get() as { c: number }).c;
  const links = (db.prepare("SELECT COUNT(*) AS c FROM links").get() as { c: number }).c;
  const tags = (db.prepare("SELECT COUNT(DISTINCT tag) AS c FROM tags").get() as { c: number }).c;
  return { notes, links, tags };
}
