# Desktop CLI

Use `obsidian help` for commands supported by the installed version. The official CLI requires a running desktop app with CLI support enabled. On Windows use the console launcher (`Obsidian.com`) for stdout.

Pass `vault=<registered name>` first, then the command and arguments. Quote the whole argument if the name contains spaces. Place output flags after the command. Inspect output even when the exit code is zero. For example, with the selected name in the shell variable `VAULT_NAME`:

```bash
obsidian "vault=$VAULT_NAME" base:query "path=Projects.base" format=json
```

- Use `tasks` for checkboxes, `bases` / `base:views` / `base:query` for native Base queries, and `open path=<path>` to display a canvas.
- Use `create path=<path> template=<name>` for a configured core template. Templates that call `tp.system.prompt()` require interaction; use finished Markdown for unattended writes.
- Use vault-relative `path=` for exact targeting. `file=` resolves a link name; include the extension for Bases and canvases. Without either, some commands target the active file. Include the extension when a filename contains dots. Use `open` or `newtab` to request a tab.
- CLI content expands literal `\n` and `\t`. Use note tools for backslashes, JSON, or payloads larger than about 3 KB. Use `note_props` for list properties: CLI `property:set type=list` can change vault-wide property types.
- CLI deletion uses trash by default. Permanent deletion requires explicit intent.
- For companion debugging, enable `dev:debug on`, reload with `plugin:reload id=obsidian-kit-companion`, then use `dev:errors`, `dev:console`, `dev:dom`, `dev:css` or `dev:screenshot`. A screenshot without a path prints its temporary location. Use `eval` for desktop API inspection.
