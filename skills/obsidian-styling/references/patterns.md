### 1. Top badges / tags

Start every note with colored badge-style spans at the top (after title):

```markdown
<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:20px;">
<span style="background:#4479c4;color:white;padding:4px 14px;border-radius:6px;font-size:13px;font-weight:600;">🏷️ Badge 1</span>
<span style="background:#58a6ff;color:white;padding:4px 14px;border-radius:6px;font-size:13px;font-weight:600;">Badge 2</span>
</div>
```

Color palette (pick based on context):
- Blue `#4479c4` / `#58a6ff` — info, tech, system
- Purple `#6e40c9` — upgrade, migration
- Green `#3fb950` — success, running, stable
- Red `#f85149` — danger, error, critical
- Orange `#e3b241` — warning, attention

### 2. Callout blocks

Use GitHub-style callouts for important information:

```markdown
> [!INFO] Заголовок
> Текст информации...

> [!WARNING] Заголовок
> Текст предупреждения...

> [!NOTE] Заголовок
> Справочная заметка...

> [!TIP] Заголовок
> Полезный совет...

> [!SUMMARY] Заголовок
> Краткое резюме...
```

Rules:
- `INFO` — для определений, описаний, общих фактов
- `WARNING` — для критичных изменений, рисков, предупреждений
- `NOTE` — для справочной информации и подсказок
- `TIP` — для полезных советов и рекомендаций
- `SUMMARY` — для кратких итогов

### 3. Styled tables

Keep tables in Markdown by default. This preserves Obsidian wikilinks, embeds,
Markdown links, inline code, emphasis, and other Markdown syntax inside cells.

Add status colors directly inside Markdown cells when useful:

```markdown
| Service | Status |
|---------|--------|
| [[Service Name]] | <span style="color:#3fb950;">● running</span> |
```

Use an HTML table only when a styled layout is materially needed and every cell
contains plain text. Before converting a table, check all cells for wikilinks,
embeds, Markdown links, backticks, emphasis, or other Markdown formatting; keep
the table in Markdown if any of these are present. Escape HTML special
characters in plain-text cell content before placing it in HTML.

For a plain-text table, HTML attributes can provide consistent styling:

```html
<table>
<tr><th style="text-align:left;padding:8px;">Заголовок</th><th>...</th></tr>
<tr style="border-bottom:1px solid #30363d;"><td>Данные</td><td>...</td></tr>
</table>
```

For status columns, use inline color spans:
- Running/active: `<span style="color:#3fb950;">● running</span>`
- Stopped/inactive: `<span style="color:#8b949e;">● stopped</span>`
- Warning level: `<span style="color:#e3b241;">42%</span>`
- Error level: `<span style="color:#f85149;">56%</span>`

### 4. Styled info blocks (dark backgrounds)

For summaries, configs, and reference data:

```html
<div style="background:#1a1e24;border-radius:8px;padding:16px 20px;margin-bottom:16px;">
<table style="width:100%;border-collapse:collapse;">
<tr><td style="padding:8px;color:#8b949e;width:50%;">Label</td><td style="padding:8px;font-weight:600;">Value</td></tr>
</table>
</div>
```

### 5. Code blocks

Use standard markdown code blocks with language hint:

````markdown
```bash
command arg1 arg2
```
````

For fstab, config snippets, inline code — use backticks: `` `code` ``

### 6. Section structure

For new notes and newly added sections, organize numbered sections with emojis:

```markdown
## 1️⃣ Название раздела
## 2️⃣ Следующий раздел
## 3️⃣ ...
```

When styling an existing note, preserve every existing heading's text and
level, along with block IDs and other anchors. Do not add numbering or emojis
to existing headings as part of a styling-only edit: section links use the
heading text. Renaming or restructuring an existing heading is a separate task
that requires checking and updating affected links.

Subsections:
```markdown
### Шаг 1: Описание действия
### Шаг 2: ...
```

### 7. Checklists

Use markdown task lists with emoji prefixes for phases:

```markdown
### 🟡 До обновления
- [ ] Задача 1
- [ ] Задача 2

### 🔵 Во время обновления
- [ ] Задача 3

### 🟢 После обновления
- [ ] Задача 4
```

### 8. Related notes section

Use a styled table instead of bullet lists:

```markdown
## 🔗 Связанные заметки

| Заметка | Описание |
|---------|----------|
| [[Note Name]] | Краткое описание роли заметки |
```

### 9. Metadata at bottom

Always end with a footer:

```markdown
*Последнее обновление: YYYY-MM-DD | Автор/Источник*
```
