import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const PLUGIN_ID = "obsidian-kit-companion";
const root = path.resolve(import.meta.dirname, "..");
const builtDir = path.join(root, "dist", "obsidian");

async function installIntoVault(vaultPath, vaultLabel, tr) {
  const obsidianDir = path.join(vaultPath, ".obsidian");
  if (!existsSync(obsidianDir)) {
    console.warn(tr("Skipped {0}: no .obsidian directory in {1}", vaultLabel, vaultPath));
    return;
  }
  const targetDir = path.join(obsidianDir, "plugins", PLUGIN_ID);
  await mkdir(targetDir, { recursive: true });
  await copyFile(path.join(builtDir, "main.js"), path.join(targetDir, "main.js"));
  await copyFile(
    path.join(builtDir, "manifest.json"),
    path.join(targetDir, "manifest.json"),
  );

  const communityPath = path.join(obsidianDir, "community-plugins.json");
  let list = [];
  if (existsSync(communityPath)) {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(communityPath, "utf8"));
    } catch (err) {
      throw new Error(
        tr("Invalid {0}: {1}", communityPath, err instanceof Error ? err.message : String(err)),
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error(tr("Expected a JSON array in {0}", communityPath));
    }
    list = parsed.map(String);
  }
  if (!list.includes(PLUGIN_ID)) {
    list.push(PLUGIN_ID);
    await writeFile(communityPath, JSON.stringify(list, null, 2) + "\n", "utf8");
    console.log(tr("Installed and enabled {0} in {1} ({2})", PLUGIN_ID, vaultLabel, targetDir));
  } else {
    console.log(tr("Updated {0} in {1} ({2})", PLUGIN_ID, vaultLabel, targetDir));
  }
}

async function main() {
  if (!existsSync(path.join(builtDir, "main.js"))) {
    throw new Error("Run npm run build first");
  }
  const { listVaults, resolveVault, readSettings, tr } = await import("../dist/obsidian/vaults.mjs");
  const arg = process.argv[2];
  if (process.argv.length > 3 || (arg && arg.startsWith("-") && arg !== "--all")) {
    throw new Error(tr("Usage: install-companion.mjs <vault|--all>"));
  }
  const configured = readSettings().companionVaults;
  const targets = arg === "--all" ? Object.values(listVaults())
    : arg ? [resolveVault(arg)]
    : configured ? configured.map(alias => resolveVault(alias))
    : [resolveVault()];

  if (!targets.length) {
    throw new Error(tr("No vaults found"));
  }
  for (const v of targets) {
    await installIntoVault(v.path, `${v.alias} (${v.name})`, tr);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
