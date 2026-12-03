import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { opNotePatch, opNoteWrite } from "../src/core/ops";
import { invalidateVaultCache } from "../src/core/vaults";
import { closeAllIndexes } from "../src/index/store";

it("handles literal multiline text patches without rewriting surrounding newlines", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "obsidian-kit-mutations-"));
  const vaultDir = path.join(tmp, "Vault");
  const registry = path.join(tmp, "obsidian.json");
  await mkdir(vaultDir);
  await writeFile(registry, JSON.stringify({ vaults: { v1: { path: vaultDir, ts: Date.now() } } }));
  const oldRegistry = process.env.OBSIDIAN_REGISTRY;
  const oldDataDir = process.env.OBSIDIAN_KIT_DATA_DIR;
  process.env.OBSIDIAN_REGISTRY = registry;
  process.env.OBSIDIAN_KIT_DATA_DIR = path.join(tmp, "data");
  invalidateVaultCache();

  try {
    const note = path.join(vaultDir, "Test.md");
    await writeFile(note, "prefix\n[A]*$\r\nB\r\nsuffix\nfinal\r\n");
    const patch = { path: "Test.md", operation: "replace", target_type: "text" } as const;
    const result = await opNotePatch({ ...patch, target: "[A]*$\nB", content: "new\nline" });
    assert.equal(result.changed, true);
    assert.equal(await readFile(note, "utf8"), "prefix\nnew\r\nline\r\nsuffix\nfinal\r\n");

    await writeFile(note, "aaa");
    await assert.rejects(opNotePatch({ ...patch, target: "aa", content: "x" }), /несколько раз|more than once/);
    assert.equal(await readFile(note, "utf8"), "aaa");

    const attachment = path.join(vaultDir, "legacy.txt");
    await writeFile(attachment, Buffer.from([0xff, 0x0a]));
    await opNoteWrite({ path: "legacy.txt", mode: "append", content: "new" });
    assert.deepEqual(await readFile(attachment), Buffer.from([0xff, 0x0a, 0x6e, 0x65, 0x77]));
  } finally {
    closeAllIndexes();
    invalidateVaultCache();
    if (oldRegistry === undefined) delete process.env.OBSIDIAN_REGISTRY;
    else process.env.OBSIDIAN_REGISTRY = oldRegistry;
    if (oldDataDir === undefined) delete process.env.OBSIDIAN_KIT_DATA_DIR;
    else process.env.OBSIDIAN_KIT_DATA_DIR = oldDataDir;
    await rm(tmp, { recursive: true, force: true });
  }
});
