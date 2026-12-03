import assert from "node:assert/strict";
import { it } from "node:test";
import createDOMPurify from "dompurify";
import { renderVaultOptions } from "../src/viewer/vault-picker";
import { JSDOM } from "jsdom";
import { renderMarkdownOffline } from "../src/viewer/offline-render";

it("preserves escaped pipes in table cells and wikilink aliases", () => {
  const window = new JSDOM("").window;
  const purifier = createDOMPurify(window as unknown as Parameters<typeof createDOMPurify>[0]);
  const result = renderMarkdownOffline(
    "| Note | Description |\n| --- | --- |\n| [[Target\\|Alias]] | one \\| two |",
    purifier,
  );
  const doc = new JSDOM(result.html).window.document;
  const cells = doc.querySelectorAll("tbody td");
  assert.equal(cells.length, 2);
  assert.equal(cells[0].querySelector("a")?.getAttribute("data-wikilink"), "Target");
  assert.equal(cells[0].textContent, "Alias");
  assert.equal(cells[1].textContent, "one | two");
});

it("vault picker leaves ambiguous and stale selections empty", () => {
  const dom = new JSDOM("<select></select>");
  const select = dom.window.document.querySelector("select")!;
  const vaults = ["one", "two"].map(alias => ({ alias, name: alias }));
  for (const choice of [null, "missing", undefined]) {
    assert.equal(renderVaultOptions(select, vaults, choice), "");
    assert.equal(select.value, "");
    assert.ok(select.selectedOptions[0].disabled);
    assert.equal(select.disabled, false);
  }
  assert.equal(renderVaultOptions(select, vaults, "two"), "two");
  assert.equal(select.value, "two");
  renderVaultOptions(select, []);
  assert.equal(select.disabled, true);
  dom.window.close();
});
