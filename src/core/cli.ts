import { tr } from "./i18n";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readSettings } from "./config";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const CLI_ARG_LIMIT = 3500;

function installDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.OBSIDIAN_DIR) dirs.push(process.env.OBSIDIAN_DIR);
  const configured = readSettings().obsidianDir;
  if (configured) dirs.push(configured);
  dirs.push(path.join(process.env.ProgramFiles || "C:\\Program Files", "Obsidian"));
  if (process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, "Obsidian"));
  }
  dirs.push(path.join(os.homedir(), "AppData", "Local", "Obsidian"));
  return dirs;
}

export function locateObsidianCli(): string | null {
  if (process.env.OBSIDIAN_CLI) {
    return existsSync(process.env.OBSIDIAN_CLI) ? process.env.OBSIDIAN_CLI : null;
  }
  for (const dir of installDirs()) {
    for (const exe of ["Obsidian.com", "obsidian.com", "obsidian"]) {
      const candidate = path.join(dir, exe);
      if (existsSync(candidate)) return candidate;
    }
  }
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const pathExes =
    process.platform === "win32"
      ? ["Obsidian.com", "obsidian.com", "obsidian.exe", "obsidian.cmd", "obsidian"]
      : ["obsidian"];
  for (const dir of pathDirs) {
    for (const exe of pathExes) {
      const candidate = path.join(dir, exe);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function locateObsidianExe(): string | null {
  if (process.env.OBSIDIAN_EXE) {
    return existsSync(process.env.OBSIDIAN_EXE) ? process.env.OBSIDIAN_EXE : null;
  }
  for (const dir of installDirs()) {
    for (const exe of ["Obsidian.exe", "obsidian.exe", "obsidian"]) {
      const candidate = path.join(dir, exe);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function execCliOnce(cli: string, vaultName: string, args: string[], timeoutMs: number): Promise<CliResult> {
  const argv = [`vault=${vaultName}`, ...args];
  const payload = argv.join(" ");
  if (Buffer.byteLength(payload, "utf8") > CLI_ARG_LIMIT) {
    throw new Error(tr("CLI command exceeds the safe limit of {0} bytes", CLI_ARG_LIMIT));
  }
  try {
    const { stdout, stderr } = await execFileAsync(cli, argv, {
      timeout: timeoutMs,
      encoding: "utf8",
      windowsHide: true,
    });
    return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof e.code === "number" ? e.code : 1,
      stdout: String(e.stdout || "").trim(),
      stderr: String(e.stderr || e.message || "").trim(),
    };
  }
}

export async function runObsidianCli(
  vaultName: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<CliResult> {
  const cli = locateObsidianCli();
  if (!cli) throw new Error(tr("Obsidian.com not found"));
  let res = await execCliOnce(cli, vaultName, args, timeoutMs);
  if ((res.stdout + res.stderr).toLowerCase().includes("not found")) {
    await new Promise((r) => setTimeout(r, 1500));
    res = await execCliOnce(cli, vaultName, args, timeoutMs);
  }
  return res;
}
