import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { invalidateVaultCache, resolveVault } from "../src/core/vaults";
import {
  closeAllIndexes,
  queryGraph,
  reindexFile,
  searchVault,
  syncVault,
  vaultIndexStats,
} from "../src/index/store";

describe("sqlite + FTS5 + graph index", () => {
  let tmpRoot = "";
  let vaultDir = "";
  let dataDir = "";
  let regPath = "";
  const prevEnv = {
    OBSIDIAN_KIT_DATA_DIR: process.env.OBSIDIAN_KIT_DATA_DIR,
    OBSIDIAN_REGISTRY: process.env.OBSIDIAN_REGISTRY,
  };

  before(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "obsidian-kit-idx-"));
    vaultDir = path.join(tmpRoot, "TestVault");
    dataDir = path.join(tmpRoot, "data");
    regPath = path.join(tmpRoot, "obsidian.json");
    mkdirSync(path.join(vaultDir, "Области"), { recursive: true });
    mkdirSync(path.join(vaultDir, "Resources"), { recursive: true });

    writeFileSync(
      regPath,
      JSON.stringify({ vaults: { v1: { path: vaultDir, ts: Date.now() } } }),
      "utf8",
    );

    writeFileSync(
      path.join(vaultDir, "Альфа.md"),
      "---\ntype: note\ntags: [example, topic/research]\n---\n\n# Введение\n\nЗаметка про llama.cpp и C++ ускорение.\nСм. [[Области/Бета#Сервисы]] и [[Несуществующая]] и [[Области/Бета#НетТакогоЯкоря]].\n",
      "utf8",
    );
    writeFileSync(
      path.join(vaultDir, "Области", "Бета.md"),
      "---\ntype: service\ntags: [example]\n---\n\n# Сервисы\n\nОписание узла. ![[diagram.png]]\n",
      "utf8",
    );
    writeFileSync(
      path.join(vaultDir, "Сирота.md"),
      "---\ntype: idea\n---\n\n# Одинокая идея\n\nНикто сюда не ссылается и отсюда тоже.\n",
      "utf8",
    );
    writeFileSync(path.join(vaultDir, "Resources", "diagram.png"), "PNG", "utf8");

    process.env.OBSIDIAN_KIT_DATA_DIR = dataDir;
    process.env.OBSIDIAN_REGISTRY = regPath;
    invalidateVaultCache();
  });

  after(() => {
    closeAllIndexes();
    invalidateVaultCache();
    process.env.OBSIDIAN_KIT_DATA_DIR = prevEnv.OBSIDIAN_KIT_DATA_DIR;
    process.env.OBSIDIAN_REGISTRY = prevEnv.OBSIDIAN_REGISTRY;
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("indexes vault, searches Cyrillic + punctuation + JsonLogic, and queries graph", async () => {
    const v = resolveVault();
    const sync1 = await syncVault(v, true);
    assert.equal(sync1.indexed, 3);

    const stats = await vaultIndexStats(v);
    assert.equal(stats.notes, 3);

    const ftsHit = await searchVault(v, { text: "ускорение" });
    assert.equal(ftsHit.total_found, 1);
    assert.equal(ftsHit.results[0].path, "Альфа.md");

    const punctHit = await searchVault(v, { text: "llama.cpp" });
    assert.equal(punctHit.total_found, 1);
    assert.equal(punctHit.results[0].path, "Альфа.md");

    const jlHit = await searchVault(v, {
      query: {
        and: [
          { "==": [{ var: "frontmatter.type" }, "service"] },
          { in: ["example", { var: "tags" }] },
        ],
      },
    });
    assert.equal(jlHit.total_found, 1);
    assert.equal(jlHit.results[0].path, "Области/Бета.md");

    const backlinks = (await queryGraph(v, { action: "backlinks", path: "Области/Бета.md" })) as {
      total: number;
      backlinks: Array<{ source: string }>;
    };
    assert.equal(backlinks.total, 2);
    assert.equal(
      backlinks.backlinks.every((b) => b.source === "Альфа.md"),
      true,
    );

    const unresolved = (await queryGraph(v, { action: "unresolved" })) as {
      unresolved: Array<{ target: string; reason: string }>;
    };
    const reasons = unresolved.unresolved.map((u) => `${u.target}:${u.reason}`);
    assert.equal(reasons.includes("Несуществующая:missing_target"), true);
    assert.equal(reasons.includes("Области/Бета#НетТакогоЯкоря:missing_anchor"), true);
    assert.equal(reasons.some((r) => r.includes("diagram.png")), false);

    const orphans = (await queryGraph(v, { action: "orphans" })) as {
      orphans: Array<{ path: string }>;
    };
    assert.deepEqual(
      orphans.orphans.map((o) => o.path).sort(),
      ["Альфа.md", "Сирота.md"],
    );

    const deadends = (await queryGraph(v, { action: "deadends" })) as {
      deadends: Array<{ path: string }>;
    };
    assert.deepEqual(
      deadends.deadends.map((d) => d.path).sort(),
      ["Области/Бета.md", "Сирота.md"],
    );
  });

  it("incrementally reindexes modified and deleted notes", async () => {
    const v = resolveVault();
    writeFileSync(
      path.join(vaultDir, "Новая.md"),
      "---\ntype: note\n---\n\n# Новая\n\nСсылка на [[Сирота]].\n",
      "utf8",
    );
    await reindexFile(v, "Новая.md");

    const b = (await queryGraph(v, { action: "backlinks", path: "Сирота.md" })) as {
      total: number;
    };
    assert.equal(b.total, 1);

    unlinkSync(path.join(vaultDir, "Новая.md"));
    await reindexFile(v, "Новая.md");

    const bAfter = (await queryGraph(v, { action: "backlinks", path: "Сирота.md" })) as {
      total: number;
    };
    assert.equal(bAfter.total, 0);
  });

  it("refreshes the index on subsequent searches after external changes", async () => {
    const v = resolveVault();
    const file = path.join(vaultDir, "External.md");
    assert.equal((await searchVault(v, { text: "externalupdate" })).total_found, 0);

    try {
      writeFileSync(file, "externalupdate\n", "utf8");
      const results = await Promise.all([
        searchVault(v, { text: "externalupdate" }),
        searchVault(v, { text: "externalupdate" }),
      ]);
      for (const result of results) {
        assert.deepEqual(result.results.map((hit) => hit.path), ["External.md"]);
      }
    } finally {
      unlinkSync(file);
    }

    assert.equal((await searchVault(v, { text: "externalupdate" })).total_found, 0);
  });

  it("indexes body text and ordinary properties when frontmatter has a circular alias", async () => {
    const v = resolveVault();
    const file = path.join(vaultDir, "Circular.md");
    try {
      writeFileSync(
        file,
        "---\ntype: circular\nrecursive: &recursive { self: *recursive }\n---\n\ncircularcontent\n",
        "utf8",
      );
      const result = await searchVault(v, { text: "circularcontent", type: "circular" });
      assert.deepEqual(result.results.map((hit) => hit.path), ["Circular.md"]);
    } finally {
      unlinkSync(file);
    }
  });

  it("handles parallel reindexFile, glob semantics, leading slash links, nested anchors, long snippets, and excalidraw exclusion", async () => {
    const v = resolveVault();

    const longPrefix = "начало ".repeat(55); // > 380 символов
    writeFileSync(
      path.join(vaultDir, "Длинная.md"),
      `---\ntype: note\n---\n\n# Длинный заголовок\n\n## Подраздел\n\n${longPrefix}искомое_слово ${"хвост ".repeat(20)}\n`,
      "utf8",
    );
    writeFileSync(
      path.join(vaultDir, "Ссылки.md"),
      "---\ntype: note\n---\n\nСм. [[/Области/Бета]] и [[Длинная#Длинный заголовок#Подраздел]].\n",
      "utf8",
    );
    writeFileSync(
      path.join(vaultDir, "Рисунок.excalidraw.md"),
      "# Excalidraw\n\nУникальныйТокенExcalidraw\n",
      "utf8",
    );

    await Promise.all([
      reindexFile(v, "Длинная.md"),
      reindexFile(v, "Ссылки.md"),
      reindexFile(v, "Рисунок.excalidraw.md"),
    ]);

    const excalSearch = await searchVault(v, { text: "УникальныйТокенExcalidraw" });
    assert.equal(excalSearch.total_found, 0);

    const longSearch = await searchVault(v, {
      text: "искомое_слово",
      context_length: 200,
    });
    assert.equal(longSearch.total_found, 1);
    const snippet = longSearch.results[0].context?.[0] || "";
    assert.equal(snippet.includes("искомое_слово"), true);
    assert.equal(snippet.length <= 200, true);

    const out = (await queryGraph(v, { action: "outgoing", path: "Ссылки.md" })) as {
      outgoing: Array<{ raw_target: string; resolved_path: string | null }>;
    };
    assert.equal(
      out.outgoing.some((o) => o.resolved_path === "Области/Бета.md"),
      true,
    );

    const unresolved = (await queryGraph(v, { action: "unresolved" })) as {
      unresolved: Array<{ source: string; target: string; reason: string }>;
    };
    assert.equal(
      unresolved.unresolved.some(
        (u) => u.source === "Ссылки.md" && u.target.includes("Длинная#"),
      ),
      false,
    );

    const globSingle = await searchVault(v, {
      query: { glob: ["*.md", { var: "path" }] },
    });
    assert.equal(
      globSingle.results.some((r) => r.path === "Области/Бета.md"),
      false,
    );
    assert.equal(
      globSingle.results.some((r) => r.path === "Альфа.md"),
      true,
    );

    const globDeep = await searchVault(v, {
      query: { glob: ["**/*.md", { var: "path" }] },
    });
    assert.equal(
      globDeep.results.some((r) => r.path === "Области/Бета.md"),
      true,
    );
  });
  it("ranks exact filenames and aliases before mentions, after filtering and before pagination", async () => {
    const v = resolveVault();
    const fixtures = new Map([
      ["Маяк.md", "---\ntype: reference\n---\n# Карточка"],
      ["Узел.md", "---\ntype: service\naliases: [Маяк, 'C++ (GPU)']\n---\n# Конфигурация"],
      ["Архив узла.md", "---\ntype: log\naliases: [Маяк]\n---\n# Хронология"],
      ["Упоминание.md", "---\ntype: log\n---\nМаяк Маяк Маяк и C++ (GPU)"],
    ]);
    try {
      for (const [file, contents] of fixtures) writeFileSync(path.join(vaultDir, file), contents);
      const full = await searchVault(v, { text: "мАяК" });
      assert.equal(full.results[0].path, "Маяк.md");
      assert.deepEqual(new Set(full.results.slice(1, 3).map((hit) => hit.path)), new Set(["Узел.md", "Архив узла.md"]));
      assert.equal(full.total_found, 4);
      const filtered = await searchVault(v, { text: "Маяк", type: "log", limit: 1 });
      assert.equal(filtered.results[0].path, "Архив узла.md");
      assert.equal(filtered.total_found, 2);
      assert.equal(filtered.truncated, true);
      const punctuation = await searchVault(v, { text: "c++ (gpu)", limit: 1 });
      assert.equal(punctuation.results[0].path, "Узел.md");
    } finally {
      for (const file of fixtures.keys()) rmSync(path.join(vaultDir, file), { force: true });
    }
  });
});
