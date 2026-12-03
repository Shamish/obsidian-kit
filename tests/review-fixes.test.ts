import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import createDOMPurify from "dompurify";
import { JSDOM } from "jsdom";
import {
  formatDateYmd,
  opNoteMove,
  resolveDailyNoteRel,
  type MutateWrapper,
} from "../src/core/ops";
import { samePath } from "../src/core/paths";
import { invalidateVaultCache, resolveVault } from "../src/core/vaults";
import { closeAllIndexes } from "../src/index/store";
import { renderMarkdownOffline } from "../src/viewer/offline-render";

describe("review fixes regression suite", () => {
  let tmpRoot = "";
  let vaultDir = "";
  let dataDir = "";
  let regPath = "";
  const prevEnv = {
    OBSIDIAN_KIT_DATA_DIR: process.env.OBSIDIAN_KIT_DATA_DIR,
    OBSIDIAN_REGISTRY: process.env.OBSIDIAN_REGISTRY,
  };

  before(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "obsidian-kit-rev-"));
    vaultDir = path.join(tmpRoot, "VaultMain");
    dataDir = path.join(tmpRoot, "data");
    regPath = path.join(tmpRoot, "obsidian.json");
    mkdirSync(path.join(vaultDir, ".obsidian", "plugins", "periodic-notes"), {
      recursive: true,
    });
    writeFileSync(
      regPath,
      JSON.stringify({ vaults: { v1: { path: vaultDir, ts: Date.now() } } }),
      "utf8",
    );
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

  it("validates calendar dates in formatDateYmd and respects periodic-notes priority", () => {
    assert.equal(formatDateYmd("2026-02-28"), "2026-02-28");
    assert.throws(() => formatDateYmd("2026-02-31"), /Несуществующая дата|Invalid date/);
    assert.throws(() => formatDateYmd("2026-13-01"), /Несуществующая дата|Invalid date/);

    const vault = resolveVault();
    writeFileSync(
      path.join(vaultDir, ".obsidian", "daily-notes.json"),
      JSON.stringify({ folder: "CoreDaily", format: "YYYY-MM-DD" }),
      "utf8",
    );
    writeFileSync(
      path.join(vaultDir, ".obsidian", "plugins", "periodic-notes", "data.json"),
      JSON.stringify({
        daily: { enabled: true, folder: "", format: "YYYY/MM/DD" },
      }),
      "utf8",
    );
    assert.equal(resolveDailyNoteRel(vault, "2026-11-26"), "2026/11/26.md");

    writeFileSync(
      path.join(vaultDir, ".obsidian", "plugins", "periodic-notes", "data.json"),
      JSON.stringify({
        daily: { enabled: false, folder: "Disabled", format: "YYYY" },
      }),
      "utf8",
    );
    assert.equal(resolveDailyNoteRel(vault, "2026-11-26"), "CoreDaily/2026-11-26.md");
  });

  it("distinguishes nested paths in samePath", () => {
    assert.equal(samePath(vaultDir, path.join(vaultDir, ".")), true);
    assert.equal(samePath(vaultDir, path.join(vaultDir, "sub")), false);
    if (process.platform === "win32") {
      assert.equal(samePath(vaultDir, vaultDir.toUpperCase()), true);
    }
  });

  it("avoids deadlocks on same-path and opposite-order opNoteMove with non-reentrant mutex", async () => {
    const held = new Map<string, Promise<void>>();
    const strictMutex: MutateWrapper = async (absPath, fn) => {
      const key = process.platform === "win32" ? path.resolve(absPath).toLowerCase() : path.resolve(absPath);
      const prev = held.get(key) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const tail = prev.then(() => gate, () => gate);
      held.set(key, tail);
      await prev;
      try {
        return await fn();
      } finally {
        release();
        if (held.get(key) === tail) held.delete(key);
      }
    };

    const aPath = path.join(vaultDir, "AlphaMove.md");
    const bPath = path.join(vaultDir, "BetaMove.md");
    writeFileSync(aPath, "# Alpha\n", "utf8");
    writeFileSync(bPath, "# Beta\n", "utf8");

    const noop = await opNoteMove(
      { path: "AlphaMove.md", destination: "AlphaMove.md" },
      strictMutex,
    );
    assert.equal(noop.moved, "AlphaMove.md");

    // Concurrent moves in opposite lock orders must not AB-BA deadlock
    await Promise.all([
      opNoteMove(
        { path: "AlphaMove.md", destination: "BetaMove.md", allow_overwrite: true },
        strictMutex,
      ),
      opNoteMove(
        { path: "BetaMove.md", destination: "AlphaMove.md", allow_overwrite: true },
        strictMutex,
      ),
    ]);

    if (process.platform === "win32") {
      writeFileSync(path.join(vaultDir, "CaseNote.md"), "# Case\n", "utf8");
      const caseMoved = await opNoteMove(
        { path: "CaseNote.md", destination: "casenote.md" },
        strictMutex,
      );
      assert.equal(caseMoved.destination, "casenote.md");
    }
  });

  it("renders offline markdown without double escaping or corrupting links/underscores", () => {
    const { window } = new JSDOM("");
    const purifier = createDOMPurify(window as unknown as Parameters<typeof createDOMPurify>[0]);
    const res = renderMarkdownOffline(
      [
        "Ссылка [[R&D|A & B]] и [[my__note]].",
        "Внешняя [doc](https://example.com/a__b__c).",
        "Якорь [#heading] и [[#Heading]].",
      ].join("\n\n"),
      purifier,
    );
    assert.equal(res.html.includes("&amp;amp;"), false);
    assert.equal(res.html.includes("<strong>note</strong>"), false);
    assert.equal(res.html.includes("<strong>b</strong>"), false);
    assert.equal(res.html.includes('href="https://example.com/a__b__c"'), true);
    assert.equal(res.html.includes('class="tag"'), false);
  });

  it("embeds viewer script cleanly into dist/viewer.html with zero APP_SCRIPT markers", () => {
    const viewerHtmlPath = path.resolve(import.meta.dirname, "..", "dist", "viewer.html");
    if (!existsSync(viewerHtmlPath)) return;
    const html = readFileSync(viewerHtmlPath, "utf8");
    const markers = html.match(/<!-- APP_SCRIPT -->/g);
    assert.equal(markers?.length ?? 0, 0);
    assert.equal(html.includes("--color-background-primary"), true);
    assert.equal(html.includes("color-scheme: dark"), true);
    assert.equal(html.includes(".empty-card"), true);
    assert.equal(html.includes("Vault…"), true);
    assert.equal(/\.shell\s*\{[^}]*height:\s*100vh/.test(html), false);
  });
});
