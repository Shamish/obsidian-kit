---
name: obsidian-bases
description: Create or edit Obsidian Bases (.base YAML), including filtered views, formulas, and summaries.
---

# Obsidian Bases

Write a YAML `.base` file. Set global or per-view `filters`, optional named `formulas`, and at least one view. For example:

```yaml
filters:
  and:
    - 'file.hasTag("project")'
views:
  - type: table
    name: Projects
    order:
      - file.name
      - status
```

Quote expressions containing YAML punctuation. In `properties`, use `note.status` to configure a note field's display name. Every `formula.X` must resolve to a defined formula. Parse the YAML and verify the view in Obsidian when available. If the file opens as plain text, check that the Bases core plugin is enabled.

See [syntax and examples](references/syntax.md) for view types, grouping, filters, durations and troubleshooting. Look up individual functions in the [function reference](references/FUNCTIONS_REFERENCE.md).
