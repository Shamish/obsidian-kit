import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolveLocale, translate } from "../src/i18n/messages";
import ru from "../src/i18n/ru.json";
import { localizeShell } from "../src/viewer/i18n";

test("locale matching, English fallback and literal interpolation", () => {
  assert.equal(resolveLocale("auto", "ru-RU"), "ru");
  assert.equal(resolveLocale(undefined, "ru_RU.UTF-8"), "ru");
  assert.equal(resolveLocale("auto", "fr-CA"), "en");
  assert.equal(resolveLocale("en", "ru"), "en");
  assert.equal(resolveLocale("ru", "en-US"), "ru");
  const value = "$& {1} <file> / Русский";
  assert.equal(translate("ru", "File not found: {0}", value), "Файл не найден: " + value);
  assert.equal(translate("en", "File not found: {0}", value), "File not found: " + value);
  const placeholders = (s: string) => s.match(/\{\d+\}/g)?.sort() ?? [];
  for (const [key, text] of Object.entries(ru)) {
    assert.ok(text.trim(), key);
    assert.deepEqual(placeholders(text), placeholders(key), key);
  }
});

test("viewer localizes controls and accessibility labels without changing document content", () => {
  for (const locale of ["en", "ru"] as const) {
    const dom = new JSDOM(readFileSync("src/viewer/index.html", "utf8"));
    const doc = dom.window.document;
    const note = doc.createElement("p");
    note.textContent = "Source";
    doc.body.append(note);
    localizeShell(doc, locale);
    const russian = locale === "ru";
    assert.equal(doc.querySelector("#tab-edit")?.textContent, russian ? "Правка" : "Edit");
    assert.equal(doc.querySelector("#refresh-btn")?.getAttribute("aria-label"), russian ? "Обновить" : "Refresh");
    assert.equal(doc.querySelector("#vault-select")?.getAttribute("aria-label"), russian ? "Хранилище" : "Vault");
    assert.equal(doc.querySelector(".empty-hint code")?.textContent, "note_preview");
    assert.equal(doc.querySelector("#save-state")?.textContent, russian ? "Загружено" : "Loaded");
    assert.equal(note.textContent, "Source");
    dom.window.close();
  }
});

test("concurrent relays respect config and process override, including Viewer revision and tool titles", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "kit-i18n-"));
  const vault = path.join(root, "Notes");
  mkdirSync(vault);
  const registry = path.join(root, "obsidian.json");
  writeFileSync(registry, JSON.stringify({ vaults: { a: { path: vault } } }));
  writeFileSync(path.join(root, "config.json"), JSON.stringify({ locale: "ru", workflows: { clippingLanguage: "fr" } }));
  const clients: Client[] = [];
  try {
    const revisions = await Promise.all(["ru", "en"].map(async locale => {
      const env = { ...process.env, OBSIDIAN_REGISTRY: registry, OBSIDIAN_KIT_DATA_DIR: root,
        OBSIDIAN_KIT_IDLE_MS: "150", OBSIDIAN_KIT_LOCALE: locale === "en" ? "en" : "" };
      const client = new Client({ name: "locale-check", version: "1" });
      clients.push(client);
      await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--no-warnings", path.resolve("dist/relay.mjs")], env }));
      const status = await client.callTool({ name: "vault_status", arguments: {} });
      const data = JSON.parse((status.content as { text: string }[])[0].text);
      assert.equal(data.locale, locale);
      assert.equal(data.workflows.clippingLanguage, "fr");
      const missing = await client.callTool({ name: "note_read", arguments: { path: "Missing.md" } });
      assert.equal(missing.isError, true);
      const badDate = await client.callTool({ name: "daily", arguments: { action: "path", date: "2026-02-31" } });
      assert.ok(badDate.isError);
      assert.match((badDate.content as { text: string }[])[0].text,
        locale === "ru" ? /Несуществующая дата/ : /Invalid date/);
      const tool = (await client.listTools()).tools.find(t => t.name === "note_read");
      assert.equal(tool?.title, locale === "ru" ? "Прочитать заметку" : "Read note");
      const viewer = (await client.listResources()).resources.find(r => r.uri.startsWith("ui://obsidian-kit/viewer-"))!;
      const resource = (await client.readResource({ uri: viewer.uri })).contents[0];
      assert.ok("text" in resource && resource.text.includes('<html lang="' + locale + '">'));
      return viewer.uri;
    }));
    assert.notEqual(revisions[0], revisions[1]);
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await new Promise(resolve => setTimeout(resolve, 450));
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
