import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const metadata = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const manifest = JSON.parse(await readFile(path.join(root, ".codex-plugin/plugin.json"), "utf8"));
if (manifest.version !== metadata.version) throw new Error("Plugin and package versions differ");
const neutral = process.argv.includes("--neutral");
const local = neutral ? {} : await readFile(path.join(root, ".local/pack-config.json"), "utf8")
  .then(JSON.parse).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return {};
  });
const owner = neutral ? undefined : process.env.GITEA_PACKAGE_OWNER || local.owner;
const configuredRegistry = neutral ? undefined : process.env.GITEA_PACKAGE_REGISTRY ||
  (process.env.GITEA_PACKAGE_OWNER ? undefined : local.registry);
if (owner && !/^[a-z0-9][a-z0-9-]*$/.test(owner)) throw new Error("Invalid Gitea package owner");

// A pinned marketplace is the update channel for existing installations.
// Stage the next pin outside the tarball. Never change the active marketplace here.
let candidate;
let name = owner ? "@" + owner + "/obsidian-kit" : "obsidian-kit";
let registry = configuredRegistry;
if (local.marketplace) {
  candidate = JSON.parse((await readFile(path.resolve(root, local.marketplace), "utf8")).replace(/^\uFEFF/, ""));
  const entries = candidate.plugins.filter(plugin => plugin.name === manifest.name);
  const source = entries[0]?.source;
  if (entries.length !== 1 || source?.source !== "npm" ||
      typeof source.package !== "string" || !/^(?:@[a-z0-9-]+\/)?obsidian-kit$/.test(source.package) ||
      typeof source.registry !== "string" || !source.registry ||
      (owner && name !== source.package) || (configuredRegistry && configuredRegistry !== source.registry)) {
    throw new Error("Marketplace npm identity mismatch. Check the package name and registry.");
  }
  name = source.package;
  registry = source.registry;
  source.version = metadata.version;
}
const output = path.join(root, ".local", "packages");
await mkdir(output, { recursive: true });
const stage = await mkdtemp(path.join(tmpdir(), "obsidian-kit-npm-"));
try {
  for (const file of [".codex-plugin", "plugin.json", "mcp.json", "skills", "dist", "LICENSE", "THIRD_PARTY_NOTICES.md", "assets/logo.svg"]) {
    await cp(path.join(root, file), path.join(stage, file), { recursive: true });
  }
  await writeFile(path.join(stage, "package.json"), JSON.stringify({
    name, version: metadata.version, description: manifest.description,
    license: metadata.license, engines: metadata.engines, type: "module", publishConfig: registry ? { registry } : undefined
  }, null, 2) + "\n");
  execFileSync(process.execPath, [process.env.npm_execpath, "pack", "--ignore-scripts", "--pack-destination", output], {
    cwd: stage, stdio: "inherit"
  });
  if (candidate) {
    const next = path.join(root, ".local", "upgrade", metadata.version);
    await mkdir(next, { recursive: true });
    await writeFile(path.join(next, "marketplace.json"), JSON.stringify(candidate, null, 2) + "\n");
  }
} finally {
  await rm(stage, { recursive: true, force: true });
}
