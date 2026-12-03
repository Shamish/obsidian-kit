# Справочник MCP-инструментов `obsidian-kit`

Единый Local-First stdio MCP-сервер (общий worker через named pipe / Unix socket с idle-таймаутом 60с). Не зависит от рабочего каталога и не требует запущенного Obsidian для поиска, графа, чтения и записи.

## Адресация хранилищ

Use the [vault selection workflow](../SKILL.md) to choose a target from `vault_status().vaults`. Discovery reads the Obsidian registry (`obsidian.json`, overridable with `OBSIDIAN_REGISTRY`) and skips missing directories. SQLite stores the search index.

## Инструменты агента (12)

### 1. `note_read`
- `vault?`, `path`, `format`: `"markdown" | "outline" | "frontmatter" | "section"` (по умолчанию `"markdown"`).
- Для `format="outline"` по умолчанию возвращаются пути заголовков, идентификаторы блоков и ключи frontmatter. С `compact=false` также возвращаются URI и подробные записи заголовков. Путь из `headings` можно передать в `target`.
- Для `format="section"` укажи `section_type` (`"heading" | "block" | "frontmatter"`) и `target` (`"H1::H2"`, `block_id` или имя ключа).

### 2. `note_write`
- `vault?`, `path`, `content`, `mode`: `"create" | "overwrite" | "append"`, `force?` (перезапись при `mode="create"`).
- Сохраняет доминирующие переводы строк (`\r\n` vs `\n`), инкрементально обновляет SQLite/FTS5 индекс.

### 3. `note_patch`
- `vault?`, `path`, `operation`: `"replace" | "append" | "prepend"`, `target_type`: `"heading" | "block" | "frontmatter" | "text"`, `target`, `content`, `content_type?`, `create_if_missing?`.
- `target_type="text"` делает однозначную замену/вставку относительно уникального фрагмента `target`.

### 4. `note_props`
- `vault?`, `path`, `action`: `"get" | "set" | "remove"`, `props?`, `keys?`.
- Редактирует YAML через AST (`yaml`), сохраняя комментарии и остальные поля.

### 5. `note_move`
- `vault?`, `path`, `destination`, `allow_overwrite?`.
- Если в Obsidian включён плагин-компаньон `obsidian-kit-companion`, перемещает через `app.fileManager.renameFile` с обновлением всех `[[wikilink]]` (`links_updated: true`). При закрытом Obsidian переносит файл на диске (`links_updated: false`) и обновляет локальный индекс.

### 6. `note_delete`
- `vault?`, `path`, `confirm: boolean` (обязательно `true`). Удаляет заметку с диска и из индекса.

### 7. `vault_search`
- По умолчанию поиск возвращает только `path` и `context` для каждого результата. Передай `compact=false` для полной выдачи. Счётчик `total_found` и признак `truncated` сохраняются.
- `vault?`, `text?` (сначала точное имя файла, затем точные `aliases`, далее SQLite FTS5/BM25 и буквальные совпадения для `C++`/`llama.cpp`), `tag?`, `type?`, `path_prefix?`, `modified_after?`, `orphans?`, `query?` (JsonLogic над `path`, `content`, `tags`, `frontmatter`, `stat`, `links`, `backlinks`), `limit?` (до 200), `context_length?`.

### 8. `vault_graph`
- `vault?`, `action`:
  - `"backlinks"` (`path` обязателен) — кто ссылается на заметку;
  - `"outgoing"` (`path` обязателен) — исходящие вики-ссылки и их резолв;
  - `"unresolved"` — битые ссылки и отсутствующие якоря `#Заголовок` (с учётом вложений);
  - `"orphans"` — заметки без входящих ссылок;
  - `"deadends"` — заметки без исходящих ссылок;
  - `"tags"` — все теги с частотой.

### 9. `vault_ls`
- `vault?`, `folder?`, `recursive?`, `ext?`, `limit?`. Игнорирует `.obsidian`, `.git`, `.trash`, `.claude`, `.agents`, `.codex`, `node_modules`.

### 10. `vault_status`
- `vault?`, `sync?` — список хранилищ, статистика SQLite-индекса, статус компаньона Obsidian, активный файл в окне, пути CLI и предпочтения навыков в `workflows`. Если выбор неоднозначен, `selected` и `index` равны `null`. Если корни MCP относятся к разным хранилищам, автоматический выбор отключён даже при настроенном `defaultVault`. Выберите алиас из `vaults`.

### 11. `daily`
- `vault?`, `action`: `"read" | "append" | "path"`, `date?` (`YYYY-MM-DD`), `content?`, `heading?`. Читает настройки из `.obsidian/plugins/periodic-notes/data.json` или `.obsidian/daily-notes.json`.

### 12. `note_preview`
- Передайте `vault` и точный `path`, чтобы показать заметку в режиме чтения. Для поиска и правки укажите `mode="workspace"`.
- `vault?`, `path?`, `file?`, `mode?` — открывает интерактивный MCP App просмотрщик (Antigravity `aux_pane`/`global`, ChatGPT/Codex file entrypoint). Внутри UI работают живой рендер Obsidian (тема, MathJax, Mermaid, Dataview, Bases) при открытом приложении, офлайн Markdown-рендер при закрытом, вкладка **Правка** (CodeMirror 6 с автосохранением и проверкой конфликтов ревизий), кнопка **В чат** (с `resource_link` на заметку в Antigravity) и кнопка открытия `.md` в редакторе Antigravity.

## MCP Resources, Subscriptions, Roots и Elicitation

- **Ресурсы и шаблоны (`resources/list`, `resources/read`, `completion/complete`):**
  - `obsidian://vault/{vault}` (`application/json`) — сводка хранилища (счётчики индекса, статус компаньона, недавние заметки, топ тегов);
  - `obsidian://vault/{vault}/active` (`text/markdown`) — текущая открытая вкладка в Obsidian Desktop;
  - `obsidian://vault/{vault}/daily` (`text/markdown`) — сегодняшняя ежедневная заметка;
  - `obsidian://vault/{vault}/{+path}` (`text/markdown`) — чтение любой заметки (в `resources/list` перечислены по 20 недавних на хранилище; работает автокомплит `complete` по алиасу и FTS5-пути).
- **Подписки (`resources/subscribe`):** уведомления `notifications/resources/updated` при изменении файла через `fs.watch` или `reindexFile`.
- **Roots (`roots/list`):** при опущенном `vault` и объявленной capability `roots` сервер выбирает хранилище по workspace-корням сессии.
- **Elicitation (Form Mode):** в поддерживающих клиентах (например, Codex) `note_delete` запрашивает интерактивное подтверждение с числом `backlinks`, а `note_move` — подтверждение перезаписи существующего файла (с fallback на `confirm`/`allow_overwrite`).
