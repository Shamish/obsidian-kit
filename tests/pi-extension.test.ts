import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { stripVTControlCharacters } from "node:util";

function locatePiPackageDir(): string | null {
  const installDir = path.join(os.homedir(), ".pi", "agent", "install");
  const curPath = path.join(installDir, "current-version");
  if (!existsSync(curPath)) return null;
  const ver = readFileSync(curPath, "utf8").trim();
  const pkgDir = path.join(
    installDir,
    "releases",
    ver,
    "node_modules",
    "@earendil-works",
    "pi-coding-agent",
  );
  return existsSync(path.join(pkgDir, "dist", "core", "extensions", "loader.js"))
    ? pkgDir
    : null;
}

function hasPatternKeyword(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(hasPatternKeyword);
  const obj = node as Record<string, unknown>;
  if ("pattern" in obj) return true;
  return Object.values(obj).some(hasPatternKeyword);
}

describe("native Pi 1.6.1 extension & /obsidian TUI browser", () => {
  const piPkgDir = locatePiPackageDir();
  let tmpRoot = "";
  let vaultDir = "";
  let dataDir = "";
  let regPath = "";
  const prevEnv = {
    OBSIDIAN_KIT_DATA_DIR: process.env.OBSIDIAN_KIT_DATA_DIR,
    OBSIDIAN_REGISTRY: process.env.OBSIDIAN_REGISTRY,
  };

  let ext: {
    tools: Map<string, { definition: any }>;
    commands: Map<string, { handler: (args: string, ctx: any) => Promise<void> }>;
    handlers: Map<string, Array<(...args: any[]) => Promise<unknown>>>;
    entryRenderers: Map<string, (entry: { data: unknown }, options: unknown, theme: unknown) => { render(width: number): readonly string[] }>;
  };
  let TuiAltScreen: any;
  let runtime: {
    getActiveTools: () => string[];
    setActiveTools: (names: string[]) => void;
    appendEntry: (customType: string, data: unknown) => void;
  };

  const fakeTheme = {
    fg: (_role: string, text: string) => text,
    bold: (text: string) => text,
  };

  before(async () => {
    if (!piPkgDir) {
      return;
    }

    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "obsidian-kit-pi-"));
    vaultDir = path.join(tmpRoot, "Research");
    dataDir = path.join(tmpRoot, "data");
    regPath = path.join(tmpRoot, "obsidian.json");
    mkdirSync(vaultDir, { recursive: true });
    writeFileSync(
      regPath,
      JSON.stringify({ vaults: { v1: { path: vaultDir, ts: Date.now() } } }),
      "utf8",
    );
    writeFileSync(
      path.join(vaultDir, "Индекс.md"),
      "---\ntype: moc\ntags: [topic/research]\n---\n\n# Главная\n\nСвязь с [[Целевая]] и [[Несуществующая]].\n",
      "utf8",
    );
    writeFileSync(
      path.join(vaultDir, "Целевая.md"),
      [
        "---", "type: note", "---", "", "# Целевая заметка", "",
        "Кириллический контент для FTS5 поиска. **Жирный** и *курсив*.", "",
        "См. [[Индекс|Оглавление]].", "",
        "> [!note] Подсказка", "> Текст выноски.", "",
        "| Поле | Значение |", "| --- | --- |", "| Ссылка | [[Индекс\\|Список]] |", "",
        "### Настройка (`service`) ", "",
        "```text", "> ```", "[[Исходный код]]", "```", "",
        "wrap ".repeat(420) + "END_OF_PARAGRAPH", "",
        "###### Конец заметки", "",
        "## Следующий раздел", "", "Вне выбранного раздела.", "",
      ].join("\n"),
      "utf8",
    );

    process.env.OBSIDIAN_KIT_DATA_DIR = dataDir;
    process.env.OBSIDIAN_REGISTRY = regPath;

    const loaderUrl = pathToFileURL(
      path.join(piPkgDir, "dist", "core", "extensions", "loader.js"),
    ).href;
    const busUrl = pathToFileURL(
      path.join(piPkgDir, "dist", "core", "event-bus.js"),
    ).href;

    const { loadExtensions } = (await import(loaderUrl)) as {
      loadExtensions: (paths: string[], cwd: string, bus: unknown) => Promise<any>;
    };
    const { createEventBus } = (await import(busUrl)) as {
      createEventBus: () => unknown;
    };
    const { initTheme } = await import(pathToFileURL(path.join(piPkgDir, "dist", "index.js")).href);
    ({ TuiAltScreen } = await import(pathToFileURL(
      path.resolve(piPkgDir, "..", "pi-tui", "dist", "index.js"),
    ).href));
    initTheme("dark", false);

    const extEntry = path.resolve(import.meta.dirname, "..", "src", "pi", "index.ts");
    const loaded = await loadExtensions([extEntry], vaultDir, createEventBus());
    assert.deepEqual(loaded.errors, [], `Pi loadExtensions errors: ${JSON.stringify(loaded.errors)}`);
    assert.equal(loaded.extensions.length, 1);

    ext = loaded.extensions[0];
    runtime = loaded.runtime;
  });

  after(async () => {
    if (ext) {
      const shutdown = ext.handlers.get("session_shutdown") || [];
      for (const fn of shutdown) {
        await fn({ type: "session_shutdown", reason: "quit" }, { cwd: vaultDir });
      }
    }
    process.env.OBSIDIAN_KIT_DATA_DIR = prevEnv.OBSIDIAN_KIT_DATA_DIR;
    process.env.OBSIDIAN_REGISTRY = prevEnv.OBSIDIAN_REGISTRY;
    if (tmpRoot && existsSync(tmpRoot)) {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("registers 13 deferred llama-safe tools without ui_* or note_preview, and activates core tools in vault cwd", async (t) => {
    if (!piPkgDir) {
      t.skip("Pi installation not found");
      return;
    }

    const expectedTools = [
      "note_read",
      "note_show_section",
      "note_write",
      "note_patch",
      "note_props",
      "note_move",
      "note_delete",
      "vault_search",
      "vault_graph",
      "vault_ls",
      "vault_status",
      "vault_set_profile",
      "daily",
    ];
    assert.deepEqual([...ext.tools.keys()].sort(), expectedTools.slice().sort());
    assert.equal(ext.tools.has("note_preview"), false);
    assert.equal([...ext.tools.keys()].some((n) => n.startsWith("ui_")), false);
    assert.equal(ext.commands.has("obsidian"), true);

    for (const [name, reg] of ext.tools.entries()) {
      assert.equal(reg.definition.exposure, "deferred", `${name} must be deferred`);
      assert.equal(reg.definition.namespace?.name, "obsidian", `${name} namespace mismatch`);
      assert.equal(
        hasPatternKeyword(reg.definition.parameters),
        false,
        `${name} schema must not contain regex 'pattern' for llama.cpp compatibility`,
      );
    }

    let activeTools = ["read", "edit", "write"];
    runtime.getActiveTools = () => activeTools;
    runtime.setActiveTools = (next: string[]) => {
      activeTools = next;
    };

    const startHandlers = ext.handlers.get("session_start") || [];
    assert.ok(startHandlers.length >= 1);
    await startHandlers[0]({ type: "session_start", reason: "startup" }, { cwd: vaultDir });
    assert.equal(activeTools.includes("note_read"), true);
    assert.equal(activeTools.includes("note_show_section"), true);
    assert.equal(activeTools.includes("vault_search"), true);
    assert.equal(activeTools.includes("note_delete"), false);
  });

  it("executes all core tools and enforces ctx.ui.confirm on note_delete", async (t) => {
    if (!piPkgDir) {
      t.skip("Pi installation not found");
      return;
    }

    let confirmCalls = 0;
    let confirmResult = false;
    const baseCtx = {
      cwd: vaultDir,
      hasUI: true,
      mode: "tui",
      ui: {
        theme: fakeTheme,
        confirm: async (_title: string, msg: string) => {
          confirmCalls++;
          assert.match(msg, /Входящих ссылок|Backlinks/);
          return confirmResult;
        },
        notify: () => {},
        pasteToEditor: () => {},
        custom: async () => undefined,
      },
    };

    const run = async (name: string, args: Record<string, unknown>, ctx = baseCtx) => {
      const reg = ext.tools.get(name)!;
      const res = await reg.definition.execute("call-1", args, undefined, undefined, ctx);
      const data = JSON.parse(res.content[0].text || "{}") as Record<string, unknown>;
      return { res, data };
    };

    await run("note_write", {
      vault: "research",
      path: "НоваяЗаметка",
      content: "---\ntype: note\n---\n\n# Тест\n\nНачальный текст.\n",
      mode: "create",
    });

    const readAt = await run("note_read", {
      path: "@НоваяЗаметка.md",
      format: "markdown",
    });
    assert.match(String(readAt.data.content), /Начальный текст/);

    await run("note_props", {
      path: "НоваяЗаметка.md",
      action: "set",
      props: { Статус: "active", tags: ["pi"] },
    });

    await run("note_patch", {
      path: "НоваяЗаметка.md",
      operation: "append",
      target_type: "heading",
      target: "Тест",
      content: "\nДописано через Pi.\n",
    });

    const search = await run("vault_search", { text: "FTS5", compact: false });
    assert.equal(search.data.total_found, 1);
    const compactSearch = await run("vault_search", { text: "FTS5", compact: true });
    assert.deepEqual((await run("vault_search", { text: "FTS5" })).data, compactSearch.data);
    const hits = search.data.results as Array<{ path: string; context: string }>;
    assert.deepEqual(compactSearch.data, {
      ...search.data,
      results: hits.map(({ path, context }) => ({ path, context })),
    });
    const outline = await run("note_read", {
      path: "НоваяЗаметка.md", format: "outline", compact: true,
    });
    const args = { path: "НоваяЗаметка.md", format: "outline" };
    assert.deepEqual((await run("note_read", args)).data, outline.data);
    assert.ok(Array.isArray((await run("note_read", { ...args, compact: false })).data.headingEntries));
    assert.deepEqual(outline.data.headings, ["Тест"]);
    const inserted = await run("note_patch", {
      path: "НоваяЗаметка.md", operation: "insert_section", target_type: "heading",
      target: "Тест", position: "last_child", title: "Дочерний",
    });
    assert.equal(inserted.data.changed, true);
    assert.equal("headingEntries" in outline.data, false);

    const graph = await run("vault_graph", {
      action: "backlinks",
      path: "Целевая.md",
    });
    assert.equal(graph.data.total, 1);

    const ls = await run("vault_ls", { folder: "" });
    assert.equal(Array.isArray(ls.data.files), true);

    const status = await run("vault_status", { sync: true });
    assert.equal((status.data.index as { notes: number }).notes, 3);

    const daily = await run("daily", {
      action: "append",
      date: "2026-11-26",
      content: "- Запись из Pi",
    });
    assert.equal(daily.data.appended, true);

    await run("note_move", {
      path: "НоваяЗаметка.md",
      destination: "Папка/Перенесена.md",
    });
    assert.equal(existsSync(path.join(vaultDir, "Папка", "Перенесена.md")), true);

    // Deny delete in confirm dialog -> file remains
    confirmResult = false;
    const denied = await ext.tools
      .get("note_delete")!
      .definition.execute("del-1", { path: "Папка/Перенесена.md" }, undefined, undefined, baseCtx);
    assert.equal(denied.isError, true);
    assert.equal(confirmCalls, 1);
    assert.equal(existsSync(path.join(vaultDir, "Папка", "Перенесена.md")), true);

    // Accept delete -> file removed
    confirmResult = true;
    const accepted = await ext.tools
      .get("note_delete")!
      .definition.execute("del-2", { path: "Папка/Перенесена.md" }, undefined, undefined, baseCtx);
    assert.equal(Boolean(accepted.isError), false);
    assert.equal(existsSync(path.join(vaultDir, "Папка", "Перенесена.md")), false);
  });

  it("shows a formatted section as a display-only Pi chat entry", async (t) => {
    if (!piPkgDir) {
      t.skip("Pi installation not found");
      return;
    }

    const entries: Array<{ customType: string; data: unknown }> = [];
    runtime.appendEntry = (customType, data) => entries.push({ customType, data });
    const tool = ext.tools.get("note_show_section")!.definition;
    const ctx = { cwd: vaultDir, hasUI: true, mode: "tui" };
    const path = "Целевая.md";
    const target = "Целевая заметка::Настройка (`service`)";
    const result = await tool.execute("show", { path, target }, undefined, undefined, ctx);
    assert.equal(result.structuredContent.displayed, true);
    assert.equal(result.structuredContent.target, target);
    assert.doesNotMatch(result.content[0].text, /Исходный код|END_OF_PARAGRAPH/);
    assert.equal(entries.length, 1);

    const renderer = ext.entryRenderers.get(entries[0].customType)!;
    const preview = stripVTControlCharacters(renderer(entries[0], {}, fakeTheme).render(100).join("\n"));
    assert.match(preview, /research:Целевая\.md#/);
    assert.match(preview, /^──── text/m);
    assert.match(preview, /\[\[Исходный код\]\]/);
    assert.match(preview, /^Конец заметки/m);
    assert.doesNotMatch(preview, /Следующий раздел|Кириллический контент|^```/m);

    const missing = await tool.execute("missing", { path, target: "Нет раздела" }, undefined, undefined, ctx);
    assert.equal(missing.isError, true);
    const headless = await tool.execute("headless", { path, target }, undefined, undefined, { ...ctx, hasUI: false });
    assert.equal(headless.isError, true);
    assert.equal(entries.length, 1);
  });

  it("opens /obsidian, scrolls in Pi fullscreen, inspects sections and links, and pastes to editor", async (t) => {
    if (!piPkgDir) {
      t.skip("Pi installation not found");
      return;
    }

    const cmd = ext.commands.get("obsidian")!;
    let pasted = "";

    const ctx = {
      cwd: vaultDir,
      hasUI: true,
      mode: "tui",
      ui: {
        theme: fakeTheme,
        confirm: async () => false,
        notify: () => {},
        pasteToEditor: (text: string) => {
          pasted = text;
        },
        custom: async (factory: any) => {
          return await new Promise<string | undefined>((resolveCustom, rejectCustom) => {
            const comp = factory(
              { terminal: { rows: 30, columns: 100 }, requestRender: () => {} },
              fakeTheme,
              {},
              (val?: string) => resolveCustom(val),
            );

            void (async () => {
              const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
              await wait(80);
              const initialLines = comp.render(100).join("\n");
              assert.match(initialLines, /Obsidian/);

              // Tab switching: 2 (unresolved) -> 3 (orphans) -> 1 (notes)
              comp.handleInput("2");
              await wait(60);
              assert.match(comp.render(100).join("\n"), /Несуществующая/);

              comp.handleInput("3");
              await wait(60);
              comp.handleInput("1");
              await wait(60);

              // Interactive search "/" + query + Enter
              comp.handleInput("/");
              comp.handleInput("FTS5");
              comp.handleInput("\r");
              await wait(80);
              const hitLines = comp.render(100).join("\n");
              assert.match(hitLines, /Целевая\.md/);

              // Open the formatted note and check the final wrapped rows.
              comp.handleInput("\r");
              await wait(80);
              const preview = stripVTControlCharacters(comp.render(100).join("\n"));
              assert.match(preview, /Целевая заметка/);
              assert.match(preview, /Жирный и курсив/);
              assert.match(preview, /См\. Оглавление\./);
              assert.match(preview, /Подсказка/);
              assert.match(preview, /│ Ссылка\s+│ Список/);
              assert.match(preview, /^Настройка \(service\)/m);
              assert.match(preview, /^──── text/m);
              assert.match(preview, /^ +> ```/m);
              assert.match(preview, /\[\[Исходный код\]\]/);
              assert.doesNotMatch(preview, /^```|# Целевая|\[!note\]|\*\*Жирный\*\*/m);

              let send: (data: string) => void = () => assert.fail("Terminal is not started");
              const tui = new TuiAltScreen({
                rows: 30,
                columns: 48,
                start: (onInput: typeof send) => { send = onInput; },
                stop: () => {},
                write: () => {},
                hideCursor: () => {},
                showCursor: () => {},
              });
              const rendered = () => stripVTControlCharacters(comp.render(48).join("\n"));
              tui.setLayoutRoot(comp);
              tui.setFocus(comp);
              tui.start();
              try {
                tui.renderNow();
                const top = rendered();
                assert.match(top, /PgUp\/PgDn/);

                send("\x1b[6~"); // Page Down
                const secondPage = rendered();
                assert.doesNotMatch(secondPage, /Целевая заметка|Следующий раздел/);
                send("\x1b[5~"); // Page Up
                assert.equal(rendered(), top);

                send("\x1b[<65;5;5M"); // SGR wheel down
                const wheelDown = rendered();
                assert.notEqual(wheelDown, top);
                send("\x1b[<64;5;5M"); // SGR wheel up
                assert.equal(rendered(), top);
                for (let row = 0; row < 21; row++) send("\x1b[B");
                assert.equal(rendered(), secondPage);

                send("\x1b[F");
                assert.match(rendered(), /Следующий раздел/);
                send("h");
                assert.match(rendered(), /Разделы|Outline/);
                send("\x1b[B");
                send("\r");
                await wait(80);
                assert.match(rendered(), /^Настройка \(service\)/m);
                assert.doesNotMatch(rendered(), /Целевая заметка/);
                send("\x1b[F");
                const sectionEnd = rendered();
                assert.match(sectionEnd, /END_OF_PARAGRAPH/);
                assert.match(sectionEnd, /^Конец заметки/m);
                assert.doesNotMatch(sectionEnd, /Следующий раздел/);
              } finally {
                tui.stop();
              }

              // Switch to backlinks, then paste the path.
              comp.handleInput("b");
              await wait(20);
              assert.match(comp.render(100).join("\n"), /Индекс\.md/);

              comp.handleInput("i");
            })().catch(rejectCustom);
          });
        },
      },
    };

    await cmd.handler("", ctx);
    assert.match(pasted, /\[vault=research\] Целевая\.md/);

    ctx.ui.custom = async (factory: any) => await new Promise<string | undefined>((resolve, reject) => {
      const comp = factory(
        { terminal: { rows: 30, columns: 100 }, requestRender: () => {} },
        fakeTheme, {}, resolve,
      );
      setTimeout(() => {
        try {
          const section = stripVTControlCharacters(comp.render(100).join("\n"));
          assert.match(section, /^Следующий раздел/m);
          assert.match(section, /Вне выбранного раздела\./);
          assert.doesNotMatch(section, /END_OF_PARAGRAPH|Целевая заметка/);
          comp.handleInput("c");
        } catch (error) {
          reject(error);
        }
      }, 80);
    });
    await cmd.handler("research Целевая.md#Следующий раздел", ctx);
    assert.match(pasted, /L\d+\]\n```markdown\n## Следующий раздел\n\nВне выбранного раздела\./);
  });

  it("asks before opening a vault in an ambiguous Pi workspace and respects cancellation", async t => {
    if (!piPkgDir) return t.skip("Pi installation not found");
    const original = readFileSync(regPath);
    const other = path.join(tmpRoot, "Archive");
    mkdirSync(other, { recursive: true });
    const cmd = ext.commands.get("obsidian")!;
    let selected: string | undefined;
    let prompts = 0;
    let opened = 0;
    const ctx = { cwd: tmpRoot, hasUI: true, mode: "tui", ui: {
      select: async (_label: string, options: string[]) => {
        prompts++;
        assert.deepEqual(options.sort(), ["archive", "research"]);
        return selected;
      },
      custom: async (factory: any) => {
        opened++;
        const view = factory({ terminal: { rows: 24 }, requestRender() {} }, fakeTheme, {}, () => {});
        assert.match(view.render(100).join(" "), /archive/);
        view.dispose?.();
      },
    } };
    try {
      writeFileSync(regPath, JSON.stringify({ vaults: { a: { path: vaultDir }, b: { path: other } } }));
      await cmd.handler("", ctx);
      assert.equal(opened, 0);
      selected = "archive";
      await cmd.handler("", ctx);
      await cmd.handler("archive", ctx);
      assert.equal(prompts, 2);
      assert.equal(opened, 2);
    } finally {
      writeFileSync(regPath, original);
      await cmd.handler("research", { ...ctx, ui: { custom: async () => undefined } });
    }
  });

  it("provides @vault autocomplete, expands @vault mentions on input, completes /obsidian args, and confirms overwrite on note_move", async (t) => {
    if (!piPkgDir) {
      t.skip("Pi installation not found");
      return;
    }

    const spacedRel = "Папка/Пробел тест.md";
    await ext.tools.get("note_write")!.definition.execute(
      "wr-spaced",
      {
        vault: "research",
        path: spacedRel,
        content: "---\ntype: note\n---\n\n# Пробельная заметка\n\nСодержимое с пробелом.\n",
        mode: "create",
      },
      undefined,
      undefined,
      { cwd: vaultDir, hasUI: false, ui: { theme: fakeTheme, confirm: async () => false, notify: () => {}, pasteToEditor: () => {}, custom: async () => undefined } },
    );

    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    writeFileSync(path.join(vaultDir, `${ymd}.md`), `# ${ymd}\n\n- Пункт дня\n`, "utf8");

    let providerFactory: ((current: any) => any) | undefined;
    const startHandlers = ext.handlers.get("session_start") || [];
    await startHandlers[0](
      { type: "session_start", reason: "startup" },
      {
        cwd: vaultDir,
        hasUI: true,
        mode: "tui",
        ui: {
          theme: fakeTheme,
          addAutocompleteProvider: (fn: (cur: any) => any) => {
            providerFactory = fn;
          },
        },
      },
    );
    assert.ok(providerFactory, "addAutocompleteProvider should be called in TUI mode");

    let delegated = 0;
    const baseProvider = {
      triggerCharacters: ["@"],
      async getSuggestions() {
        delegated++;
        return { items: [{ value: "@src/app.ts", label: "app.ts" }], prefix: "@src" };
      },
      applyCompletion(lines: string[], _cl: number, _cc: number, item: any, prefix: string) {
        return { lines: [lines[0].replace(prefix, item.value)], cursorLine: 0, cursorCol: item.value.length };
      },
    };
    const ac = providerFactory!(baseProvider);

    const probeLine = "Проверь @research:Пробел";
    const sugg = await ac.getSuggestions([probeLine], 0, probeLine.length, {
      signal: new AbortController().signal,
    });
    assert.ok(sugg);
    assert.equal(sugg.prefix, "@research:Пробел");
    assert.equal(
      sugg.items.some((i: any) => i.value === `@research:"${spacedRel}"`),
      true,
    );

    const specialSugg = await ac.getSuggestions(["@research:"], 0, 10, {
      signal: new AbortController().signal,
    });
    assert.ok(specialSugg);
    assert.equal(specialSugg.items.some((i: any) => i.value === "@research:active"), true);
    assert.equal(specialSugg.items.some((i: any) => i.value === "@research:daily"), true);

    const applyLine = "Открой @research:Пробел";
    const applied = ac.applyCompletion(
      [applyLine],
      0,
      applyLine.length,
      { value: `@research:"${spacedRel}"`, label: "Пробел тест" },
      "@research:Пробел",
    );
    assert.equal(applied.lines[0], `Открой @research:"${spacedRel}" `);

    await ac.getSuggestions(["@src/app"], 0, 8, { signal: new AbortController().signal });
    assert.equal(delegated, 1);

    // Input hook expands mentions outside fenced code blocks
    const inputHandlers = ext.handlers.get("input") || [];
    assert.ok(inputHandlers.length >= 1);
    const expanded = (await inputHandlers[0](
      {
        type: "input",
        text: ['~~~~markdown', '~~~', '~~~~ пример', '@research:Целевая.md', '~~~~',
          `Прочти @research:"${spacedRel}" и @research:daily`].join("\r\n"),
        source: "interactive",
      },
      { cwd: vaultDir },
    )) as { action: string; text?: string };
    assert.equal(expanded.action, "transform");
    assert.match(expanded.text || "", /<obsidian_context>/);
    assert.match(expanded.text || "", /Содержимое с пробелом/);
    assert.match(expanded.text || "", /Пункт дня/);
    assert.equal((expanded.text || "").includes("Кириллический контент"), false);

    // /obsidian command argument completion
    const cmd = ext.commands.get("obsidian") as unknown as {
      getArgumentCompletions?: (prefix: string) => Promise<Array<{ value: string }> | null>;
    };
    const argItems = await cmd.getArgumentCompletions?.("r");
    assert.ok(argItems && argItems.some((i) => i.value === "research"));

    // note_move overwrite confirmation via ctx.ui.confirm
    writeFileSync(path.join(vaultDir, "MoveSrc.md"), "# SRC\n", "utf8");
    writeFileSync(path.join(vaultDir, "MoveDst.md"), "# DST_KEEP\n", "utf8");
    let moveConfirmCalls = 0;
    let allowMoveOverwrite = false;
    const moveCtx = {
      cwd: vaultDir,
      hasUI: true,
      mode: "tui",
      ui: {
        theme: fakeTheme,
        confirm: async (_title: string, msg: string) => {
          moveConfirmCalls++;
          assert.match(msg, /MoveDst\.md/);
          return allowMoveOverwrite;
        },
        notify: () => {},
        pasteToEditor: () => {},
        custom: async () => undefined,
      },
    };
    const moveTool = ext.tools.get("note_move")!;
    const deniedMove = await moveTool.definition.execute(
      "mv-1",
      { path: "MoveSrc.md", destination: "MoveDst.md" },
      undefined,
      undefined,
      moveCtx,
    );
    assert.equal(deniedMove.isError, true);
    assert.equal(moveConfirmCalls, 1);
    assert.match(readFileSync(path.join(vaultDir, "MoveDst.md"), "utf8"), /DST_KEEP/);

    allowMoveOverwrite = true;
    const acceptedMove = await moveTool.definition.execute(
      "mv-2",
      { path: "MoveSrc.md", destination: "MoveDst.md" },
      undefined,
      undefined,
      moveCtx,
    );
    assert.equal(Boolean(acceptedMove.isError), false);
    assert.equal(moveConfirmCalls, 2);
    assert.match(readFileSync(path.join(vaultDir, "MoveDst.md"), "utf8"), /SRC/);
  });
});
