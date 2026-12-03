import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function stateDir(): string {
  return process.env.OBSIDIAN_KIT_DATA_DIR ||
    path.join(process.env.LOCALAPPDATA || os.homedir(), "ObsidianKit");
}

interface Settings {
  vaults: Record<string, string>;
  defaultVault?: string;
  locale?: "auto" | "en" | "ru";
  obsidianDir?: string;
  companionVaults?: string[];
  workflows: {
    styling?: "preserve" | "rich";
    clippingLanguage?: string;
    clippingLayout?: "native" | "summary";
    clippingOutput?: "copy" | "replace";
    autoProfile?: boolean;
  };
}

export function readSettings(): Settings {
  const file = path.join(stateDir(), "config.json");
  if (!existsSync(file)) return { vaults: {}, workflows: {} };
  const fail = (field: string): never => { throw new Error("Invalid " + field + " in " + file); };
  const object = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
  const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!object(raw)) fail("settings");
  const { locale, vaults = {}, defaultVault, obsidianDir, companionVaults, workflows = {} } = raw;
  if (locale !== undefined && !["auto", "en", "ru"].includes(locale)) fail("locale");
  if (!object(vaults) || !object(workflows)) fail("vaults/workflows");
  if (companionVaults !== undefined && (!Array.isArray(companionVaults) || !companionVaults.length ||
      companionVaults.some(alias => typeof alias !== "string" || !Object.hasOwn(vaults, alias)) ||
      new Set(companionVaults).size !== companionVaults.length)) fail("companionVaults");
  const paths = new Set<string>();
  for (const [alias, root] of Object.entries(vaults)) {
    if (!/^[\p{L}\p{M}\p{N}_-]+$/u.test(alias) || alias !== alias.toLowerCase() ||
        alias === "obsidian" || typeof root !== "string" || !path.isAbsolute(root)) {
      throw new Error("Invalid vault alias or absolute path in " + file);
    }
    const key = process.platform === "win32" ? path.resolve(root).toLowerCase() : path.resolve(root);
    if (paths.has(key)) fail("duplicate vault path");
    paths.add(key);
  }
  if (defaultVault !== undefined && (typeof defaultVault !== "string" || !Object.hasOwn(vaults, defaultVault))) fail("defaultVault");
  if (obsidianDir !== undefined && (typeof obsidianDir !== "string" || !path.isAbsolute(obsidianDir))) fail("obsidianDir");
  const { styling, clippingLanguage, clippingLayout, clippingOutput, autoProfile } = workflows;
  if (styling !== undefined && !["preserve", "rich"].includes(styling)) fail("styling");
  if (clippingLanguage !== undefined && (typeof clippingLanguage !== "string" || !clippingLanguage.trim())) fail("clippingLanguage");
  if (clippingLayout !== undefined && !["native", "summary"].includes(clippingLayout)) fail("clippingLayout");
  if (clippingOutput !== undefined && !["copy", "replace"].includes(clippingOutput)) fail("clippingOutput");
  if (autoProfile !== undefined && typeof autoProfile !== "boolean") fail("autoProfile");
  return { locale, vaults, defaultVault, obsidianDir, companionVaults, workflows: { styling, clippingLanguage, clippingLayout, clippingOutput, autoProfile } };
}
