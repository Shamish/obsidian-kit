---
name: obsidian
description: Operate on Obsidian vaults (заметки, хранилища) through obsidian-kit, native Pi tools, or the desktop CLI. Covers vault selection, search, links, daily notes, and edits.
---

# Vault access

When the target is unknown, call `vault_status()` and inspect `vaults` (alias, name, absolute path, optional description and task). Resolve an explicit vault or a supplied file path against that inventory; for nested roots use the closest enclosing vault. For topic searches, match the query to the description and task. If the description is empty, inspect the vault guide or representative folders, and infer a role for this request. Save it with `vault_set_profile` only when requested or when `vault_status().workflows.autoProfile` is true. Ask if the role is unclear. Use `task` for the vault's intended use. Otherwise use the vault identified by the current workspace or, if only one is registered, that vault. If several still fit, ask which one the user means before writing. A runtime default alone does not establish intent. A null selected value means no unambiguous selection. Pass the resolved alias explicitly. If discovery reports no vaults, check the configured Obsidian registry and whether its directories are accessible.

Pass the resolved alias as `vault` to MCP/Pi, the registered name to the desktop CLI, and vault-relative paths to note tools. Use the discovered root for filesystem operations. Before edits, follow the selected vault's instructions (`AGENTS.md` when present) and existing note conventions. Preserve sensitive content during edits; external publication requires explicit permission.

Use obsidian-kit MCP in Codex/Antigravity. In Pi use the native `obsidian` namespace (discover via `tool_search("obsidian")` outside a vault). Search and graph work offline and sync changed files on demand.

- Read with `note_read` (Markdown, outline, frontmatter, section). Use `note_write` to create, overwrite or append. Supply finished Markdown when a template requires interactive input.
- Use `note_patch` for one edit. Address headings by full `H1::H2` path or unique name, and text by a unique match. For large or multi-part edits, direct UTF-8 editing is also available. Avoid PowerShell 5.1 for Markdown writes.
- Use `note_props` for typed frontmatter. CLI `property:set type=list` for tags or aliases corrupts vault type settings.
- Use `vault_search` for content and filters, `vault_graph` for links, orphans and tags, `daily` for configured daily notes, and `note_move` for moves. Ask for confirmation before `note_delete(confirm=true)`.
- When the user asks to see a note, call `note_preview` with its exact `vault` and vault-relative `path`. Each call opens a reader. After editing, let the existing preview refresh in place. Request `mode="workspace"` for browsing or editing. Pi lacks this tool. The viewer owns `ui_*` calls.
- Use the desktop CLI for tasks, Base queries, core templates, reload or eval. Put `vault=NAME` first and flags after the command. Inspect output even on exit 0. Use MCP for long content (~3500-byte CLI limit) or backslashes (CLI expands `\n` and `\t`).

## Specialized workflows

Use the matching format or workflow skill when needed: `obsidian-markdown`, `obsidian-bases`, `json-canvas`, `obsidian-styling`, or `process-clipping`.

Consult [MCP tools and JsonLogic](references/mcp.md) for arguments, [CLI commands](references/commands.md) for desktop operations, or [workflows](references/workflows.md) for multi-step vault tasks.
