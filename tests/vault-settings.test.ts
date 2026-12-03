import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { defaultVault, listVaults, resolveVault, vaultByToken } from "../src/core/vaults";
import { opVaultStatus } from "../src/core/ops";

const root = mkdtempSync(path.join(os.tmpdir(), "kit-settings-"));
const registry = path.join(root, "obsidian.json");
const config = path.join(root, "config.json");
process.env.OBSIDIAN_REGISTRY = registry;
process.env.OBSIDIAN_KIT_DATA_DIR = root;
after(() => rmSync(root, { recursive: true, force: true }));

function register(...paths: string[]) {
  for (const dir of paths) mkdirSync(path.join(dir, ".obsidian"), { recursive: true });
  writeFileSync(registry, JSON.stringify({ vaults: paths.map(path => ({ path })) }));
  return listVaults(true);
}

function configure(settings: object) {
  writeFileSync(config, JSON.stringify(settings));
}

test("Unicode names, duplicate folders, nested roots and ambiguous selection", () => {
  configure({});
  const a = path.join(root, "研究 記録");
  const b = path.join(a, "研究 記録");
  register(a);
  assert.equal(resolveVault(undefined, root).alias, "研究-記録");
  assert.deepEqual(Object.keys(register(a, b)), ["研究-記録", "研究-記録-2"]);
  assert.equal(resolveVault(undefined, path.join(b, "folder")).path, b);
  assert.equal(vaultByToken("研究 記録"), null);
  assert.throws(() => resolveVault(undefined, root), /Specify a vault|Укажите хранилище/);
});

test("configured alias wins over generated names and remains reserved when offline", async () => {
  configure({});
  const a = path.join(root, "Lab");
  const b = path.join(root, "Archive");
  register(a, b);
  configure({ vaults: { lab: b }, defaultVault: "lab", workflows: { styling: "rich", clippingLayout: "summary" } });
  assert.equal(resolveVault("LAB").path, b);
  assert.equal(vaultByToken("lab")?.path, b);
  assert.equal(resolveVault(undefined, root).path, b);
  assert.equal(resolveVault(undefined, a).alias, "lab-2");
  register(a);
  assert.equal(defaultVault(root), null);
  assert.throws(() => resolveVault("lab"));
  const inventory = await opVaultStatus({ cwd: root });
  assert.equal(inventory.selected, null);
  assert.equal(inventory.workflows.styling, "rich");
  assert.equal(inventory.workflows.clippingLayout, "summary");
});

test("installer shares aliases, requires a target when ambiguous and supports --all", () => {
  configure({});
  const a = path.join(root, "First");
  const b = path.join(root, "Second");
  register(a, b);
  configure({ vaults: { notes: b } });
  const install = (...args: string[]) => spawnSync(process.execPath,
    [path.resolve("scripts/install-companion.mjs"), ...args], { cwd: root, encoding: "utf8" });
  const installed = (dir: string) => existsSync(path.join(dir, ".obsidian/community-plugins.json"));
  assert.match(install().stderr, /Specify a vault|Укажите хранилище/);
  assert.ok(!installed(a) && !installed(b));
  assert.equal(install("notes").status, 0);
  assert.ok(!installed(a) && installed(b));
  const c = path.join(root, "Third");
  register(a, b, c);
  configure({ vaults: { notes: b, books: a }, defaultVault: "notes", companionVaults: ["books", "notes"] });
  assert.equal(install("notes").status, 0);
  assert.ok(!installed(a));
  assert.equal(install().status, 0);
  assert.ok(installed(a) && installed(b) && !installed(c));
  assert.equal(install("--all").status, 0);
  assert.ok(installed(c));
  assert.ok(installed(a));
});

test("unavailable configured companion stops the batch before the first installation", () => {
  const a = path.join(root, "Available");
  configure({ vaults: { a, b: path.join(root, "Unavailable") }, companionVaults: ["a", "b"] });
  register(a);
  const result = spawnSync(process.execPath, [path.resolve("scripts/install-companion.mjs")], { cwd: root });
  assert.equal(result.status, 1);
  assert.ok(!existsSync(path.join(a, ".obsidian/plugins")));
});

test("invalid settings never silently redirect to another vault", () => {
  for (const settings of [
    { locale: "unsupported" }, { companionVaults: ["unknown"] }, { companionVaults: [] },
    { vaults: { x: "relative" } }, { vaults: { a: root, b: root } },
    { defaultVault: "missing" }, { workflows: { clippingOutput: "unknown" } },
  ]) {
    configure(settings);
    assert.throws(() => listVaults(true), /Invalid/);
  }
});
