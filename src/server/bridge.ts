import { tr } from "../core/i18n";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { samePath } from "../core/paths";
import {
  PreviewError,
  type ActiveNoteInfo,
  type Connection,
  type PreviewSnapshot,
} from "../core/protocol";
import { stateDir } from "../core/vaults";

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function findCompanionForVault(
  vaultPath: string,
): Promise<Connection | null> {
  const dir = path.join(stateDir(), "connections");
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return null;
  }

  for (const name of files) {
    if (!name.endsWith(".json")) continue;
    const full = path.join(dir, name);
    try {
      const stat = await lstat(full);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const conn = JSON.parse(await readFile(full, "utf8")) as Connection;
      if (
        !conn ||
        typeof conn.port !== "number" ||
        typeof conn.token !== "string" ||
        typeof conn.vaultPath !== "string"
      ) {
        continue;
      }
      if (!isAlive(conn.pid)) continue;
      if (conn.version !== 1) continue;
      if (!samePath(conn.vaultPath, vaultPath)) {
        continue;
      }
      const health = await companionRequest<{ ready?: boolean }>(
        conn,
        "/health",
        undefined,
        AbortSignal.timeout(1200),
      ).catch(() => null);
      if (health?.ready) return conn;
    } catch {
      // Ignore stale or malformed connection files.
    }
  }
  return null;
}

export async function companionRequest<T>(
  connection: Connection,
  endpoint: string,
  payload?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const isGet = payload === undefined;
  const response = await fetch(
    `http://127.0.0.1:${connection.port}${endpoint}`,
    {
      method: isGet ? "GET" : "POST",
      headers: {
        ...(isGet ? {} : { "Content-Type": "application/json" }),
        Authorization: `Bearer ${connection.token}`,
      },
      body: isGet ? undefined : JSON.stringify(payload),
      signal,
    },
  );
  const text = await response.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new PreviewError(
      "OBSIDIAN_UNAVAILABLE",
      tr("Invalid companion response ({0}).", response.status),
    );
  }
  if (!response.ok) {
    const err = data as { code?: string; error?: string; message?: string };
    throw new PreviewError(
      err.code || "OBSIDIAN_ERROR",
      err.error || err.message || tr("Companion error ({0}).", response.status),
    );
  }
  return data as T;
}

export async function getCompanionStatus(
  vaultPath: string,
): Promise<{ online: boolean; activeFile: string | null }> {
  const conn = await findCompanionForVault(vaultPath);
  if (!conn) return { online: false, activeFile: null };
  try {
    const res = await companionRequest<{ activeFile?: string | null }>(
      conn,
      "/active",
      undefined,
      AbortSignal.timeout(1500),
    );
    return { online: true, activeFile: res.activeFile ?? null };
  } catch {
    return { online: true, activeFile: null };
  }
}

export async function getCompanionHealth(vaultPath: string): Promise<boolean> {
  return (await findCompanionForVault(vaultPath)) !== null;
}

export async function getCompanionActive(
  vaultPath: string,
): Promise<ActiveNoteInfo | null> {
  const conn = await findCompanionForVault(vaultPath);
  if (!conn) return null;
  try {
    const res = await companionRequest<{ activeFile?: string | null }>(
      conn,
      "/active",
      undefined,
      AbortSignal.timeout(1500),
    );
    return { path: res.activeFile ?? null };
  } catch {
    return null;
  }
}

export async function renderWithCompanion(
  vaultPath: string,
  absFile: string,
  opts: { styleRevision?: string; width?: number; fresh?: boolean },
  signal?: AbortSignal,
): Promise<PreviewSnapshot | null> {
  const conn = await findCompanionForVault(vaultPath);
  if (!conn) return null;
  return await companionRequest<PreviewSnapshot>(
    conn,
    "/render",
    {
      path: absFile,
      styleRevision: opts.styleRevision,
      width: opts.width,
      fresh: opts.fresh,
    },
    signal,
  );
}

export async function openInCompanion(
  vaultPath: string,
  absFile: string,
  fragment?: string,
): Promise<boolean> {
  const conn = await findCompanionForVault(vaultPath);
  if (!conn) return false;
  await companionRequest(
    conn,
    "/open",
    { path: absFile, fragment },
    AbortSignal.timeout(3000),
  );
  return true;
}

export async function moveInCompanion(
  vaultPath: string,
  srcRelPath: string,
  dstRelPath: string,
  allowOverwrite = false,
): Promise<{ moved: string; destination: string; linksUpdated: boolean } | null> {
  const conn = await findCompanionForVault(vaultPath);
  if (!conn) return null;
  return await companionRequest<{
    moved: string;
    destination: string;
    linksUpdated: boolean;
  }>(
    conn,
    "/move",
    { path: srcRelPath, destination: dstRelPath, allowOverwrite },
    AbortSignal.timeout(8000),
  );
}
