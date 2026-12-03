import { tr } from "./i18n";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { readSettings, stateDir } from "./config";
export { tr } from "./i18n";
export { stateDir, readSettings } from "./config";
import os from "node:os";
import path from "node:path";
import { samePath, within } from "./paths";

export interface VaultInfo {
  alias: string;
  description?: string;
  task?: string;
  name: string;
  path: string;
}

const CACHE_TTL_MS = 60_000;
let cachedVaults: Record<string, VaultInfo> | null = null;
let cachedAt = 0;
let cachedConfig = "";

export function obsidianRegistryPath(): string {
  const override = process.env.OBSIDIAN_REGISTRY;
  if (override) return path.resolve(override);
  if (process.env.APPDATA) {
    return path.join(process.env.APPDATA, "obsidian", "obsidian.json");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "obsidian", "obsidian.json");
  }
  return path.join(os.homedir(), ".config", "obsidian", "obsidian.json");
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/--+/g, "-") || "vault"
  );
}

function discoverVaults(settings: ReturnType<typeof readSettings>): Record<string, VaultInfo> {
  const reserved = new Set(["obsidian", ...Object.keys(settings.vaults)]);
  const regPath = obsidianRegistryPath();
  let raw: { vaults?: Record<string, { path?: string; description?: string }> };
  try {
    raw = JSON.parse(readFileSync(regPath, "utf8")) as {
      vaults?: Record<string, { path?: string }>;
    };
  } catch {
    return {};
  }

  const found: Record<string, VaultInfo> = Object.create(null);
  for (const entry of Object.values(raw.vaults || {})) {
    if (!entry?.path) continue;
    const vaultPath = path.resolve(entry.path);
    if (!existsSync(vaultPath)) continue;
    const name = path.basename(vaultPath);
    if (Object.values(found).some(v => samePath(v.path, vaultPath))) continue;
    const configured = Object.entries(settings.vaults).find(([, root]) => samePath(root, vaultPath));
    const base = slugify(name);
    let alias = configured?.[0] ?? base;
    if (!configured) {
      let n = 2;
      while (reserved.has(alias) || Object.hasOwn(found, alias)) alias = base + "-" + n++;
    }
    const description = typeof entry.description === "string" ? entry.description.trim() : "";
    found[alias] = { alias, name, path: vaultPath, ...(description && { description }) };
  }
  const profileFile = path.join(stateDir(), "vault-profiles.sqlite");
  if (existsSync(profileFile)) {
    const db = openProfiles(profileFile);
    try {
      const query = db.prepare("SELECT description, task FROM profiles WHERE root = ?");
      for (const vault of Object.values(found)) {
        const row = query.get(vault.path);
        if (typeof row?.description === "string") vault.description = row.description;
        if (typeof row?.task === "string") vault.task = row.task;
      }
    } finally {
      db.close();
    }
  }
  return found;
}

function openProfiles(file: string) {
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("CREATE TABLE IF NOT EXISTS profiles (root TEXT PRIMARY KEY, description TEXT, task TEXT)");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function setVaultProfile(params: { vault: string; description?: string; task?: string }) {
  const { vault, description, task } = params;
  if (!vault.trim() || (description === undefined && task === undefined)) {
    throw new Error(tr("Provide a vault and a description or task."));
  }
  if (description?.trim() === "" || task?.trim() === "") throw new Error(tr("Profile values must contain text."));
  const target = resolveVault(vault);
  mkdirSync(stateDir(), { recursive: true });
  const db = openProfiles(path.join(stateDir(), "vault-profiles.sqlite"));
  try {
    db.prepare(`INSERT INTO profiles(root, description, task) VALUES (?, ?, ?)
      ON CONFLICT(root) DO UPDATE SET
        description = coalesce(excluded.description, profiles.description),
        task = coalesce(excluded.task, profiles.task)`).run(target.path, description?.trim() ?? null, task?.trim() ?? null);
  } finally {
    db.close();
  }
  invalidateVaultCache();
  return resolveVault(target.path);
}

export function invalidateVaultCache(): void {
  cachedVaults = null;
  cachedAt = 0;
}

export function listVaults(forceRefresh = false): Record<string, VaultInfo> {
  const now = Date.now();
  const settings = readSettings();
  const config = JSON.stringify([stateDir(), obsidianRegistryPath(), settings.vaults]);
  if (!forceRefresh && cachedVaults && cachedConfig === config && now - cachedAt < CACHE_TTL_MS) {
    return { ...cachedVaults };
  }
  cachedVaults = discoverVaults(settings);
  cachedConfig = config;
  cachedAt = now;
  return { ...cachedVaults };
}

function matchByPath(vaults: Record<string, VaultInfo>, probe: string): VaultInfo | null {
  let best: VaultInfo | null = null;
  let bestLen = -1;
  const resolvedProbe = path.resolve(probe);
  for (const info of Object.values(vaults)) {
    const root = path.resolve(info.path);
    if (within(root, resolvedProbe) && root.length > bestLen) {
      best = info;
      bestLen = root.length;
    }
  }
  return best;
}

export function vaultByToken(token: string): VaultInfo | null {
  const low = token.toLowerCase();
  const vaults = listVaults();
  if (Object.hasOwn(vaults, low)) return vaults[low];
  if (Object.hasOwn(readSettings().vaults, low)) return null;
  const matches = Object.values(vaults).filter(v => v.name.toLowerCase() === low);
  return matches.length === 1 ? matches[0] : null;
}

// null denotes conflicting workspace roots. Never fall back to a configured default.
export function defaultVault(cwd: string | null = process.cwd()): VaultInfo | null {
  if (cwd === null) return null;
  const vaults = listVaults();
  const byCwd = matchByPath(vaults, cwd);
  if (byCwd) return byCwd;
  const alias = readSettings().defaultVault;
  if (alias) return Object.hasOwn(vaults, alias) ? vaults[alias] : null;
  const entries = Object.values(vaults);
  return entries.length === 1 ? entries[0] : null;
}

export function resolveVault(vault?: string | null, cwd: string | null = process.cwd()): VaultInfo {
  const vaults = listVaults();
  const entries = Object.values(vaults);
  if (!entries.length) throw new Error(tr("No registered Obsidian vaults: ") + obsidianRegistryPath());
  if (!vault?.trim()) {
    const selected = defaultVault(cwd);
    if (selected) return selected;
    throw new Error(tr("Specify a vault: ") + Object.keys(vaults).join(", "));
  }

  const key = vault.trim();
  const named = vaultByToken(key);
  if (named) return named;

  if (/[\\/:]/.test(key)) {
    const byPath = matchByPath(vaults, key);
    if (byPath) return byPath;
  }

  const known = entries.map((v) => `${v.alias} (${v.name})`).join(", ");
  throw new Error(tr("Vault {0} not found. Available vaults: {1}", JSON.stringify(vault), known));
}
