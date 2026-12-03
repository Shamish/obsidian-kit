import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const PROTOCOL_VERSION_RE = /(export const VERSION = ")([^"]+)(";)/;

function parseSemver(version) {
  const m = SEMVER_RE.exec(String(version).trim());
  if (!m) {
    throw new Error(`Invalid semver "${version}" (expected x.y.z)`);
  }
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function nextVersion(current, spec) {
  const [major, minor, patch] = parseSemver(current);
  switch (spec) {
    case "major":
      return `${major + 1}.0.0`;
    case "minor":
      return `${major}.${minor + 1}.0`;
    case "patch":
      return `${major}.${minor}.${patch + 1}`;
    default:
      parseSemver(spec);
      return spec;
  }
}

async function readJson(relPath) {
  const absPath = path.join(root, relPath);
  const raw = await readFile(absPath, "utf8");
  return { absPath, data: JSON.parse(raw) };
}

async function writeJson(absPath, data) {
  await writeFile(absPath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

async function inspectAll() {
  const entries = [];

  for (const relPath of [
    "package.json",
    "plugin.json",
    ".antigravity-plugin/plugin.json",
    ".codex-plugin/plugin.json",
    "obsidian-manifest.json",
  ]) {
    const { absPath, data } = await readJson(relPath);
    entries.push({
      relPath,
      absPath,
      kind: "json",
      version: String(data.version ?? ""),
      data,
    });
  }

  if (existsSync(path.join(root, "package-lock.json"))) {
    const { absPath, data } = await readJson("package-lock.json");
    const rootPkgVersion = data?.packages?.[""]?.version;
    const topVersion = String(data.version ?? "");
    const lockVersion =
      rootPkgVersion === undefined || rootPkgVersion === topVersion
        ? topVersion
        : `${topVersion} (packages[""]=${rootPkgVersion})`;
    entries.push({
      relPath: "package-lock.json",
      absPath,
      kind: "lock",
      version: lockVersion,
      data,
    });
  }

  const protocolAbs = path.join(root, "src/core/protocol.ts");
  const protocolRaw = await readFile(protocolAbs, "utf8");
  const m = PROTOCOL_VERSION_RE.exec(protocolRaw);
  entries.push({
    relPath: "src/core/protocol.ts",
    absPath: protocolAbs,
    kind: "ts",
    version: m ? m[2] : "",
    raw: protocolRaw,
  });

  return entries;
}

function usage() {
  console.error("Usage: node scripts/bump.mjs <major|minor|patch|x.y.z> [--dry-run]");
  console.error("       node scripts/bump.mjs --check");
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const dryRun = args.includes("--dry-run");
  const positional = args.filter((a) => !a.startsWith("--"));

  if (args.includes("--help") || args.includes("-h") || (!check && positional.length !== 1) || (check && positional.length > 0)) {
    usage();
    process.exit(check || args.includes("--help") || args.includes("-h") ? (positional.length === 0 && (args.includes("--help") || args.includes("-h")) ? 0 : 1) : 1);
  }

  const entries = await inspectAll();
  const baseVersion = entries[0].version;
  parseSemver(baseVersion);

  const mismatches = entries.filter((e) => e.version !== baseVersion);

  if (check) {
    for (const e of entries) {
      const mark = e.version === baseVersion ? "OK" : "MISMATCH";
      console.log(`${mark.padEnd(8)} ${e.relPath}: ${e.version || "(missing)"}`);
    }
    if (mismatches.length > 0) {
      console.error(`Version mismatch across ${mismatches.length} file(s); expected ${baseVersion}.`);
      process.exit(1);
    }
    console.log(`All ${entries.length} version declarations match (${baseVersion}).`);
    return;
  }

  const target = nextVersion(baseVersion, positional[0]);
  console.log(`${dryRun ? "[dry-run] " : ""}Version: ${baseVersion} -> ${target}`);

  for (const e of entries) {
    console.log(`  ${dryRun ? "would update" : "updated"} ${e.relPath} (${e.version} -> ${target})`);
    if (dryRun) continue;

    if (e.kind === "json") {
      e.data.version = target;
      await writeJson(e.absPath, e.data);
    } else if (e.kind === "lock") {
      e.data.version = target;
      if (e.data.packages && typeof e.data.packages === "object" && e.data.packages[""]) {
        e.data.packages[""].version = target;
      }
      await writeJson(e.absPath, e.data);
    } else if (e.kind === "ts") {
      if (!PROTOCOL_VERSION_RE.test(e.raw)) {
        throw new Error(`Could not find VERSION declaration in ${e.relPath}`);
      }
      const updated = e.raw.replace(PROTOCOL_VERSION_RE, `$1${target}$3`);
      await writeFile(e.absPath, updated, "utf8");
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
