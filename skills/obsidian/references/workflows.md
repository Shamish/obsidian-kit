# Vault workflows

Use the selected vault alias and vault-relative note paths throughout.

- **Create.** Search for related notes when duplicate detection matters. Write the complete Markdown with `note_write(mode="create")`; a successful write updates the index.
- **Patch.** Read the outline to get the heading path, then pass it to `note_patch(target_type="heading")`. Use `note_props(action="set")` for typed YAML updates, following the selected vault's property schema.
- **Search.** Combine text, tag and path filters with JsonLogic when needed. For a custom field, use its actual key under `frontmatter`, e.g. `{"==":[{"var":"frontmatter.status"},"active"]}` if those values exist in the vault.
- **Audit links.** Use `vault_graph` with `backlinks` for a note, `unresolved` for missing targets or anchors, and `orphans` or `deadends` for disconnected notes.
- **Move.** If link preservation matters, check backlinks and companion availability before moving. Inspect `links_updated` in the result. An offline move updates the file and index but leaves existing references for follow-up.
