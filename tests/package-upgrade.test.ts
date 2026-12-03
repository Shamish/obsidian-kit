import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("marketplace upgrade preserves npm identity and stages only the new version outside the neutral bundle", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kit-pack-"));
  const file = (name: string) => path.join(root, name);
  const json = (name: string, value: unknown) => writeFileSync(file(name), JSON.stringify(value));
  const read = (name: string) => JSON.parse(readFileSync(file(name), "utf8"));
  const env = { ...process.env };
  delete env.GITEA_PACKAGE_OWNER;
  delete env.GITEA_PACKAGE_REGISTRY;
  try {
    for (const dir of ["scripts", ".local", ".codex-plugin", "skills", "dist", "assets"]) mkdirSync(file(dir));
    cpSync("scripts/pack-codex.mjs", file("scripts/pack-codex.mjs"));
    for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md", "assets/logo.svg", "mcp.json", "plugin.json"]) {
      cpSync(name, file(name));
    }
    const manifest = { name: "obsidian-kit", version: "1.2.3" };
    json("package.json", manifest);
    json(".codex-plugin/plugin.json", manifest);
    const source = { source: "npm", package: "@example/obsidian-kit", registry: "https://example.org/npm/", version: "1.2.2" };
    const original = { plugins: [{ name: "obsidian-kit", source }, { name: "another" }] };
    json("current.json", original);
    json(".local/pack-config.json", { marketplace: "current.json" });
    const pack = (...args: string[]) => execFileSync(process.execPath, ["scripts/pack-codex.mjs", ...args],
      { cwd: root, env, stdio: "pipe" });
    const next = ".local/upgrade/1.2.3/marketplace.json";
    pack("--neutral");
    assert.equal(existsSync(file(next)), false);
    assert.ok(existsSync(file(".local/packages/obsidian-kit-1.2.3.tgz")));
    pack();
    assert.ok(existsSync(file(".local/packages/example-obsidian-kit-1.2.3.tgz")));
    assert.deepEqual(read("current.json"), original);
    assert.deepEqual(read(next), { plugins: [{ name: "obsidian-kit", source: { ...source, version: "1.2.3" } }, { name: "another" }] });
    json(".local/pack-config.json", { marketplace: "current.json", owner: "different" });
    assert.throws(() => pack(), /identity mismatch/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
