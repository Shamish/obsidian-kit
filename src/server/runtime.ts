import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { locale } from "../core/i18n";
import { stateDir } from "../core/vaults";

export interface RuntimeConfig {
  build: string;
  directory: string;
  runDir: string;
  descriptor: string;
  pipe: string;
}

export interface WorkerEndpoint {
  build: string;
  pid: number;
  token: string;
}

export const IDLE_MS = 60_000;
export const CONNECT_MS = 8_000;

export function idleMs(): number {
  const raw = Number(process.env.OBSIDIAN_KIT_IDLE_MS);
  return Number.isInteger(raw) && raw >= 100 ? raw : IDLE_MS;
}

export function runtime(): RuntimeConfig {
  const directory = path.dirname(fileURLToPath(import.meta.url));
  let build = "dev";
  try {
    const manifest = JSON.parse(
      readFileSync(path.join(directory, "runtime.json"), "utf8"),
    ) as { build?: string };
    if (manifest.build) build = manifest.build;
  } catch {
    // Allow running in test environments before build manifest exists.
  }
  const runDir = path.join(stateDir(), "run");
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const hash = createHash("sha256")
    .update(`${build}:${runDir}:${locale}`)
    .digest("hex")
    .slice(0, 16);
  const pipe =
    process.platform === "win32"
      ? `\\\\.\\pipe\\obsidian-kit-${hash}`
      : path.join(runDir, `worker-${hash}.sock`);
  return {
    build,
    directory,
    runDir,
    descriptor: path.join(runDir, `worker-${hash}.json`),
    pipe,
  };
}

export function endpoint(config: RuntimeConfig): WorkerEndpoint {
  const parsed = JSON.parse(
    readFileSync(config.descriptor, "utf8"),
  ) as WorkerEndpoint;
  if (
    !parsed ||
    typeof parsed.build !== "string" ||
    typeof parsed.pid !== "number" ||
    !/^[a-f0-9]{64}$/.test(parsed.token || "")
  ) {
    throw new Error("Invalid worker endpoint descriptor");
  }
  return parsed;
}
