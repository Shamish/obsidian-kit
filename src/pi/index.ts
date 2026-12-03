import { tr } from "../core/i18n";
import { existsSync } from "node:fs";
import { StringEnum } from "@earendil-works/pi-ai";
import {
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
  type ToolRenderContext,
  type ToolResult,
  withFileMutationQueue,
} from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import type { MutateWrapper } from "../core/ops";
import { NotePreview } from "./note-preview";

const MAX_OUTPUT_CHARS = 18_000;
const SECTION_ENTRY = "obsidian-kit:note-section";

interface NoteSectionEntry {
  vault: string;
  path: string;
  target: string;
  markdown: string;
}

const OBSIDIAN_NAMESPACE = {
  name: "obsidian",
  aliases: ["obsidian-kit", "vault", "notes"],
  description:
    "Registered Obsidian vaults: read, write, patch, frontmatter props, FTS5/JsonLogic search, wikilink graph (backlinks/unresolved/orphans/deadends/tags), daily notes",
};

const VAULT_CWD_ACTIVE_TOOLS = [
  "note_read",
  "note_show_section",
  "note_write",
  "note_patch",
  "note_props",
  "vault_search",
  "vault_graph",
];

let opsPromise: Promise<typeof import("../core/ops")> | undefined;
let storePromise: Promise<typeof import("../index/store")> | undefined;
let vaultsPromise: Promise<typeof import("../core/vaults")> | undefined;
let pathsPromise: Promise<typeof import("../core/paths")> | undefined;
let browserPromise: Promise<typeof import("./browser")> | undefined;
let mentionsPromise: Promise<typeof import("./mentions")> | undefined;
let storeLoaded = false;
let opsLoaded = false;

function loadOps() {
  opsLoaded = true;
  return (opsPromise ??= import("../core/ops"));
}

function loadStore() {
  storeLoaded = true;
  return (storePromise ??= import("../index/store"));
}

function loadVaults() {
  return (vaultsPromise ??= import("../core/vaults"));
}

function loadPaths() {
  return (pathsPromise ??= import("../core/paths"));
}

function loadBrowser() {
  return (browserPromise ??= import("./browser"));
}

function loadMentions() {
  return (mentionsPromise ??= import("./mentions"));
}

const piMutate: MutateWrapper = (absPath, fn) => withFileMutationQueue(absPath, fn);

function formatToolResult(
  data: unknown,
  summary: string,
): ToolResult<{ summary: string; data: unknown }> {
  let json = JSON.stringify(data, null, 2);
  if (json.length > MAX_OUTPUT_CHARS) {
    json =
      json.slice(0, MAX_OUTPUT_CHARS) +
      tr("\n…[truncated to 18000 characters. Use format='outline'/'section' or a smaller limit]");
  }
  return {
    content: [{ type: "text", text: json }],
    details: { summary, data },
    structuredContent: data,
  };
}

function formatToolError(err: unknown): ToolResult<{ summary: string; error: string }> {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    content: [{ type: "text", text: msg }],
    details: { summary: msg, error: msg },
    isError: true,
  };
}

function makeCallRenderer(toolLabel: string, summarizeArgs: (args: Record<string, unknown>) => string) {
  return (
    args: Record<string, unknown>,
    theme: Theme,
    context: ToolRenderContext<Record<string, unknown>>,
  ) => {
    const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
    const tail = summarizeArgs(args || {});
    text.setText(
      theme.fg("toolTitle", theme.bold(`obsidian:${toolLabel}`)) +
        (tail ? " " + theme.fg("muted", tail) : ""),
    );
    return text;
  };
}

function makeResultRenderer() {
  return (
    result: ToolResult<{ summary?: string; error?: string; data?: unknown }>,
    options: { expanded: boolean; isPartial: boolean },
    theme: Theme,
    context: ToolRenderContext<Record<string, unknown>>,
  ) => {
    const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
    if (options.isPartial) {
      text.setText(theme.fg("warning", tr("Running…")));
      return text;
    }
    if (result.isError || result.details?.error) {
      text.setText(theme.fg("error", "✖ " + (result.details?.error || result.content[0]?.text || tr("Error"))));
      return text;
    }
    let out = theme.fg("success", "✓ " + (result.details?.summary || tr("Ready")));
    if (!options.expanded) {
      const hint = context.keyHint("app.tools.expand", tr("details"));
      if (hint) out += theme.fg("dim", ` (${hint})`);
    } else if (result.content[0]?.text) {
      const preview = result.content[0].text.split("\n").slice(0, 30).join("\n");
      out += "\n" + theme.fg("dim", preview);
    }
    text.setText(out);
    return text;
  };
}

const renderResult = makeResultRenderer();

export default function obsidianKitExtension(pi: ExtensionAPI): void {
  let lastSessionCwd = process.cwd();

  pi.registerEntryRenderer<NoteSectionEntry>(SECTION_ENTRY, ({ data }, _options, theme) => {
    if (!data) return undefined;
    const entry = new Container();
    const source = `${data.vault}:${data.path}#${data.target}`.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
    entry.addChild(new Text(theme.fg("accent", theme.bold(source)), 0, 0));
    const preview = new NotePreview();
    preview.setSource(data.markdown);
    entry.addChild(preview);
    return entry;
  });

  // Activate core note tools automatically when cwd sits inside an Obsidian vault.
  pi.on("session_start", async (_event, ctx) => {
    lastSessionCwd = ctx.cwd;
    try {
      const [{ listVaults }, { within }] = await Promise.all([loadVaults(), loadPaths()]);
      const vaults = Object.values(listVaults());
      if (vaults.some((v) => within(v.path, ctx.cwd))) {
        const current = pi.getActiveTools();
        pi.setActiveTools([...new Set([...current, ...VAULT_CWD_ACTIVE_TOOLS])]);
      }
    } catch {
      // Ignore if obsidian.json is absent.
    }
    if (ctx.hasUI && ctx.mode === "tui" && ctx.ui.addAutocompleteProvider) {
      try {
        const { createObsidianAutocompleteProvider } = await loadMentions();
        ctx.ui.addAutocompleteProvider((current) =>
          createObsidianAutocompleteProvider(current, { cwd: ctx.cwd }),
        );
      } catch {
        // Ignore autocomplete setup errors if indexes cannot initialize.
      }
    }
  });

  // Expand @<vault-alias>:path / @obsidian:active / @obsidian:daily on message submit.
  pi.on("input", async (event, ctx) => {
    lastSessionCwd = ctx.cwd;
    if (!event.text.includes("@") || !event.text.includes(":")) {
      return { action: "continue" };
    }
    try {
      await loadStore();
      const { expandObsidianMentions } = await loadMentions();
      const expanded = await expandObsidianMentions(event.text, ctx.cwd);
      if (expanded.expanded.length > 0) {
        return { action: "transform", text: expanded.text };
      }
    } catch {
      // Preserve user input unmodified if mention expansion fails.
    }
    return { action: "continue" };
  });

  pi.on("session_shutdown", async () => {
    if (!storeLoaded && !opsLoaded) return;
    try {
      const store = await loadStore();
      store.closeAllIndexes();
    } catch {
      // Ignore cleanup errors on shutdown.
    }
  });

  // 1. note_read
  pi.registerTool({
    name: "note_read",
    label: tr("Read Obsidian Note"),
    description:
      "Read a vault note as markdown, outline, frontmatter JSON, or a specific heading/block/frontmatter section.",
    promptSnippet: "Read notes, outlines, frontmatter, or sections from registered Obsidian vaults",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String({ description: "Registered vault alias, name or path" })),
      path: Type.String({ description: "Vault-relative path to the note" }),
      compact: Type.Optional(Type.Boolean({ description: "Outline is compact by default. Set false for URI and detailed heading entries." })),
      format: Type.Optional(
        StringEnum(["markdown", "outline", "frontmatter", "section"] as const, {
          description: "Output format (default 'markdown')",
        }),
      ),
      section_type: Type.Optional(
        StringEnum(["heading", "block", "frontmatter"] as const),
      ),
      target: Type.Optional(
        Type.String({ description: "Heading path ('H1::H2'), block id, or frontmatter key" }),
      ),
    }),
    renderCall: makeCallRenderer("read", (a) => `${a.vault ? `[${a.vault}] ` : ""}${a.path ?? ""}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        const ops = await loadOps();
        const res = await ops.opNoteRead({
          vault: params.vault as string | undefined,
          path: String(params.path ?? ""),
          compact: params.compact as boolean | undefined,
          format: params.format as "markdown" | "outline" | "frontmatter" | "section" | undefined,
          section_type: params.section_type as "heading" | "block" | "frontmatter" | undefined,
          target: params.target as string | undefined,
          cwd: ctx.cwd,
        });
        return formatToolResult(res, `${res.vault}:${res.path}`);
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  pi.registerTool({
    name: "note_show_section",
    label: tr("Show Obsidian Section in Chat"),
    description: "Display an Obsidian heading section and its subsections as a formatted entry in the current Pi chat. The tool result contains only the source and a confirmation. Use note_read with format 'outline' to find heading paths.",
    promptSnippet: "Show an Obsidian section directly in the current Pi chat",
    promptGuidelines: ["Use when the user asks to see the section. Acknowledge briefly after showing it."],
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String({ description: "Registered vault alias, name or path" })),
      path: Type.String({ description: "Vault-relative path to the note" }),
      target: Type.String({ description: "Heading title or nested heading path ('H1::H2')" }),
    }),
    renderCall: makeCallRenderer("show_section", (a) => `${a.path ?? ""}#${a.target ?? ""}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, signal, _update, ctx: ExtensionContext) {
      try {
        if (!ctx.hasUI || ctx.mode !== "tui") {
          throw new Error(tr("note_show_section requires the interactive Pi TUI. Use note_read to read a section."));
        }
        signal?.throwIfAborted();
        const ops = await loadOps();
        const result = await ops.opNoteRead({
          vault: params.vault as string | undefined,
          path: String(params.path ?? ""),
          target: String(params.target ?? "").trim(),
          format: "section",
          section_type: "heading",
          cwd: ctx.cwd,
        });
        signal?.throwIfAborted();
        const { vault, path, uri, target, value } = result;
        if (typeof value !== "string" || !target) throw new Error(tr("Could not read the section as Markdown."));
        pi.appendEntry<NoteSectionEntry>(SECTION_ENTRY, { vault, path, target, markdown: value });
        return formatToolResult({ displayed: true, vault, path, uri, target }, tr("Section shown in chat — {0}", target));
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 2. note_write
  pi.registerTool({
    name: "note_write",
    label: tr("Write Obsidian Note"),
    description:
      "Create, overwrite, or append a note in a vault while preserving line endings and updating the local index.",
    promptSnippet: "Create, overwrite, or append Markdown notes in Obsidian vaults",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      path: Type.String(),
      content: Type.String(),
      mode: Type.Optional(StringEnum(["create", "overwrite", "append"] as const)),
      force: Type.Optional(Type.Boolean({ description: "Allow overwrite when mode='create'" })),
    }),
    renderCall: makeCallRenderer("write", (a) => `${a.mode ?? "overwrite"} ${a.path ?? ""}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        const ops = await loadOps();
        const res = await ops.opNoteWrite(
          {
            vault: params.vault as string | undefined,
            path: String(params.path ?? ""),
            content: String(params.content ?? ""),
            mode: params.mode as "create" | "overwrite" | "append" | undefined,
            force: Boolean(params.force),
            cwd: ctx.cwd,
          },
          piMutate,
        );
        return formatToolResult(res, tr("{0}:{1} ({2}, {3} B)", res.vault, res.path, res.mode, res.bytes));
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 3. note_patch
  pi.registerTool({
    name: "note_patch",
    label: tr("Patch Obsidian Note"),
    description:
      "Patch heading/block/frontmatter/text with content, or use target_type=heading to insert_section (title, position), move_section (destination, position), or swap_sections (other sibling). Section operations include descendants.",
    promptSnippet: "Patch heading/block/frontmatter/text in an existing Obsidian note",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      path: Type.String(),
      operation: StringEnum(["replace", "append", "prepend", "insert_section", "move_section", "swap_sections"] as const),
      target_type: StringEnum(["heading", "block", "frontmatter", "text"] as const),
      target: Type.String({
        description: "Heading path ('H1::H2'), block id, frontmatter key, or exact text",
      }),
      content: Type.Optional(Type.String()),
      title: Type.Optional(Type.String()),
      destination: Type.Optional(Type.String()),
      other: Type.Optional(Type.String()),
      position: Type.Optional(StringEnum(["before", "after", "first_child", "last_child"] as const)),
      content_type: Type.Optional(Type.String()),
      create_if_missing: Type.Optional(Type.Boolean()),
    }),
    renderCall: makeCallRenderer("patch", (a) => `${a.path ?? ""} (${a.target_type}:${a.target ?? ""})`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        const ops = await loadOps();
        const res = await ops.opNotePatch(
          {
            vault: params.vault as string | undefined,
            path: String(params.path ?? ""),
            operation: params.operation as Parameters<typeof ops.opNotePatch>[0]["operation"],
            target_type: params.target_type as "heading" | "block" | "frontmatter" | "text",
            target: String(params.target ?? ""),
            content: params.content as string | undefined,
            title: params.title as string | undefined,
            destination: params.destination as string | undefined,
            other: params.other as string | undefined,
            position: params.position as Parameters<typeof ops.opNotePatch>[0]["position"],
            content_type: params.content_type as string | undefined,
            create_if_missing: Boolean(params.create_if_missing),
            cwd: ctx.cwd,
          },
          piMutate,
        );
        return formatToolResult(res, `${res.vault}:${res.path} (${res.operation})`);
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 4. note_props
  pi.registerTool({
    name: "note_props",
    label: tr("Obsidian Note Properties"),
    description: "Inspect, set, or remove YAML frontmatter properties safely via YAML AST.",
    promptSnippet: "Get, set, or remove YAML frontmatter fields in Obsidian notes",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      path: Type.String(),
      action: Type.Optional(StringEnum(["get", "set", "remove"] as const)),
      props: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      keys: Type.Optional(Type.Array(Type.String())),
    }),
    renderCall: makeCallRenderer("props", (a) => `${a.action ?? "get"} ${a.path ?? ""}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        const ops = await loadOps();
        const res = await ops.opNoteProps(
          {
            vault: params.vault as string | undefined,
            path: String(params.path ?? ""),
            action: params.action as "get" | "set" | "remove" | undefined,
            props: params.props as Record<string, unknown> | undefined,
            keys: params.keys as string[] | undefined,
            cwd: ctx.cwd,
          },
          piMutate,
        );
        return formatToolResult(res, `${res.vault}:${res.path}`);
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 5. note_move
  pi.registerTool({
    name: "note_move",
    label: tr("Move Obsidian Note"),
    description:
      "Move or rename a note. Uses running Obsidian app.fileManager.renameFile when open; otherwise moves safely on disk.",
    promptSnippet: "Rename or move a note inside an Obsidian vault",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      path: Type.String(),
      destination: Type.String(),
      allow_overwrite: Type.Optional(Type.Boolean()),
    }),
    renderCall: makeCallRenderer("move", (a) => `${a.path ?? ""} → ${a.destination ?? ""}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        const [ops, vaultsMod, pathsMod] = await Promise.all([
          loadOps(),
          loadVaults(),
          loadPaths(),
        ]);
        let allowOverwrite = Boolean(params.allow_overwrite);
        if (ctx.hasUI && !allowOverwrite) {
          const v = vaultsMod.resolveVault(params.vault as string | undefined, ctx.cwd);
          const srcRel = pathsMod.normalizeRelPath(ops.stripAtPrefix(String(params.path ?? "")), "path");
          const dstRel = pathsMod.normalizeRelPath(ops.stripAtPrefix(String(params.destination ?? "")), "destination");
          const srcAbs = pathsMod.vaultFile(v.path, srcRel);
          const dstAbs = pathsMod.vaultFile(v.path, dstRel);
          if (!pathsMod.samePath(srcAbs, dstAbs) && existsSync(dstAbs)) {
            const ok = await ctx.ui.confirm(
              tr("Overwrite note?"),
              tr("Vault: {0}\nDestination file already exists: {1}", v.alias, dstRel),
            );
            if (!ok) {
              return formatToolError(new Error(tr("Move canceled by user.")));
            }
            allowOverwrite = true;
          }
        }
        const res = await ops.opNoteMove(
          {
            vault: params.vault as string | undefined,
            path: String(params.path ?? ""),
            destination: String(params.destination ?? ""),
            allow_overwrite: allowOverwrite,
            cwd: ctx.cwd,
          },
          piMutate,
        );
        return formatToolResult(res, `${res.moved} → ${res.destination}`);
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 6. note_delete (with ctx.ui.confirm backlink check in interactive UI)
  pi.registerTool({
    name: "note_delete",
    label: tr("Delete Obsidian Note"),
    description: "Delete a note from disk and remove it from the local index.",
    promptSnippet: "Delete an Obsidian note with confirmation",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      path: Type.String(),
      confirm: Type.Optional(Type.Boolean({ description: "Must be true in non-interactive mode" })),
    }),
    renderCall: makeCallRenderer("delete", (a) => `${a.vault ? `[${a.vault}] ` : ""}${a.path ?? ""}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        const [ops, vaultsMod, pathsMod, store] = await Promise.all([
          loadOps(),
          loadVaults(),
          loadPaths(),
          loadStore(),
        ]);
        const v = vaultsMod.resolveVault(params.vault as string | undefined, ctx.cwd);
        const rel = pathsMod.normalizeRelPath(ops.stripAtPrefix(String(params.path ?? "")));
        const abs = pathsMod.vaultFile(v.path, rel);
        if (!existsSync(abs)) {
          throw new Error(tr("File not found: {0}", rel));
        }

        let confirmed = Boolean(params.confirm);
        if (ctx.hasUI) {
          const graph = (await store.queryGraph(v, {
            action: "backlinks",
            path: rel,
            limit: 1,
          })) as { total?: number };
          const incoming = graph.total ?? 0;
          const ok = await ctx.ui.confirm(
            tr("Delete note?"),
            tr("Vault: {0}\nFile: {1}\nBacklinks: {2}", v.alias, rel, incoming),
          );
          if (!ok) {
            return formatToolError(new Error(tr("Deletion canceled by user.")));
          }
          confirmed = true;
        }

        const res = await ops.opNoteDelete(
          { vault: v.alias, path: rel, confirm: confirmed, cwd: ctx.cwd },
          piMutate,
        );
        return formatToolResult(res, tr("Deleted: {0}:{1}", res.vault, res.deleted));
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 7. vault_search
  pi.registerTool({
    name: "vault_search",
    label: tr("Search Obsidian Vault"),
    description:
      "Search notes via incremental SQLite FTS5 BM25, tags, YAML type, path prefix, mtime, or JsonLogic filters.",
    promptSnippet: "Search Obsidian notes by FTS5 text, tags, YAML metadata, or JsonLogic",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      text: Type.Optional(Type.String()),
      tag: Type.Optional(Type.Union([Type.String(), Type.Array(Type.String())])),
      type: Type.Optional(Type.String()),
      path_prefix: Type.Optional(Type.String()),
      modified_after: Type.Optional(Type.Union([Type.String(), Type.Number()])),
      orphans: Type.Optional(Type.Boolean()),
      query: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
      compact: Type.Optional(Type.Boolean({ description: "Hits contain path and context by default. Set false for title, score and URI." })),
      context_length: Type.Optional(Type.Integer({ minimum: 40, maximum: 400 })),
    }),
    renderCall: makeCallRenderer("search", (a) =>
      a.text ? `"${a.text}"` : a.tag ? `#${a.tag}` : a.type ? `type:${a.type}` : "filter",
    ),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        await loadStore();
        const ops = await loadOps();
        const res = await ops.opVaultSearch({
          vault: params.vault as string | undefined,
          text: params.text as string | undefined,
          tag: params.tag as string | string[] | undefined,
          type: params.type as string | undefined,
          path_prefix: params.path_prefix as string | undefined,
          modified_after: params.modified_after as string | number | undefined,
          orphans: params.orphans as boolean | undefined,
          query: params.query as Record<string, unknown> | undefined,
          limit: params.limit as number | undefined,
          compact: params.compact as boolean | undefined,
          context_length: params.context_length as number | undefined,
          cwd: ctx.cwd,
        });
        return formatToolResult(
          res,
          tr("{0}: {1} results ({2} shown)", res.vault, res.total_found, res.results.length),
        );
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 8. vault_graph
  pi.registerTool({
    name: "vault_graph",
    label: tr("Obsidian Link Graph"),
    description:
      "Query local wikilink graph: backlinks, outgoing links, unresolved links, orphan notes, deadend notes, or tag counts.",
    promptSnippet: "Inspect Obsidian backlinks, outgoing links, broken links, orphans, deadends, and tags",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      action: StringEnum([
        "backlinks",
        "outgoing",
        "unresolved",
        "orphans",
        "deadends",
        "tags",
      ] as const),
      path: Type.Optional(Type.String({ description: "Required for backlinks and outgoing" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
    }),
    renderCall: makeCallRenderer("graph", (a) => `${a.action ?? ""}${a.path ? ` ${a.path}` : ""}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        await loadStore();
        const ops = await loadOps();
        const res = await ops.opVaultGraph({
          vault: params.vault as string | undefined,
          action: params.action as
            | "backlinks"
            | "outgoing"
            | "unresolved"
            | "orphans"
            | "deadends"
            | "tags",
          path: params.path as string | undefined,
          limit: params.limit as number | undefined,
          cwd: ctx.cwd,
        });
        const total = (res as { total?: number }).total;
        return formatToolResult(
          res,
          `${res.vault}:${res.action}${total !== undefined ? ` (${total})` : ""}`,
        );
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 9. vault_ls
  pi.registerTool({
    name: "vault_ls",
    label: tr("List Obsidian Folder"),
    description: "List subdirectories and files in a vault folder cleanly without noise directories.",
    promptSnippet: "List folders and notes inside an Obsidian vault",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      folder: Type.Optional(Type.String()),
      recursive: Type.Optional(Type.Boolean()),
      ext: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
    }),
    renderCall: makeCallRenderer("ls", (a) => `${a.vault ? `[${a.vault}] ` : ""}${a.folder ?? "/"}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        const ops = await loadOps();
        const res = await ops.opVaultLs({
          vault: params.vault as string | undefined,
          folder: params.folder as string | undefined,
          recursive: params.recursive as boolean | undefined,
          ext: params.ext as string | undefined,
          limit: params.limit as number | undefined,
          cwd: ctx.cwd,
        });
        return formatToolResult(res, `${res.vault}:${res.folder} (${res.total_returned})`);
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  pi.registerTool({
    name: "vault_set_profile",
    label: tr("Update vault search profile"),
    description: "Save a vault's role (description) or intended use (task). Omitted fields are preserved.",
    promptSnippet: "Describe a vault for search routing",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    parameters: Type.Object({
      vault: Type.String(),
      description: Type.Optional(Type.String()),
      task: Type.Optional(Type.String()),
    }),
    renderResult,
    async execute(_id, params): Promise<ToolResult> {
      try {
        const { setVaultProfile } = await loadVaults();
        const profile = setVaultProfile({
          vault: params.vault as string,
          description: params.description as string | undefined,
          task: params.task as string | undefined,
        });
        return formatToolResult(profile, profile.alias);
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 10. vault_status
  pi.registerTool({
    name: "vault_status",
    label: tr("Obsidian Vault Status"),
    description:
      "Inspect configured Obsidian vaults, SQLite/FTS5 index stats, running companion availability, and CLI paths.",
    promptSnippet: "Check Obsidian vault list, index stats, and companion status",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      sync: Type.Optional(Type.Boolean()),
    }),
    renderCall: makeCallRenderer("status", (a) => String(a.vault ?? "default")),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        await loadStore();
        const ops = await loadOps();
        const res = await ops.opVaultStatus({
          vault: params.vault as string | undefined,
          sync: Boolean(params.sync),
          cwd: ctx.cwd,
        });
        return formatToolResult(
          res,
          !res.selected
            ? tr("Select a vault: ") + res.vaults.map(v => v.alias).join(", ")
            : tr("{0}: {1} notes, companion={2}", res.selected.alias, res.index.notes,
                res.companion_online ? tr("live") : tr("offline")),
        );
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // 11. daily
  pi.registerTool({
    name: "daily",
    label: tr("Obsidian Daily Note"),
    description:
      "Resolve, read, or append to today's (or YYYY-MM-DD) daily note using the vault's daily/periodic-notes config.",
    promptSnippet: "Read or append to today's Obsidian daily note",
    exposure: "deferred",
    namespace: OBSIDIAN_NAMESPACE,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    parameters: Type.Object({
      vault: Type.Optional(Type.String()),
      action: Type.Optional(StringEnum(["read", "append", "path"] as const)),
      date: Type.Optional(Type.String({ description: "Date formatted as YYYY-MM-DD" })),
      content: Type.Optional(Type.String()),
      heading: Type.Optional(Type.String()),
    }),
    renderCall: makeCallRenderer("daily", (a) => `${a.action ?? "read"}${a.date ? ` ${a.date}` : ""}`),
    renderResult,
    async execute(_id, params: Record<string, unknown>, _sig, _upd, ctx: ExtensionContext) {
      try {
        await loadStore();
        const ops = await loadOps();
        const res = await ops.opDaily(
          {
            vault: params.vault as string | undefined,
            action: params.action as "read" | "append" | "path" | undefined,
            date: params.date as string | undefined,
            content: params.content as string | undefined,
            heading: params.heading as string | undefined,
            cwd: ctx.cwd,
          },
          piMutate,
        );
        return formatToolResult(res, `${res.vault}:${res.path}`);
      } catch (err) {
        return formatToolError(err);
      }
    },
  });

  // /obsidian interactive TUI browser command
  pi.registerCommand("obsidian", {
    description: tr("Open the Obsidian browser, a note or a section (path.md#Heading)"),
    async getArgumentCompletions(argumentPrefix) {
      await loadStore();
      const { completeObsidianCommandArgs } = await loadMentions();
      return await completeObsidianCommandArgs(argumentPrefix, lastSessionCwd);
    },
    async handler(rawArgs, ctx) {
      if (!ctx.hasUI || ctx.mode !== "tui") {
        ctx.ui.notify(
          tr("The /obsidian command requires the interactive TUI. Use vault_search and note_read instead."),
          "error",
        );
        return;
      }

      await loadStore();
      const [{ vaultByToken, listVaults, defaultVault }, { ObsidianBrowser }, ops] = await Promise.all([
        loadVaults(),
        loadBrowser(),
        loadOps(),
      ]);

      let rest = (rawArgs ?? "").trim();
      const firstToken = rest.split(/\s+/, 1)[0];
      const aliases = Object.keys(listVaults(true));
      const explicit = vaultByToken(firstToken);
      if (explicit) rest = rest.slice(firstToken.length).trimStart();
      if (!aliases.length) {
        ctx.ui.notify(tr("No registered Obsidian vaults."), "warning");
        return;
      }
      const initialVault = explicit?.alias ?? defaultVault(ctx.cwd)?.alias ??
        await ctx.ui.select(tr("Select a vault"), aliases);
      if (!initialVault) return;

      const cleanedRest = ops.stripAtPrefix(rest);
      const section = /^(.+?\.md)#(.+)$/i.exec(cleanedRest);
      const isPath = Boolean(
        cleanedRest &&
          (section || /\.md$/i.test(cleanedRest) || cleanedRest.includes("/") || cleanedRest.includes("\\")),
      );

      const insert = await ctx.ui.custom<string | undefined>((tui, theme, _kb, done) =>
        new ObsidianBrowser({
          theme,
          rows: () => tui.terminal.rows,
          requestRender: () => tui.requestRender(),
          done,
          initialVault,
          initialPath: section?.[1] ?? (isPath ? cleanedRest : undefined),
          initialSection: section?.[2].trim(),
          initialQuery: !isPath && rest ? rest : undefined,
          cwd: ctx.cwd,
        }),
      );

      if (insert) ctx.ui.pasteToEditor(insert);
    },
  });
}
