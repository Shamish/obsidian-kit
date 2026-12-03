import { locale, tr } from "../core/i18n";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { Duplex } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import {
  serveStdio,
  StdioServerTransport,
} from "@modelcontextprotocol/server/stdio";
import { getResourcePath } from "@openai/mcp-extensions/server";
import { z } from "zod";
import { ByteCache } from "../core/cache";
import {
  formatDateYmd,
  noteSummary,
  opDaily,
  opNoteDelete,
  opNoteMove,
  opNotePatch,
  opNoteProps,
  opNoteRead,
  opNoteWrite,
  opVaultGraph,
  opVaultLs,
  opVaultSearch,
  opVaultStatus,
  resolveDailyNoteRel,
  stripAtPrefix,
  withLocalFileLock,
} from "../core/ops";
import {
  markdownPath,
  normalizeRelPath,
  obsidianPath,
  readTextExact,
  samePath,
  vaultFile,
  within,
  writeTextPreservingNewline,
} from "../core/paths";
import { PreviewError, type PreviewSnapshot, VERSION, errorMessage } from "../core/protocol";
import {
  decodeTemplateVar,
  noteResourceUri,
  vaultResourceUri,
} from "../core/uris";
import { defaultVault, listVaults, resolveVault, setVaultProfile, type VaultInfo } from "../core/vaults";
import {
  listRecentNotes,
  onVaultChange,
  queryGraph,
  reindexFile,
  searchVault,
  vaultIndexStats,
} from "../index/store";
import {
  getCompanionActive,
  getCompanionHealth,
  getCompanionStatus,
  openInCompanion,
  renderWithCompanion,
} from "./bridge";
import { CompressedThemes } from "./themes";

const compress = promisify(gzip);
const themes = new CompressedThemes();

const htmlText = readFileSync(new URL("./viewer.html", import.meta.url), "utf8")
  .replace('<html lang="en">', '<html lang="' + locale + '">');
const uiRevision = createHash("sha256").update(htmlText).digest("hex").slice(0, 20);
const viewerUri = `ui://obsidian-kit/viewer-${uiRevision}.html`;
let editorUri = "ui://obsidian-kit/editor-dev.js.gz";
try {
  const runtimeMeta = JSON.parse(
    readFileSync(new URL("./runtime.json", import.meta.url), "utf8"),
  ) as { editorUri?: string };
  if (runtimeMeta.editorUri) editorUri = runtimeMeta.editorUri;
} catch {
  // Handled when running before build runtime manifest exists.
}

declare const OBSIDIAN_KIT_LOGO_SVG: string;
const OBSIDIAN_KIT_ICON = {
  src: `data:image/svg+xml;base64,${Buffer.from(OBSIDIAN_KIT_LOGO_SVG, "utf8").toString("base64")}`,
  mimeType: "image/svg+xml",
  sizes: ["64x64"],
};

const appOnlyMeta = { ui: { visibility: ["app"] as const } };
const previewMeta = {
  ui: { resourceUri: viewerUri },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: tr("Obsidian Viewer") },
      { type: "global", title: "Obsidian" },
    ],
  },
  "openai/ui": {
    entrypoints: [{ type: "file", extensions: [".md"] }],
  },
};

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function jsonText(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2),
      },
    ],
  };
}

function uiResult<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload),
      },
    ],
    structuredContent: payload,
    _meta: payload,
  };
}

function toolFailure(error: unknown) {
  const timedOut = error instanceof Error && error.name === "TimeoutError";
  return {
    content: [
      {
        type: "text" as const,
        text: timedOut
          ? tr("Obsidian did not respond in time.")
          : errorMessage(error),
      },
    ],
    isError: true,
    _meta: {
      errorCode: timedOut
        ? "TIMEOUT"
        : error instanceof PreviewError
          ? error.code
          : "ERROR",
    },
  };
}

export function serveConnection(stream: Duplex, relayCwd: string) {
  return serveStdio(
    () => {
      const snapshots = new ByteCache<{
        vaultPath: string;
        file: string;
        links: PreviewSnapshot["links"];
      }>(2 * 1024 * 1024, 8);
      const subscribedUris = new Set<string>();

      const server = new McpServer(
        {
          name: "obsidian-kit",
          version: VERSION,
          icons: [OBSIDIAN_KIT_ICON],
        },
        {
          instructions: "Use vault aliases and vault-relative paths. If the vault is unclear, check vault_status for roots and roles.",
          capabilities: {
            resources: { subscribe: true, listChanged: true },
          },
        },
      );

      const unwatchVaults = onVaultChange((vault, relPath) => {
        if (!subscribedUris.size) return;
        const summaryUri = vaultResourceUri(vault.alias);
        if (subscribedUris.has(summaryUri)) {
          void server.server.sendResourceUpdated({ uri: summaryUri }).catch(() => {});
        }
        if (!relPath) return;
        const noteUri = noteResourceUri(vault.alias, relPath);
        for (const sub of subscribedUris) {
          if (
            sub === noteUri ||
            (process.platform === "win32" && sub.toLowerCase() === noteUri.toLowerCase())
          ) {
            void server.server.sendResourceUpdated({ uri: sub }).catch(() => {});
          }
        }
        const dailyUri = vaultResourceUri(vault.alias, "daily");
        if (subscribedUris.has(dailyUri)) {
          try {
            const todayRel = resolveDailyNoteRel(vault, formatDateYmd());
            if (samePath(todayRel, relPath)) {
              void server.server.sendResourceUpdated({ uri: dailyUri }).catch(() => {});
            }
          } catch {
            // Ignore daily note path resolution errors.
          }
        }
      });

      stream.once("close", () => {
        snapshots.clear();
        subscribedUris.clear();
        unwatchVaults();
      });

      server.server.setRequestHandler("resources/subscribe", (req) => {
        subscribedUris.add(req.params.uri);
        return {};
      });
      server.server.setRequestHandler("resources/unsubscribe", (req) => {
        subscribedUris.delete(req.params.uri);
        return {};
      });

      async function resolveSessionCwd(explicitVault?: string): Promise<string | null> {
        if (explicitVault?.trim() || !server.server.getClientCapabilities()?.roots) return relayCwd;
        // Re-evaluate roots on every implicit selection: a workspace can change between writes.
        const res = await server.server.listRoots(undefined, { timeout: 1000 }).catch(() => null);
        if (!res) return null;
        const vaults = Object.values(listVaults()).sort((a, b) => b.path.length - a.path.length);
        const matches = new Map<string, string>();
        for (const root of res.roots) {
          if (!root.uri.startsWith("file:")) continue;
          let rootPath: string;
          try {
            rootPath = fileURLToPath(root.uri);
          } catch {
            continue;
          }
          const match = vaults.find(v => within(v.path, rootPath));
          if (match) matches.set(match.alias, rootPath);
        }
        if (matches.size > 1) return null;
        return matches.values().next().value ?? relayCwd;
      }

      async function elicitConfirm(message: string, fieldTitle: string): Promise<boolean | null> {
        const caps = server.server.getClientCapabilities();
        if (!caps?.elicitation) return null;
        try {
          const res = await server.server.elicitInput({
            mode: "form",
            message,
            requestedSchema: {
              type: "object",
              properties: {
                confirm: { type: "boolean", title: fieldTitle, default: false },
              },
              required: ["confirm"],
            },
          });
          return res.action === "accept" && res.content?.confirm === true;
        } catch {
          return null;
        }
      }

      const completeVaultAlias = (value: string) => {
        const low = value.trim().toLowerCase();
        return Object.values(listVaults(true))
          .map((v) => v.alias)
          .filter((alias) => !low || alias.toLowerCase().startsWith(low));
      };

      // --- UI Resources ---
      server.registerResource(
        "Obsidian Kit Viewer",
        viewerUri,
        { mimeType: "text/html;profile=mcp-app", icons: [OBSIDIAN_KIT_ICON] },
        async () => ({
          contents: [
            {
              uri: viewerUri,
              mimeType: "text/html;profile=mcp-app",
              text: htmlText,
              _meta: {
                ui: {
                  prefersBorder: false,
                  permissions: { clipboardWrite: {} },
                },
                "openai/ui": {
                  preferredDisplayMode: "fullscreen",
                  availableDisplayModes: ["inline", "fullscreen"],
                },
              },
            },
          ],
        }),
      );

      server.registerResource(
        "Obsidian Kit CodeMirror Editor",
        editorUri,
        { mimeType: "application/gzip", icons: [OBSIDIAN_KIT_ICON] },
        async () => {
          const { readFile } = await import("node:fs/promises");
          const bytes = await readFile(new URL("./editor.js.gz", import.meta.url));
          return {
            contents: [
              {
                uri: editorUri,
                mimeType: "application/gzip",
                blob: bytes.toString("base64"),
              },
            ],
          };
        },
      );

      // --- Vault & Note Resources (register /active and /daily BEFORE /{+path}) ---
      server.registerResource(
        "obsidian-vault-summary",
        new ResourceTemplate("obsidian://vault/{vault}", {
          list: async () => ({
            resources: Object.values(listVaults(true)).map((v) => ({
              uri: vaultResourceUri(v.alias),
              name: `${v.alias} (${v.name})`,
              title: tr("Vault {0} ({1})", v.alias, v.name),
              description: tr("Index summary, tags and recent notes in {0}", v.description || v.name),
              mimeType: "application/json",
            })),
          }),
          complete: { vault: completeVaultAlias },
        }),
        {
          title: tr("Obsidian Vault Summary"),
          description: "JSON summary of vault index stats, companion status, recent notes, and top tags.",
          mimeType: "application/json",
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (uri, variables) => {
          const v = resolveVault(decodeTemplateVar(variables.vault));
          const [stats, companion, recent, tagsRes] = await Promise.all([
            vaultIndexStats(v),
            getCompanionStatus(v.path),
            listRecentNotes(v, 15),
            queryGraph(v, { action: "tags", limit: 20 }),
          ]);
          const payload = {
            alias: v.alias,
            name: v.name,
            path: v.path,
            index: stats,
            companion_online: companion.online,
            active_file: companion.activeFile,
            recent: recent.map((item) => ({
              ...item,
              uri: noteResourceUri(v.alias, item.path),
            })),
            top_tags: (tagsRes as { tags?: unknown }).tags ?? [],
          };
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: "application/json",
                text: JSON.stringify(payload, null, 2),
              },
            ],
          };
        },
      );

      server.registerResource(
        "obsidian-vault-active",
        new ResourceTemplate("obsidian://vault/{vault}/active", {
          list: async () => ({
            resources: Object.values(listVaults(true)).map((v) => ({
              uri: vaultResourceUri(v.alias, "active"),
              name: `${v.alias}: active note`,
              title: tr("[{0}] Active note", v.alias),
              description: tr("Current Obsidian Desktop tab for {0}", v.alias),
              mimeType: "text/markdown",
            })),
          }),
          complete: { vault: completeVaultAlias },
        }),
        {
          title: tr("Active Obsidian Note"),
          description: "Markdown content of the currently active note in Obsidian Desktop.",
          mimeType: "text/markdown",
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (uri, variables) => {
          const v = resolveVault(decodeTemplateVar(variables.vault));
          const companion = await getCompanionStatus(v.path);
          if (!companion.activeFile) {
            return {
              contents: [
                {
                  uri: uri.href,
                  mimeType: "text/markdown",
                  text: tr("> No active note. Obsidian is closed or there is no active tab for {0}.\n", v.alias),
                },
              ],
            };
          }
          const rel = normalizeRelPath(companion.activeFile);
          const abs = vaultFile(v.path, rel);
          const text = existsSync(abs)
            ? await readTextExact(abs)
            : tr("> Active file not found on disk: {0}\n", rel);
          return {
            contents: [{ uri: uri.href, mimeType: "text/markdown", text }],
          };
        },
      );

      server.registerResource(
        "obsidian-vault-daily",
        new ResourceTemplate("obsidian://vault/{vault}/daily", {
          list: async () => ({
            resources: Object.values(listVaults(true)).map((v) => ({
              uri: vaultResourceUri(v.alias, "daily"),
              name: `${v.alias}: daily note`,
              title: tr("[{0}] Daily note", v.alias),
              description: tr("Today’s daily note in {0}", v.alias),
              mimeType: "text/markdown",
            })),
          }),
          complete: { vault: completeVaultAlias },
        }),
        {
          title: tr("Today's Daily Note"),
          description: "Markdown content of today's daily note resolved via daily/periodic-notes config.",
          mimeType: "text/markdown",
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (uri, variables) => {
          const v = resolveVault(decodeTemplateVar(variables.vault));
          const rel = resolveDailyNoteRel(v, formatDateYmd());
          const abs = vaultFile(v.path, rel);
          const text = existsSync(abs)
            ? await readTextExact(abs)
            : tr("> Today’s daily note has not been created yet: {0}\n", rel);
          return {
            contents: [{ uri: uri.href, mimeType: "text/markdown", text }],
          };
        },
      );

      server.registerResource(
        "obsidian-vault-note",
        new ResourceTemplate("obsidian://vault/{vault}/{+path}", {
          list: async () => {
            const resources: Array<{
              uri: string;
              name: string;
              title: string;
              description: string;
              mimeType: string;
            }> = [];
            for (const v of Object.values(listVaults(true))) {
              const recent = await listRecentNotes(v, 20);
              for (const item of recent) {
                resources.push({
                  uri: noteResourceUri(v.alias, item.path),
                  name: item.title,
                  title: `[${v.alias}] ${item.title}`,
                  description: item.path,
                  mimeType: "text/markdown",
                });
              }
            }
            return { resources };
          },
          complete: {
            vault: completeVaultAlias,
            path: async (value, context) => {
              const v = resolveVault(context?.arguments?.vault, await resolveSessionCwd(context?.arguments?.vault));
              const q = value.trim();
              if (!q) {
                return (await listRecentNotes(v, 20)).map((i) => i.path);
              }
              const res = await searchVault(v, { text: q, limit: 20 });
              return res.results.map((i) => i.path);
            },
          },
        }),
        {
          title: tr("Obsidian Note"),
          description: "Read any Markdown note from a configured Obsidian vault by alias and path.",
          mimeType: "text/markdown",
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (uri, variables) => {
          const v = resolveVault(decodeTemplateVar(variables.vault));
          const rel = normalizeRelPath(decodeTemplateVar(variables.path));
          const abs = vaultFile(v.path, rel);
          if (!existsSync(abs)) {
            throw new Error(tr("File not found: {0}", rel));
          }
          const text = await readTextExact(abs);
          return {
            contents: [{ uri: uri.href, mimeType: "text/markdown", text }],
          };
        },
      );

      // --- 12 Agent Tools ---
      server.registerTool(
        "note_read",
        {
          title: tr("Read note"),
          description:
            "Read a vault note as markdown, outline, frontmatter JSON, or a specific heading/block/frontmatter section.",
          inputSchema: z.object({
            vault: z.string().optional().describe("Registered vault alias, name or path"),
            path: z.string().describe("Vault-relative path to the note"),
            compact: z.boolean().optional().describe("Outline is compact by default. Set false for URI and detailed heading entries."),
            format: z
              .enum(["markdown", "outline", "frontmatter", "section"])
              .default("markdown"),
            section_type: z.enum(["heading", "block", "frontmatter"]).optional(),
            target: z.string().optional().describe("Heading path ('H1::H2'), block id, or frontmatter key"),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opNoteRead({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "note_write",
        {
          title: tr("Write note"),
          description:
            "Create, overwrite, or append a note in a vault while preserving line endings and updating the local index.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string(),
            content: z.string(),
            mode: z.enum(["create", "overwrite", "append"]).default("overwrite"),
            force: z.boolean().default(false).describe("Allow overwriting when mode='create'"),
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opNoteWrite({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "note_patch",
        {
          title: tr("Patch note"),
          description:
            "Patch heading/block/frontmatter/text with content, or use target_type=heading to insert_section (title, position), move_section (destination, position), or swap_sections (other sibling). Section operations include descendants.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string(),
            operation: z.enum(["replace", "append", "prepend", "insert_section", "move_section", "swap_sections"]),
            target_type: z.enum(["heading", "block", "frontmatter", "text"]),
            target: z.string().describe("Heading path ('H1::H2'), block id, frontmatter key, or old exact text for target_type='text'"),
            content: z.string().optional(),
            title: z.string().optional(),
            destination: z.string().optional(),
            other: z.string().optional(),
            position: z.enum(["before", "after", "first_child", "last_child"]).optional(),
            content_type: z.string().optional(),
            create_if_missing: z.boolean().default(false),
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opNotePatch({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "note_props",
        {
          title: tr("Read or edit frontmatter"),
          description: "Inspect, set, or remove YAML frontmatter properties safely via YAML AST.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string(),
            action: z.enum(["get", "set", "remove"]).default("get"),
            props: z.record(z.string(), z.unknown()).optional(),
            keys: z.array(z.string()).optional(),
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opNoteProps({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "note_move",
        {
          title: tr("Move or rename note"),
          description:
            "Move or rename a note. Uses running Obsidian app.fileManager.renameFile to update wikilinks when open; otherwise moves safely on disk.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string(),
            destination: z.string(),
            allow_overwrite: z.boolean().default(false),
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            const cwd = await resolveSessionCwd(args.vault);
            let allowOverwrite = Boolean(args.allow_overwrite);
            if (!allowOverwrite) {
              const v = resolveVault(args.vault, cwd);
              const srcRel = normalizeRelPath(stripAtPrefix(args.path), "path");
              const dstRel = normalizeRelPath(stripAtPrefix(args.destination), "destination");
              const srcAbs = vaultFile(v.path, srcRel);
              const dstAbs = vaultFile(v.path, dstRel);
              if (!samePath(srcAbs, dstAbs) && existsSync(dstAbs)) {
                const elicited = await elicitConfirm(
                  tr("Overwrite existing note {0}:{1}?", v.alias, dstRel),
                  tr("Confirm overwrite"),
                );
                if (elicited === false) {
                  return toolFailure(new Error(tr("Move canceled by user.")));
                }
                if (elicited === true) {
                  allowOverwrite = true;
                }
              }
            }
            return jsonText(
              await opNoteMove({ ...args, allow_overwrite: allowOverwrite, cwd }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "note_delete",
        {
          title: tr("Delete note"),
          description: "Delete a note from disk (requires confirmation) and remove it from the local index.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string(),
            confirm: z.boolean().default(false).describe("Must be true when interactive elicitation is unavailable"),
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            const cwd = await resolveSessionCwd(args.vault);
            const v = resolveVault(args.vault, cwd);
            const rel = normalizeRelPath(stripAtPrefix(args.path));
            const abs = vaultFile(v.path, rel);
            if (!existsSync(abs)) {
              throw new Error(tr("File not found: {0}", rel));
            }

            let confirmed = Boolean(args.confirm);
            const graph = (await queryGraph(v, {
              action: "backlinks",
              path: rel,
              limit: 5,
            })) as { total?: number; backlinks?: Array<{ source: string }> };
            const incoming = graph.total ?? 0;
            const sources = (graph.backlinks ?? []).map((b) => b.source).join(", ");
            const elicited = await elicitConfirm(
              tr("Delete note {0}:{1}? Backlinks: {2}{3}.", v.alias, rel, incoming, sources ? ` (${sources})` : ""),
              tr("Confirm deletion"),
            );
            if (elicited === false) {
              return toolFailure(new Error(tr("Deletion canceled by user.")));
            }
            if (elicited === true) {
              confirmed = true;
            }

            return jsonText(
              await opNoteDelete({ vault: v.alias, path: rel, confirm: confirmed, cwd }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "vault_search",
        {
          title: tr("Search vault index"),
          description:
            "Search notes via incremental SQLite FTS5 BM25, tags, YAML type, path prefix, mtime, or JsonLogic filters.",
          inputSchema: z.object({
            vault: z.string().optional(),
            text: z.string().optional(),
            tag: z.union([z.string(), z.array(z.string())]).optional(),
            type: z.string().optional(),
            path_prefix: z.string().optional(),
            modified_after: z.union([z.string(), z.number()]).optional(),
            orphans: z.boolean().optional(),
            query: z.record(z.string(), z.unknown()).optional().describe("JsonLogic expression"),
            limit: z.number().int().min(1).max(200).default(25),
            compact: z.boolean().optional().describe("Hits contain path and context by default. Set false for title, score and URI."),
            context_length: z.number().int().min(40).max(400).default(120),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opVaultSearch({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "vault_graph",
        {
          title: tr("Query wikilink graph"),
          description:
            "Query local wikilink graph: backlinks, outgoing links, unresolved links, orphan notes, deadend notes, or tag counts.",
          inputSchema: z.object({
            vault: z.string().optional(),
            action: z.enum([
              "backlinks",
              "outgoing",
              "unresolved",
              "orphans",
              "deadends",
              "tags",
            ]),
            path: z.string().optional().describe("Vault-relative path (required for 'backlinks' and 'outgoing')"),
            limit: z.number().int().min(1).max(500).default(100),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opVaultGraph({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "vault_ls",
        {
          title: tr("List vault directory"),
          description: "List subdirectories and files in a vault folder cleanly without noise directories.",
          inputSchema: z.object({
            vault: z.string().optional(),
            folder: z.string().default(""),
            recursive: z.boolean().default(false),
            ext: z.string().optional(),
            limit: z.number().int().min(1).max(1000).default(200),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opVaultLs({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "vault_set_profile",
        {
          title: tr("Update vault search profile"),
          description: "Save a vault's role (description) or intended use (task) for search routing. Omitted fields are preserved.",
          inputSchema: z.object({
            vault: z.string().trim().min(1),
            description: z.string().trim().min(1).optional(),
            task: z.string().trim().min(1).optional(),
          }),
          annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
        },
        async (args) => {
          try {
            return jsonText(setVaultProfile(args));
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "vault_status",
        {
          title: tr("Vault and companion status"),
          description:
            "Inspect configured Obsidian vaults, SQLite/FTS5 index stats, running companion availability, and CLI paths.",
          inputSchema: z.object({
            vault: z.string().optional(),
            sync: z.boolean().default(false).describe("Run an incremental index sync first"),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opVaultStatus({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "daily",
        {
          title: tr("Daily note helper"),
          description:
            "Resolve, read, or append to today's (or specific YYYY-MM-DD) daily note using the vault's daily/periodic-notes config.",
          inputSchema: z.object({
            vault: z.string().optional(),
            action: z.enum(["read", "append", "path"]).default("read"),
            date: z.string().optional().describe("YYYY-MM-DD"),
            content: z.string().optional(),
            heading: z.string().optional().describe("Optional heading under which to append"),
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
        },
        async (args) => {
          try {
            return jsonText(
              await opDaily({ ...args, cwd: await resolveSessionCwd(args.vault) }),
            );
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "note_preview",
        {
          title: tr("Obsidian Viewer"),
          description:
            "Open a new embedded reader when the user asks to see a note. An open reader refreshes automatically after edits. Do not call this tool to refresh it. Use mode=workspace for browsing or editing.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string().min(1).optional(),
            mode: z.enum(["reader", "workspace"]).optional(),
            file: z
              .object({
                name: z.string(),
                resourceUri: z.string(),
              })
              .optional(),
          }),
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
          icons: [OBSIDIAN_KIT_ICON],
          _meta: previewMeta,
        },
        async ({ vault, path: rawPath, mode }, ctx) => {
          try {
            const vaults = Object.values(listVaults());
            const hostFile = getResourcePath(ctx.mcpReq._meta);
            let chosenVault: VaultInfo | null = null;
            let rel: string | null = null;

            if (!rawPath && hostFile) {
              const abs = await markdownPath(hostFile);
              chosenVault = resolveVault(undefined, abs);
              if (!within(chosenVault.path, abs)) {
                throw new PreviewError(
                  "OUTSIDE_VAULT",
                  tr("This file is outside the configured Obsidian vaults."),
                );
              }
              rel = obsidianPath(chosenVault.path, abs);
            } else {
              const sessionCwd = await resolveSessionCwd(vault);
              if (!vault?.trim() && !rawPath && !defaultVault(sessionCwd)) {
                return uiResult({
                  mode: "workspace", vault: null, path: null, recent: [],
                  vaults: vaults.map(({ alias, name }) => ({ alias, name })),
                });
              }
              chosenVault = resolveVault(vault, sessionCwd);
              if (rawPath) {
                rel = normalizeRelPath(stripAtPrefix(rawPath));
              } else {
                const active = await getCompanionActive(chosenVault.path);
                if (active?.path) {
                  rel = active.path;
                } else {
                  const recent = await listRecentNotes(chosenVault, 1);
                  rel = recent[0]?.path ?? null;
                }
              }
            }

            const companionOnline = await getCompanionHealth(chosenVault.path);
            const recent = await listRecentNotes(chosenVault, 10);
            const absFile = rel ? vaultFile(chosenVault.path, rel) : null;
            const fileUri = absFile ? pathToFileURL(absFile).href : undefined;
            const resourceUri = rel ? noteResourceUri(chosenVault.alias, rel) : undefined;
            let summary: Record<string, unknown> = {
              vault: chosenVault.alias,
              path: rel,
              uri: resourceUri,
              companion_online: companionOnline,
            };

            if (rel && absFile && existsSync(absFile)) {
              const text = await readTextExact(absFile);
              summary = {
                ...summary,
                ...noteSummary(rel, text),
              };
            }

            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(summary),
                },
              ],
              structuredContent: {
                mode: mode ?? (rawPath || hostFile ? "reader" : "workspace"),
                vault: chosenVault.alias,
                path: rel,
                vaults: vaults.map((v) => ({ alias: v.alias, name: v.name })),
                companionOnline,
                recent,
                fileUri,
                resourceUri,
              },
            };
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      // --- 6 App-Only UI Tools (hidden from LLM models via visibility: ["app"]) ---
      server.registerTool(
        "ui_vaults",
        {
          title: tr("UI list vaults"),
          description: "List configured vaults and active note for viewer navigation.",
          inputSchema: z.object({}),
          annotations: { readOnlyHint: true, openWorldHint: false },
          _meta: appOnlyMeta,
        },
        async () => {
          try {
            const vaults = Object.values(listVaults(true));
            const def = defaultVault(await resolveSessionCwd());
            const companion = def ? await getCompanionStatus(def.path) : null;
            const recent = def ? await listRecentNotes(def, 15) : [];

            return uiResult({
              vaults: vaults.map((v) => ({ alias: v.alias, name: v.name })),
              defaultVault: def?.alias ?? null,
              activePath: companion?.activeFile || recent[0]?.path || null,
              companionOnline: companion?.online ?? false,
              recent,
            });
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "ui_search",
        {
          title: tr("UI quick search"),
          description: "Search notes or return recent notes for interactive viewer picker.",
          inputSchema: z.object({
            vault: z.string().optional(),
            text: z.string().default(""),
            limit: z.number().int().min(1).max(50).default(20),
          }),
          annotations: { readOnlyHint: true, openWorldHint: false },
          _meta: appOnlyMeta,
        },
        async ({ vault, text, limit }) => {
          try {
            const v = resolveVault(vault, await resolveSessionCwd(vault));
            if (!text.trim()) {
              return uiResult({
                vault: v.alias,
                items: await listRecentNotes(v, limit),
              });
            }
            const res = await searchVault(v, { text, limit, context_length: 90 });
            return uiResult({
              vault: v.alias,
              items: res.results,
              total_found: res.total_found,
            });
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "ui_render",
        {
          title: tr("UI render note"),
          description: "Render note natively via Obsidian companion or offline fallback.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string(),
            styleRevision: z.string().max(64).optional(),
            contentRevision: z.string().max(64).optional(),
            ifFileVersion: z.string().max(128).optional(),
            width: z.number().int().min(200).max(8192).optional(),
            fresh: z.boolean().optional(),
          }),
          annotations: { readOnlyHint: true, openWorldHint: false },
          _meta: appOnlyMeta,
        },
        async ({ vault, path: rawPath, styleRevision, contentRevision, ifFileVersion, width, fresh }, ctx) => {
          try {
            const v = resolveVault(vault, await resolveSessionCwd(vault));
            const rel = normalizeRelPath(stripAtPrefix(rawPath));
            const abs = vaultFile(v.path, rel);
            if (!existsSync(abs)) {
              throw new PreviewError("NOT_FOUND", tr("File not found: {0}", rel));
            }

            const fileStat = await stat(abs, { bigint: true });
            const fileVersion = `${fileStat.mtimeNs}:${fileStat.ctimeNs}:${fileStat.size}`;
            if (!fresh && ifFileVersion === fileVersion) {
              return uiResult({ unchanged: true });
            }
            const native = await renderWithCompanion(
              v.path,
              abs,
              { styleRevision, width, fresh: fresh || !!ifFileVersion },
              AbortSignal.any([ctx.mcpReq.signal, AbortSignal.timeout(25_000)]),
            ).catch((err) => {
              if (ctx.mcpReq.signal.aborted) throw err;
              if (err instanceof PreviewError && err.code === "OBSIDIAN_UNAVAILABLE") {
                return null;
              }
              return null;
            });

            if (native) {
              const renderId = randomUUID();
              const linkBytes = 2 * (abs.length + JSON.stringify(native.links).length);
              if (linkBytes <= 1024 * 1024) {
                snapshots.set(
                  renderId,
                  { vaultPath: v.path, file: abs, links: native.links },
                  linkBytes,
                  Date.now() + 30 * 60 * 1000,
                );
              }
              const renderedRevision = digest(native.html);
              const [packed, styles] = await Promise.all([
                compress(
                  Buffer.from(
                    JSON.stringify({
                      ...native,
                      css: undefined,
                      html:
                        contentRevision === renderedRevision
                          ? undefined
                          : native.html,
                      contentRevision: renderedRevision,
                      links: undefined,
                      renderId,
                    }),
                  ),
                ),
                themes.get(native.css, native.styleRevision),
              ]);
              return uiResult({
                mode: "native" as const,
                fileVersion,
                vault: v.alias,
                path: rel,
                fileUri: pathToFileURL(abs).href,
                resourceUri: noteResourceUri(v.alias, rel),
                encoding: "gzip-base64",
                snapshot: packed.toString("base64"),
                styles: styles?.toString("base64"),
              });
            }

            const text = await readTextExact(abs);
            const st = await stat(abs);
            const summary = noteSummary(rel, text);
            return uiResult({
              mode: "offline" as const,
              fileVersion,
              vault: v.alias,
              path: rel,
              fileUri: pathToFileURL(abs).href,
              resourceUri: noteResourceUri(v.alias, rel),
              revision: digest(text),
              mtimeMs: st.mtimeMs,
              text,
              summary,
            });
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "ui_read_source",
        {
          title: tr("UI read raw source"),
          description: "Read raw Markdown source with revision/mtime for interactive editor.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string(),
          }),
          annotations: { readOnlyHint: true, openWorldHint: false },
          _meta: appOnlyMeta,
        },
        async ({ vault, path: rawPath }) => {
          try {
            const v = resolveVault(vault, await resolveSessionCwd(vault));
            const rel = normalizeRelPath(stripAtPrefix(rawPath));
            const abs = vaultFile(v.path, rel);
            const text = await readTextExact(abs);
            const st = await stat(abs);
            return uiResult({
              vault: v.alias,
              path: rel,
              fileUri: pathToFileURL(abs).href,
              resourceUri: noteResourceUri(v.alias, rel),
              text,
              revision: digest(text),
              mtimeMs: st.mtimeMs,
              writable: true,
            });
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "ui_save_source",
        {
          title: tr("UI save edited source"),
          description: "Persist edited Markdown with optimistic revision check and update index.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string(),
            text: z.string().max(2 * 1024 * 1024),
            expectedRevision: z.string().optional(),
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
          _meta: appOnlyMeta,
        },
        async ({ vault, path: rawPath, text, expectedRevision }) => {
          try {
            const v = resolveVault(vault, await resolveSessionCwd(vault));
            const rel = normalizeRelPath(stripAtPrefix(rawPath));
            const abs = vaultFile(v.path, rel);
            return await withLocalFileLock(abs, async () => {
              if (expectedRevision) {
                if (!existsSync(abs)) {
                  throw new PreviewError(
                    "CONFLICT",
                    tr("The file was deleted or moved on disk."),
                  );
                }
                const current = await readTextExact(abs);
                if (digest(current) !== expectedRevision) {
                  throw new PreviewError(
                    "CONFLICT",
                    tr("The file changed on disk. Refresh before saving."),
                  );
                }
              }
              await writeTextPreservingNewline(abs, text, "overwrite");
              await reindexFile(v, rel);
              const written = await readTextExact(abs);
              const st = await stat(abs);
              return uiResult({
                vault: v.alias,
                path: rel,
                revision: digest(written),
                mtimeMs: st.mtimeMs,
                savedAt: Date.now(),
              });
            });
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      server.registerTool(
        "ui_open_in_obsidian",
        {
          title: tr("UI open note in Obsidian"),
          description: "Open the current note or a link target inside Obsidian Desktop.",
          inputSchema: z.object({
            vault: z.string().optional(),
            path: z.string().optional(),
            renderId: z.string().optional(),
            linkId: z.string().optional(),
            fragment: z.string().optional(),
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
          _meta: appOnlyMeta,
        },
        async ({ vault, path: rawPath, renderId, linkId, fragment }) => {
          try {
            if (renderId && linkId !== undefined) {
              const saved = snapshots.get(renderId);
              if (!saved) {
                throw new Error(tr("The link cache is out of date. Refresh the preview."));
              }
              const link = saved.links[linkId];
              if (!link) throw new Error(tr("Link not found."));
              if (link.external) {
                return uiResult({ externalUrl: link.target });
              }
              const targetAbs = await markdownPath(link.target);
              const opened = await openInCompanion(
                saved.vaultPath,
                targetAbs,
                link.fragment,
              );
              const targetVault = resolveVault(undefined, targetAbs);
              const rel = obsidianPath(targetVault.path, targetAbs);
              return uiResult({
                opened,
                vault: targetVault.alias,
                path: rel,
                obsidianUri: `obsidian://open?vault=${encodeURIComponent(targetVault.name)}&file=${encodeURIComponent(rel)}`,
              });
            }

            if (!rawPath) throw new Error(tr("Provide path or both renderId and linkId."));
            const v = resolveVault(vault, await resolveSessionCwd(vault));
            const rel = normalizeRelPath(stripAtPrefix(rawPath));
            const abs = vaultFile(v.path, rel);
            const opened = await openInCompanion(v.path, abs, fragment);
            return uiResult({
              opened,
              vault: v.alias,
              path: rel,
              obsidianUri: `obsidian://open?vault=${encodeURIComponent(v.name)}&file=${encodeURIComponent(rel)}`,
            });
          } catch (error) {
            return toolFailure(error);
          }
        },
      );

      return server;
    },
    { transport: new StdioServerTransport(stream, stream) },
  );
}
