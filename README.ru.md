[English](README.md) · **Русский**

<p align="center">
  <img src="assets/banner.png" alt="obsidian-kit — Заметки Obsidian для ИИ-агентов" width="100%">
</p>

<p align="center">
  <b>Единый Local-First движок Obsidian для AI-агентов: индекс SQLite FTS5, граф связей, живой просмотрщик и нативный TUI.</b>
</p>

<p align="center">
  <img src="assets/badges/node.svg" height="22" alt="Node.js >= 22.18">
  <img src="assets/badges/antigravity.svg" height="22" alt="Antigravity MCP App">
  <img src="assets/badges/codex.svg" height="22" alt="Codex MCP + UI">
  <img src="assets/badges/pi.svg" height="22" alt="Pi 1.6+ Native + TUI">
  <img src="assets/badges/sqlite.svg" height="22" alt="Index SQLite FTS5">
  <img src="assets/badges/license.svg" height="22" alt="License MIT">
</p>

<p align="center">
  <a href="#язык-интерфейса">Язык</a> ·
  <a href="#возможности">Возможности</a> ·
  <a href="#матрица-клиентов">Клиенты</a> ·
  <a href="#архитектура">Архитектура</a> ·
  <a href="#antigravity">Antigravity</a> ·
  <a href="#codex">Codex</a> ·
  <a href="#pi-coding-agent">Pi</a> ·
  <a href="#интерактивный-tui-браузер-pi">TUI <code>/obsidian</code></a> ·
  <a href="#каталог-инструментов">Инструменты</a>
</p>

---

**`obsidian-kit`** заменяет разрозненные REST-прокси единым локальным сервером и нативным расширением для работы с вашими хранилищами Obsidian. Полнотекстовый поиск, граф `[[wikilink]]`, безопасная работа с YAML frontmatter и просмотр заметок работают мгновенно прямо с диска, даже когда **Obsidian Desktop** закрыт.

Когда Obsidian Desktop запущен, встроенный тонкий компаньон `obsidian-kit-companion` автоматически подключается по локальному loopback-каналу и добавляет нативный DOM/CSS-рендер (включая темы, MathJax, Mermaid, Dataview и Bases), открытие заметок во вкладке и переименование с обновлением обратных ссылок.

## Возможности

| Направление | Что умеет |
|---|---|
| 🔎 **Инкрементальный индекс SQLite FTS5** | Встроенный `node:sqlite` в режиме WAL, полнотекстовый поиск с BM25-ранжированием (`unicode61`), фильтрация по тегам, YAML-полям, `type`, `path_prefix`, дате изменения и `JsonLogic`, плюс живой `fs.watch`. |
| 🔗 **Граф `[[wikilink]]` и аудит ссылок** | Мгновенные запросы `backlinks`, `outgoing`, битые ссылки (`unresolved`), заметки без входящих связей (`orphans`), тупики (`deadends`) и счётчики тегов. |
| ✏️ **Безопасные правки и YAML AST** | Точечные правки заголовков, блоков `^id`, frontmatter и точного текста (`note_patch`), пакетное редактирование свойств через YAML AST (`note_props`), сохранение окончаний строк и помощник `daily`. |
| 🖥️ **Dual-host MCP App Viewer & Editor** | Интерактивный просмотрщик для **Antigravity** (`aux_pane` + `global`) и **Codex / ChatGPT** (`openai/ui` по `.md`): ленивый редактор **CodeMirror 6** (`editor.js.gz`), вкладка «Исходник», оптимистичная блокировка и офлайн-рендер при закрытом Obsidian. |
| 🔌 **Тонкий плагин-компаньон** | Минималистичный `obsidian-kit-companion` внутри Obsidian Desktop: нативный рендер `/render`, открытие во вкладке `/open`, `app.fileManager.renameFile` в `/move`, проверка `/health` и активной заметки `/active`. |
| 📎 **MCP Resources, Roots и Elicitation** | Доступ через `@` к `obsidian://vault/{vault}`, `/active`, `/daily`, `/{+path}` с автодополнением FTS5, подписки `resources/subscribe`, определение хранилища по `roots/list` и form-подтверждения для `note_delete` и перезаписи `note_move`. |
| 💻 **Нативный пакет Pi + TUI `/obsidian`** | Работает in-process внутри Pi без MCP-слоя: 13 инструментов в `namespace: "obsidian"` (`exposure: "deferred"`), очередь мутаций `withFileMutationQueue`, автокомплит `@research:`/`@library:`, подтверждение удаления и перезаписи и полноэкранный TUI-браузер. |

## Матрица клиентов

| Клиент | Подключение | Инструменты | Интерактивный интерфейс | Навыки |
|---|---|---|---|---|
| **Antigravity** | Локальный плагин (`.gemini/config/plugins/obsidian-kit`) + `relay.mjs` | 13 агентских + 6 `ui_*` + MCP Resources | Боковая панель `Obsidian Viewer` (`aux_pane`) + глобальный режим + `updateModelContext` | 8 встроенных навыков из `skills/` |
| **Codex / ChatGPT** | `mcp_servers.obsidian-kit` в `~/.codex/config.toml` | 13 агентских + 6 `ui_*` + MCP Resources | Inline / Fullscreen Viewer (`openai/ui` для `.md`) + вставка фрагмента через `sendMessage` | `~/.agents/skills` (junction на `skills/*`) |
| **Pi Coding Agent** | Нативный пакет (`pi install ...`) in-process | 13 инструментов (`namespace: "obsidian"`) | Полноэкранный TUI `/obsidian` + `@research:`/`@library:` автокомплит + `ctx.ui.confirm` | Автоподгрузка из `pi.skills` |

## Как это выглядит

> **«Найди в хранилище заметки с тегом `topic/research`, у которых сломаны ссылки».**
> Агент синхронизирует SQLite-индекс с диском по `mtime`/`size` и вызывает `vault_search` + `vault_graph(action="unresolved")` — даже если окно Obsidian сейчас закрыто.

> **«Открой эту заметку в просмотрщике, я подправлю таблицу и перешлю тебе абзац».**
> Вызов `note_preview` открывает интерактивный MCP App Viewer в **Antigravity** или **Codex**: с открытым Obsidian рендерится нативная тема с MathJax/Mermaid/Bases, без Obsidian включается офлайн-рендер, а кнопка правки лениво подгружает CodeMirror 6.

> **«Перенеси старую заметку в архив, чтобы не посыпались ссылки».**
> При запущенном Obsidian инструмент `note_move` вызывает `app.fileManager.renameFile` через компаньон и обновляет `[[wikilink]]` во всех ссылающихся заметках; в офлайн-режиме безопасно переносит файл на диске и переиндексирует граф.

> **«Открой в Pi поиск по заметкам прямо в терминале».**
> Команда `/obsidian` запускает полноэкранный TUI: мгновенный FTS5-поиск по `/`, переключение хранилищ по `Tab`, просмотр битых ссылок и сирот, переходы по бэклинкам и вставка пути или цитаты обратно в промпт.

## Архитектура

<p align="center">
  <img src="assets/architecture.svg" alt="Архитектура obsidian-kit: Antigravity, Codex, Pi, Shared Pipe Worker, SQLite FTS5 и Obsidian Companion" width="100%">
</p>

Проект разделяет два сценария, не дублируя бизнес-логику:

- **MCP-маршрут для Antigravity и Codex:** лёгкий `dist/relay.mjs` поднимает или переиспользует общий фоновый `dist/worker.mjs` по именованному каналу Windows (`\\.\pipe\obsidian-kit-*`) или Unix-сокету. Это позволяет делить SQLite-индекс, `fs.watch`, кеш тем и живые рендер-сессии между несколькими чатами без гонок за файл базы. Сервер экспонирует **MCP Resources** (`obsidian://vault/{vault}`, `/active`, `/daily`, `/{+path}` с подписками `resources/subscribe`), а также поддерживает `roots/list` и form-mode `elicitation`.
- **Нативный маршрут для Pi:** `src/pi/index.ts` импортирует ядро `src/core/*` и `src/index/*` напрямую in-process, оборачивает записи в `withFileMutationQueue`, при запуске внутри каталога хранилища автоматически активирует 6 основных инструментов чтения/поиска/правки, добавляет `@research:`/`@library:` автокомплит заметок и предоставляет TUI `/obsidian`.

> [!NOTE]
> Инструменты пользовательского интерфейса `ui_*` отмечены метаданными `visibility: ["app"]` — модели в **Antigravity** и **Codex** их не видят, а в **Pi** они не регистрируются вовсе. Бандл редактора `editor.js.gz` (~200+ KiB с CodeMirror 6) запрашивается просмотрщиком по требованию с проверкой SHA-256.

---

## Быстрый старт и подключение

**Требования:** **Node.js ≥ 22.18** (встроенный `node:sqlite`), Git; **Obsidian Desktop ≥ 1.14.4** — опционально (для живого рендера, `/open` и link-aware `/move`). Хранилища автоматически обнаруживаются из `obsidian.json`.

### 1. Сборка и проверка из исходников

```bash
git clone https://github.com/Shamish/obsidian-kit.git
cd obsidian-kit
npm install
npm run verify
```

`npm run verify` последовательно запускает `tsc --noEmit`, сборку в `dist/` (`esbuild` для relay, worker, service, компаньона Obsidian, просмотрщика и сжатого редактора `editor.js.gz`) и полный прогон тестов (включая E2E для MCP и smoke-загрузку расширения в **Pi**).

### Язык интерфейса

Для русского интерфейса добавьте `"locale": "ru"` в `config.json`. Для английского выберите `"en"`. Значение `"auto"` (по умолчанию) учитывает язык среды выполнения. Для русского языка выбирается русский, для остальных — английский.

Переменная `OBSIDIAN_KIT_LOCALE` имеет приоритет над файлом настроек. Перезапустите MCP-подключение, выполните `/reload` в Pi и перезагрузите Companion в Obsidian после изменения языка. Выбранный язык можно проверить через `vault_status` в поле `locale`. Настройка влияет на Viewer, Pi, компаньон и сообщения инструментов. Она не переводит заметки, имена свойств и ссылки. Язык конспектов настраивается отдельно через `workflows.clippingLanguage`.

### Выбор хранилища и локальные настройки

Откройте хранилища в Obsidian хотя бы один раз. Без конфигурации Kit использует реестр Obsidian и строит алиасы из названий папок. Для `Research Notes` получится `research-notes`, для повторяющихся имён добавляется суффикс `-2`, `-3` и т. д. Слово `obsidian` зарезервировано для текущего хранилища в Pi. Узнать точные алиасы можно через `vault_status`.

Явный аргумент `vault` имеет приоритет. Для MCP один корень хранилища в `roots/list` задаёт контекст клиента. Если корни указывают на разные хранилища или запрос корней завершился ошибкой, укажите `vault` явно даже при наличии `defaultVault`. Viewer и Pi предлагают выбор, когда определить хранилище однозначно нельзя.

Если клиент не поддерживает `roots` или подходящих корней нет, Kit проверяет рабочий каталог конкретного подключения, затем настроенный `defaultVault`, затем единственное зарегистрированное хранилище. При неоднозначности или недоступном настроенном хранилище `vault_status` возвращает список и `selected: null`. Для операций с заметками укажите хранилище явно.

Необязательный файл `config.json` находится в `OBSIDIAN_KIT_DATA_DIR` (обычно `%LOCALAPPDATA%\ObsidianKit` в Windows или `~/ObsidianKit` в macOS и Linux). Все поля необязательны. Пример для двух уже зарегистрированных каталогов:

```json
{
  "vaults": {
    "research": "/home/alex/Notes",
    "library": "/home/alex/Reading"
  },
  "locale": "auto",
  "defaultVault": "research",
  "companionVaults": ["research", "library"],
  "workflows": {
    "styling": "preserve",
    "clippingLanguage": "en",
    "clippingOutput": "copy",
    "autoProfile": false
  }
}
```

- `vaults` сопоставляет алиасы с абсолютными путями. В Windows можно использовать `C:/Notes`. Допустимы строчные буквы Unicode, цифры, дефис и подчёркивание. Настройки не регистрируют новые каталоги. Для стабильных ссылок при совпадении имён задайте алиасы вручную.
- При переходе с 0.2.x явно задайте прежние алиасы и при необходимости `defaultVault` из этого списка. Профили SQLite привязаны к путям и сохраняются. После изменения настроек обновите список через `vault_status` и переоткройте активные панели.
- `obsidianDir` задаёт абсолютный каталог приложения. Переменные `OBSIDIAN_CLI` и `OBSIDIAN_DIR` имеют приоритет при поиске CLI.
- Навыки читают `workflows` из `vault_status`. По умолчанию они сохраняют стиль и язык источника, создают отдельный конспект и не записывают профиль без запроса. Варианты `styling: "rich"`, `clippingLayout: "summary"`, `clippingOutput: "replace"` и `autoProfile: true` включают расширенное оформление, структуру «Ресурсы / Конспект», замену исходника и автоматическое сохранение роли. Это инструкции агенту, а не ограничения файловых операций.

### 2. Установка плагина-компаньона в Obsidian Desktop

Чтобы сохранить пакетное обновление из 0.2.x, добавьте в `config.json` поле `"companionVaults": ["research", "library"]` с алиасами из `vaults`. Без аргументов установщик обновит только эти каталоги. Если один из них недоступен, установка остановится до копирования. Явный аргумент заменяет список для текущего запуска. Флаг `--all` выбирает все зарегистрированные хранилища, включая новые.

Скрипт читает `obsidian.json`, копирует собранные `main.js` и `manifest.json` в `.obsidian/plugins/obsidian-kit-companion/` и включает плагин в `.obsidian/community-plugins.json`:

```bash
# Без аргументов используются companionVaults или одно выбранное хранилище.
node scripts/install-companion.mjs

# Установить или обновить во всех найденных хранилищах
node scripts/install-companion.mjs --all

# Или точечно в одно хранилище (по алиасу, имени папки или пути)
node scripts/install-companion.mjs research
```

> [!IMPORTANT]
> После установки или обновления компаньона выполните **Reload app** (или перезапустите открытые окна Obsidian), чтобы плагин поднял локальный HTTP-сервер и зарегистрировал файл соединения в `%LOCALAPPDATA%\ObsidianKit\connections\`.

### 3. Подключение к AI-клиентам

#### Antigravity

Скрипт синхронизации разворачивает собранный плагин, `plugin.json`, `assets/logo.svg`, встроенные навыки `skills/` и готовый `mcp_config.json` в `%USERPROFILE%\.gemini\config\plugins\obsidian-kit`:

```powershell
pwsh -NoProfile -File scripts/sync-agy.ps1
```

После запуска в **Antigravity**:
- **Инструменты и UI:** `obsidian-kit` появляется в списке MCP-плагинов, `note_preview` регистрирует панель **`Obsidian Viewer`** (`aux_pane`) и глобальный режим **`Obsidian`** (`global`).
- **Навыки:** автоматически доступны `obsidian`, `obsidian-markdown`, `obsidian-bases`, `json-canvas`, `defuddle`, `knap`, `obsidian-styling` и `process-clipping`.
- **Быстрая проверка:** попросите агента вызвать `vault_status` (покажет найденные хранилища, счётчики SQLite-индекса и статус `companion_online`) или `note_preview` для открытия заметки в боковой панели.

#### Codex

Для установки плагина с MCP-сервером и навыками зарегистрируйте каталог репозитория и установите пакет:

```powershell
codex plugin marketplace add .
codex plugin add obsidian-kit@obsidian-kit
```

Плагин запускает готовый `dist/relay.mjs` через Node.js. Сервер, просмотрщик и навыки обновляются вместе с пакетом через marketplace. При выпуске новой версии выполните `npm run verify` в чистой рабочей копии и включите собранные файлы `dist/` в релизный коммит.

**Прямое подключение рабочей сборки для разработки**

Добавьте сервер в глобальный `~/.codex/config.toml` (или проектный `.codex/config.toml`). Для комфортной работы без лишних запросов разрешите чтение, поиск, граф, точечные патчи и предпросмотр:

```toml
[mcp_servers.obsidian-kit]
command = "node"
args = ["--no-warnings", "/absolute/path/to/obsidian-kit/dist/relay.mjs"]
startup_timeout_sec = 30

  [mcp_servers.obsidian-kit.tools.note_read]
    approval_mode = "approve"

  [mcp_servers.obsidian-kit.tools.vault_search]
    approval_mode = "approve"

  [mcp_servers.obsidian-kit.tools.vault_graph]
    approval_mode = "approve"

  [mcp_servers.obsidian-kit.tools.vault_ls]
    approval_mode = "approve"

  [mcp_servers.obsidian-kit.tools.vault_status]
    approval_mode = "approve"

  [mcp_servers.obsidian-kit.tools.note_patch]
    approval_mode = "approve"

  [mcp_servers.obsidian-kit.tools.note_preview]
    approval_mode = "approve"
```

- **Навыки для Codex:** положите или прилинкуйте `skills/*` в `~/.agents/skills/` (через junction или `agent-skills`).
- **Просмотрщик:** `note_preview` экспонирует `openai/ui` с файловым триггером `.md` (`inline` / `fullscreen`), а кнопка отправки выделения передаёт фрагмент в чат через `sendMessage`.
- **Проектный `.mcp.json` (если нужен рядом с хранилищем):**
  ```json
  {
    "mcpServers": {
      "obsidian-kit": {
        "type": "stdio",
        "command": "node",
        "args": ["--no-warnings", "/absolute/path/to/obsidian-kit/dist/relay.mjs"]
      }
    }
  }
  ```

#### Pi Coding Agent

Подключается как нативный пакет **Pi** без MCP-адаптера и без копирования файлов (Pi читает `pi.extensions` и `pi.skills` прямо из `package.json`):

```bash
# Локально с диска (изменения видны после /reload)
pi install /absolute/path/to/obsidian-kit

# Или напрямую из Git-репозитория
pi install https://github.com/Shamish/obsidian-kit.git
```

Проверьте подключение командой `pi list`. Как расширение ведёт себя в сессии:
- **Deferred-загрузка:** все 13 инструментов зарегистрированы в `namespace: "obsidian"` (алиасы `"obsidian-kit"`, `"vault"`, `"notes"`) и не перегружают системный контекст в обычных кодовых проектах.
- **Автоактивация в хранилище:** если `cwd` сессии находится внутри любого хранилища из `obsidian.json`, инструменты `note_read`, `note_show_section`, `note_write`, `note_patch`, `note_props`, `vault_search` и `vault_graph` активируются автоматически на `session_start`.
- **@-упоминания заметок:** автокомплит `@research:`, `@library:` и `@obsidian:` с подстановкой содержимого заметок прямо в `<obsidian_context>` промпта.
- **Очередь и безопасность:** все мутации идут через `withFileMutationQueue`, а в интерактивном TUI запрашивается подтверждение `ctx.ui.confirm` при удалении (`note_delete`, с точным числом входящих `backlinks`) и при перезаписи в `note_move`.

> [!TIP]
> Если вы установили `obsidian-kit` как нативный пакет Pi, **не добавляйте** его одновременно в `~/.pi/agent/mcp.json`, чтобы не дублировать инструменты в контексте.

---

## Интерактивный TUI-браузер Pi

В интерактивном режиме Pi доступна команда `/obsidian` — она запускается с необязательными аргументами алиаса хранилища, поискового запроса или пути:

```text
/obsidian [vault] [запрос или путь.md]
```

```text
Obsidian research (Research) · 661 заметок, 4905 ссылок ● Obsidian Live
[1:Заметки]  2:Битые ссылки   3:Сироты
Нажмите / для мгновенного FTS5-поиска
──────────────────────────────────────────────────────────────────────────
▸ Исследования/Источники.md
  Проекты/Obsidian Kit — архитектура.md — ...инкрементальный индекс SQLite...
  System/Templates/Заметка.md

Готово
↑↓/jk выбор · Enter открыть · / поиск · Tab хранилище · 1/2/3 вкладки · i путь · o в Obsidian · r обновить · Esc выход
```

| Режим | Клавиши | Действие |
|---|---|---|
| **Список** | <kbd>↑</kbd> <kbd>↓</kbd> / <kbd>j</kbd> <kbd>k</kbd> · <kbd>PgUp</kbd> <kbd>PgDn</kbd> | Навигация по списку заметок, битых ссылок или сирот |
| **Список** | <kbd>/</kbd> · <kbd>Enter</kbd> · <kbd>Esc</kbd> | Мгновенный полнотекстовый FTS5-поиск и сброс фильтра |
| **Список** | <kbd>Tab</kbd> · <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> / <kbd>[</kbd> <kbd>]</kbd> | Переключение хранилища (`research` / `library`) и вкладок (`Заметки`, `Битые ссылки`, `Сироты`) |
| **Список / Заметка** | <kbd>Enter</kbd> · <kbd>o</kbd> · <kbd>r</kbd> | Открыть в просмотрщике TUI · Открыть в Obsidian Desktop · Пересинхронизировать индекс |
| **Заметка** | <kbd>PgUp</kbd> <kbd>PgDn</kbd> · колесо мыши | Листать по страницам или прокручивать строки колесом в полноэкранном режиме Pi |
| **Заметка** | <kbd>h</kbd> + <kbd>Enter</kbd> | Выбрать заголовок и открыть его раздел с подразделами |
| **Список / Заметка** | <kbd>i</kbd> · <kbd>c</kbd> | Вставить `[vault=...] path` или текущий видимый фрагмент Markdown (до 20 строк) прямо в редактор чата Pi |
| **Заметка** | <kbd>b</kbd> + <kbd>Enter</kbd> · <kbd>Backspace</kbd> / <kbd>Esc</kbd> | Переключить панель `← backlinks` / `→ outgoing` и перейти по ссылке · Вернуться назад |

Команда `/obsidian Путь к заметке.md#Заголовок` сразу открывает нужный раздел. Для вложенных заголовков можно указать `Родитель::Заголовок`.

Агент может вызвать `note_show_section` с аргументами `vault`, `path` и `target`, чтобы вывести раздел с подразделами прямо в чат Pi. Запись сохраняется в истории сессии. В контекст модели попадает только подтверждение с источником.

---

## Каталог инструментов

### Агентские инструменты (13 в MCP · 13 в Pi)

| Инструмент | Назначение | Параметры и режимы | MCP | Pi |
|---|---|---|:---:|:---:|
| `note_read` | Чтение заметки или её структуры | `format`: `markdown`, `outline`, `frontmatter`, `section` (`heading`/`block`/`frontmatter`) | Да | Да |
| `note_write` | Создание, перезапись или дописывание | `mode`: `create` (c `force`), `overwrite`, `append`; сохраняет CRLF/LF | Да | Да |
| `note_patch` | Точечное изменение фрагмента | `operation`: `replace`/`append`/`prepend`; для `heading` также `insert_section` (title, position), `move_section` (destination, position), `swap_sections` (other). Позиции: before, after, first_child, last_child; `target_type`: `heading`/`block`/`frontmatter`/`text` | Да | Да |
| `note_props` | Чтение и пакетная правка frontmatter | `action`: `get`, `set`, `remove` поверх YAML AST без поломки структуры | Да | Да |
| `note_move` | Перемещение и переименование заметки | При живом Obsidian вызывает `fileManager.renameFile`, иначе переносит на диске; при перезаписи запрашивает подтверждение (`elicitation` / `ctx.ui.confirm`) | Да | Да |
| `note_delete` | Удаление заметки и очистка индекса | В MCP поддерживает form-mode `elicitation` и `confirm: true`; в Pi показывает `ctx.ui.confirm` с числом бэклинков | Да | Да |
| `vault_search` | Многокритериальный поиск | `text` (FTS5 BM25), `tag`, `type`, `path_prefix`, `modified_after`, `orphans`, `query` (JsonLogic) | Да | Да |
| `vault_graph` | Запросы по графу `[[wikilink]]` | `action`: `backlinks`, `outgoing`, `unresolved`, `orphans`, `deadends`, `tags` | Да | Да |
| `vault_ls` | Просмотр каталогов хранилища | Без служебного шума (`.obsidian`, `.git`, `.trash`, `.agents`, `node_modules`) | Да | Да |
| `vault_set_profile` | Профиль для выбора хранилища | `vault`, описание роли (`description`) и/или задача (`task`) | Да | Да |
| `vault_status` | Диагностика хранилищ и компаньона | Список vault'ов, число заметок/ссылок/тегов, `companion_online`, опция `sync: true` | Да | Да |
| `daily` | Работа с ежедневной заметкой | `action`: `read`, `append`, `path`; учитывает конфиг core `daily-notes` и `periodic-notes` | Да | Да |
| `note_preview` | Интерактивный просмотр и правка | Dual-host MCP App (`aux_pane`/`global` в Antigravity, `openai/ui` `.md` в Codex) | Да | — |
| `note_show_section` | Показать раздел прямо в чате | `path`, `target` (заголовок или `Родитель::Заголовок`), необязательный `vault` | — | Да, TUI |

### MCP-ресурсы (`obsidian://`)

| Шаблон URI | Что отдаёт |
|---|---|
| `obsidian://vault/{vault}` | Сводка хранилища (алиас, путь, число заметок/ссылок/тегов, `companion_online`) |
| `obsidian://vault/{vault}/active` | Активная заметка в Obsidian Desktop |
| `obsidian://vault/{vault}/daily` | Текущая ежедневная заметка (по настройкам `daily-notes` / `periodic-notes`) |
| `obsidian://vault/{vault}/{+path}` | Содержимое конкретной заметки; поддерживает FTS5-автодополнение `complete` и подписки `resources/subscribe` |

<details>
<summary><b>Служебные UI-инструменты MCP App (<code>ui_*</code>, скрыты от LLM) и HTTP API компаньона</b></summary>

#### 6 инструментов интерфейса (`visibility: ["app"]`)

| Инструмент | Что делает для Viewer/Editor |
|---|---|
| `ui_vaults` | Возвращает список хранилищ, активную заметку в Obsidian и недавние файлы |
| `ui_search` | Быстрый поиск и список недавних заметок для встроенного переключателя в шапке |
| `ui_render` | Запрашивает нативный gzip-снимок DOM + CSS-ревизию у компаньона или отдаёт исходник для офлайн-рендера |
| `ui_read_source` | Загружает сырой Markdown с `revision` (SHA-256) и `mtimeMs` для вкладки редактирования |
| `ui_save_source` | Сохраняет изменения с проверкой `expectedRevision` (`CONFLICT` при внешней правке) и переиндексирует файл |
| `ui_open_in_obsidian` | Открывает текущую заметку или кликнутую внутреннюю ссылку внутри Obsidian Desktop (`/open` / `obsidian://`) |

#### 5 локальных эндпоинтов `obsidian-kit-companion` (`127.0.0.1` + Bearer-токен)

- `GET /health` — готовность плагина, PID Obsidian и путь к хранилищу
- `GET /active` — относительный путь активной открытой заметки
- `POST /render` — нативный рендер заметки с учётом темы, `styleRevision` и ширины контейнера
- `POST /open` — фокус на заметку и фрагмент `#заголовок` / `#^блок` в окне Obsidian
- `POST /move` — безопасное переименование через `app.fileManager.renameFile` с пересчётом вики-ссылок

</details>

<details>
<summary><b>Встроенные навыки, переменные окружения и локальные каталоги</b></summary>

#### Встроенные навыки (`skills/`)

| Навык | Назначение |
|---|---|
| `obsidian` | Выбор маршрута (`obsidian-kit` MCP / Pi / `obsidian` CLI / прямые правки), алиасы `research`/`library`, правила операций |
| `obsidian-markdown` | Синтаксис Obsidian Flavored Markdown: `[[wikilink]]`, встраивания `![[...]]`, callout-блоки, свойства, теги |
| `obsidian-bases` | Создание и валидация `.base`-файлов с представлениями, фильтрами, формулами и сводками |
| `json-canvas` | Создание и правка досок `.canvas` по спецификации JSON Canvas 1.0 (`nodes`, `edges`, `groups`, экранирование JSON) |
| `defuddle` | Извлечение чистого Markdown и метаданных с веб-страниц через `defuddle` CLI |
| `knap` | Рендер заметок из шаблонов и JSON/CSV-данных (включая пайплайн `defuddle --json \| knap render`) |
| `obsidian-styling` | Визуальное оформление заметок Obsidian (callout-блоки, бейджи, карточки и стили без изменения смысла) |
| `process-clipping` | Конспект клиппинга с выбором языка и сохранением исходника по умолчанию |

#### Переменные окружения и файлы состояния

| Переменная / путь | По умолчанию | Назначение |
|---|---|---|
| `OBSIDIAN_KIT_DATA_DIR` | `%LOCALAPPDATA%\ObsidianKit` (или `~/ObsidianKit`) | Корневой каталог для `index/*.db`, `connections/*.json` и `run/` |
| `OBSIDIAN_REGISTRY` | `%APPDATA%\obsidian\obsidian.json` | Переопределение пути к реестру хранилищ Obsidian |
| `OBSIDIAN_KIT_LOCALE` | `auto` | Язык интерфейса для процесса. Допустимы `en`, `ru`, `auto`. |
| `OBSIDIAN_KIT_IDLE_MS` | `60000` (минимум `100`) | Таймаут простоя фонового `worker.mjs` до автозавершения |

По запросу `vault_status` MCP сообщает алиас, имя, абсолютный путь и доступные поля профиля каждого vault. Через `vault_set_profile` агент может задать описание роли и задачу хранилища. Профили хранятся в `vault-profiles.sqlite` в каталоге данных obsidian-kit и привязаны к пути хранилища. До первого изменения описания используется поле `description` из реестра Obsidian, если оно задано. Актуальные профили доступны через `vault_status`.

</details>

---

## Релизы на GitHub

Публичные сборки предназначены для [GitHub Releases](https://github.com/Shamish/obsidian-kit/releases). Для подготовки черновика вручную запустите **GitHub release** на уже опубликованном теге вида `vX.Y.Z`. Версия тега должна совпадать с версией пакета. Процесс проверяет проект и прикладывает нейтральный архив Codex, архив Companion и контрольные суммы SHA-256. Публикация черновика выполняется отдельно.

## Сборка, проверка и структура проекта

`npm run pack:codex` создаёт локальный архив без публикации. На чистой установке имя пакета — `obsidian-kit`. Для частной сборки задайте `GITEA_PACKAGE_OWNER` и `GITEA_PACKAGE_REGISTRY` или поля `owner` и `registry` в игнорируемом файле `.local/pack-config.json`. Они попадут в метаданные частного пакета. Команда `npm run pack:codex -- --neutral` игнорирует оба источника. Настройки хранилищ в архив не входят.

**Обновление частного npm-пакета.** Нейтральный архив GitHub имеет отдельное имя. Для обновления существующей установки добавьте в `.local/pack-config.json` поле `marketplace` с путём к локальному `marketplace.json`. Команда `npm run pack:codex` сохранит имя и реестр из npm-записи плагина и подготовит копию каталога с новой версией в `.local/upgrade/<версия>/marketplace.json`. Конфликт с явно заданными владельцем или реестром прервёт сборку. После публикации совместимого пакета в соответствующий реестр перенесите изменение версии в актуальный каталог. Сборка оставляет действующий каталог без изменений. Команда с `--neutral` не читает частный каталог.

| Команда | Что выполняет |
|---|---|
| `npm run typecheck` | Проверка типов TypeScript (`tsc --noEmit`) без генерации файлов |
| `npm run build` | Сборка `dist/relay.mjs`, `worker.mjs`, `service.mjs`, `viewer.html`, `editor.js.gz`, `runtime.json` и `dist/obsidian/` |
| `npm test` | Запуск 7 наборов тестов (`tsx --test tests/*.test.ts`): индекс/FTS5/граф, Markdown/YAML AST, мутации, MCP E2E, Pi, viewer |
| `npm run verify` | Полный конвейер: `typecheck` + `build` + `test` |
| `node scripts/install-companion.mjs [vault или --all]` | Копирование и включение `obsidian-kit-companion` в выбранном или во всех хранилищах |
| `pwsh -NoProfile -File scripts/sync-agy.ps1` | Установка/обновление плагина в `%USERPROFILE%\.gemini\config\plugins\obsidian-kit` |
| `npm run bump -- <major\|minor\|patch\|x.y.z> [--dry-run]` | Синхронное обновление версии в манифестах и `protocol.ts` (`--check` проверяет консистентность) |

```text
obsidian-kit/
├─ .agents/plugins/         # Локальный marketplace.json для обнаружения плагина
├─ .antigravity-plugin/     # Чистый манифест plugin.json для Antigravity
├─ assets/                  # Баннер, логотип, бейджи и схема архитектуры
├─ scripts/
│  ├─ build.mjs             # Единая сборка MCP, Viewer/CM6 и компаньона
│  ├─ bump.mjs              # Синхронизация версий по всем манифестам и protocol.ts
│  ├─ install-companion.mjs # Автоустановка obsidian-kit-companion в хранилища
│  └─ sync-agy.ps1          # Деплой плагина в Antigravity
├─ skills/                  # Навыки: obsidian, obsidian-markdown, obsidian-bases, json-canvas, defuddle, knap, obsidian-styling, process-clipping
├─ src/
│  ├─ core/                 # Vault discovery, path guards, Markdown/YAML AST, ops, cache
│  ├─ index/                # SQLite WAL, FTS5 BM25, JsonLogic, граф wikilink, fs.watch
│  ├─ obsidian/             # Тонкий плагин-компаньон (native render, /open, /move)
│  ├─ pi/                   # Нативное расширение Pi 1.6+, @-упоминания и TUI-браузер /obsidian
│  ├─ i18n/                 # Переводы и выбор языка
│  ├─ server/               # MCP relay, shared pipe worker, service, bridge, theme cache
│  └─ viewer/               # Dual-host MCP App Viewer, офлайн-рендер и ленивый CM6
└─ tests/                   # Модульные, E2E MCP и Pi integration-тесты
```

## Лицензия и атрибуция

Распространяется под лицензией [MIT](LICENSE). Механизм нативного DOM/CSS-рендера в плагине-компаньоне и концепция shared pipe worker адаптированы на основе проекта [oblume](https://github.com/jellyns/oblume), а встроенные навыки `obsidian-markdown`, `obsidian-bases`, `json-canvas`, `defuddle` и `knap` адаптированы из официального репозитория [obsidianmd/obsidian-skills](https://github.com/obsidianmd/obsidian-skills) (MIT) — подробности приведены в [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
