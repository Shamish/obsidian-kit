import { tr } from "../core/i18n";
import { existsSync } from "node:fs";
import { stepFence, type FenceState } from "../core/markdown";
import type {
  AutocompleteItem,
  AutocompleteProvider,
  AutocompleteSuggestions,
} from "@earendil-works/pi-tui";
import { formatDateYmd, resolveDailyNoteRel } from "../core/ops";
import { normalizeRelPath, readTextExact, vaultFile } from "../core/paths";
import { listVaults, defaultVault, vaultByToken, type VaultInfo } from "../core/vaults";
import { listRecentNotes, searchVault } from "../index/store";
import { getCompanionStatus } from "../server/bridge";

const MAX_MENTIONS_PER_MESSAGE = 5;
const MAX_MENTION_CHARS = 12_000;

function matchVaultByToken(token: string, cwd: string): { vault: VaultInfo; aliasForValue: string } | null {
  const low = token.toLowerCase();
  const vaults = Object.values(listVaults());
  if (!vaults.length) return null;

  if (low === "obsidian") {
    const def = defaultVault(cwd);
    if (!def) return null;
    return { vault: def, aliasForValue: def.alias };
  }

  const found = vaultByToken(low);
  if (!found) return null;
  return { vault: found, aliasForValue: found.alias };
}

function formatMentionValue(alias: string, target: string): string {
  const clean = target.replaceAll("\\", "/").replace(/^\/+/, "");
  return /\s/.test(clean) ? `@${alias}:"${clean}"` : `@${alias}:${clean}`;
}

async function queryVaultSuggestions(
  vault: VaultInfo,
  query: string,
  limit: number,
): Promise<Array<{ path: string; title: string }>> {
  const trimmed = query.trim().replace(/^"|"$/g, "");
  if (!trimmed) {
    return await listRecentNotes(vault, limit);
  }
  const res = await searchVault(vault, { text: trimmed, limit });
  return res.results;
}

export function createObsidianAutocompleteProvider(
  current: AutocompleteProvider,
  opts: { cwd: string },
): AutocompleteProvider {
  const triggerCharacters = [...new Set([...(current.triggerCharacters ?? []), "@", ":"])];

  return {
    triggerCharacters,
    shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
      return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
    },
    async getSuggestions(
      lines,
      cursorLine,
      cursorCol,
      options,
    ): Promise<AutocompleteSuggestions | null> {
      const line = lines[cursorLine] ?? "";
      const beforeCursor = line.slice(0, cursorCol);
      const match = /(?:^|[\s(\[{<"'])@([\p{L}\p{M}\p{N}_-]+):([^\s"]*)$/u.exec(beforeCursor);
      if (!match) {
        return await current.getSuggestions(lines, cursorLine, cursorCol, options);
      }

      const [, vaultToken, rawQuery] = match;
      const resolved = matchVaultByToken(vaultToken, opts.cwd);
      if (!resolved) {
        return await current.getSuggestions(lines, cursorLine, cursorCol, options);
      }

      if (options.signal.aborted) return null;

      const items: AutocompleteItem[] = [];
      const qLow = rawQuery.toLowerCase();
      if (!qLow || "active".startsWith(qLow)) {
        items.push({
          value: `@${resolved.aliasForValue}:active`,
          label: tr("active (active Obsidian note)"),
          description: `${resolved.vault.alias}:active`,
        });
      }
      if (!qLow || "daily".startsWith(qLow)) {
        items.push({
          value: `@${resolved.aliasForValue}:daily`,
          label: tr("daily (today’s daily note)"),
          description: `${resolved.vault.alias}:daily`,
        });
      }

      const hits = await queryVaultSuggestions(resolved.vault, rawQuery, 12);
      if (options.signal.aborted) return null;

      for (const hit of hits) {
        items.push({
          value: formatMentionValue(resolved.aliasForValue, hit.path),
          label: hit.title,
          description: `${resolved.vault.alias}:${hit.path}`,
        });
      }

      if (!items.length) return null;
      return {
        items,
        prefix: `@${vaultToken}:${rawQuery}`,
      };
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      if (prefix.startsWith("@") && prefix.includes(":")) {
        const line = lines[cursorLine] ?? "";
        const beforeCursor = line.slice(0, cursorCol);
        if (beforeCursor.endsWith(prefix)) {
          const afterCursor = line.slice(cursorCol);
          const inserted = `${item.value} `;
          const nextLine =
            beforeCursor.slice(0, beforeCursor.length - prefix.length) + inserted + afterCursor;
          const nextLines = [...lines];
          nextLines[cursorLine] = nextLine;
          return {
            lines: nextLines,
            cursorLine,
            cursorCol: beforeCursor.length - prefix.length + inserted.length,
          };
        }
      }
      return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
  };
}

function maskFencedCodeBlocks(text: string): { unmaskedRanges: Array<[number, number]> } {
  const ranges: Array<[number, number]> = [];
  const lines = text.split("\n");
  let offset = 0;
  let fence: FenceState = null;
  let segmentStart = 0;

  for (const line of lines) {
    const lineLen = line.length + 1;
    const step = stepFence(line.replace(/\r$/, ""), fence);
    fence = step.fence;
    if (step.isFenceLine) {
      if (fence) {
        if (offset > segmentStart) ranges.push([segmentStart, offset]);
      } else {
        segmentStart = offset + lineLen;
      }
    }
    offset += lineLen;
  }
  if (!fence && text.length > segmentStart) {
    ranges.push([segmentStart, text.length]);
  }
  return { unmaskedRanges: ranges };
}

async function resolveMentionTarget(
  vault: VaultInfo,
  target: string,
): Promise<{ rel: string; text: string } | null> {
  const low = target.toLowerCase();
  if (low === "active") {
    const status = await getCompanionStatus(vault.path).catch(() => null);
    if (!status?.activeFile) return null;
    const rel = normalizeRelPath(status.activeFile);
    const abs = vaultFile(vault.path, rel);
    if (!existsSync(abs)) return null;
    return { rel, text: await readTextExact(abs) };
  }

  if (low === "daily") {
    const rel = resolveDailyNoteRel(vault, formatDateYmd());
    const abs = vaultFile(vault.path, rel);
    if (!existsSync(abs)) return null;
    return { rel, text: await readTextExact(abs) };
  }

  try {
    const rel = normalizeRelPath(target);
    const abs = vaultFile(vault.path, rel);
    if (existsSync(abs)) {
      return { rel, text: await readTextExact(abs) };
    }
  } catch {
    // Fallback to title search if raw target is not a valid direct path.
  }

  const hits = await searchVault(vault, { text: target, limit: 3 });
  const exact = hits.results.find((r) => r.title.toLowerCase() === target.toLowerCase()) || hits.results[0];
  if (!exact) return null;
  const abs = vaultFile(vault.path, exact.path);
  if (!existsSync(abs)) return null;
  return { rel: exact.path, text: await readTextExact(abs) };
}

export async function expandObsidianMentions(
  text: string,
  cwd: string,
): Promise<{ text: string; expanded: string[] }> {
  if (!text.includes("@") || !text.includes(":")) {
    return { text, expanded: [] };
  }

  const { unmaskedRanges } = maskFencedCodeBlocks(text);
  const pattern = /(^|[\s(\[{<"'«])@([\p{L}\p{M}\p{N}_-]+):(?:"([^"\n]+)"|([^\s,;!?()\[\]<>]+))/gu;
  const candidates: Array<{ vault: VaultInfo; target: string }> = [];
  const seenKeys = new Set<string>();

  for (const [start, end] of unmaskedRanges) {
    const slice = text.slice(start, end);
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(slice)) !== null) {
      const vaultToken = m[2];
      const rawTarget = (m[3] || m[4] || "").trim();
      if (!rawTarget) continue;
      const matched = matchVaultByToken(vaultToken, cwd);
      if (!matched) continue;
      const key = `${matched.vault.alias.toLowerCase()}\0${rawTarget.toLowerCase()}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      candidates.push({ vault: matched.vault, target: rawTarget });
      if (candidates.length >= MAX_MENTIONS_PER_MESSAGE) break;
    }
    if (candidates.length >= MAX_MENTIONS_PER_MESSAGE) break;
  }

  if (!candidates.length) {
    return { text, expanded: [] };
  }

  const blocks: string[] = [];
  const expanded: string[] = [];
  const seenNotes = new Set<string>();

  for (const { vault, target } of candidates) {
    const resolved = await resolveMentionTarget(vault, target);
    if (!resolved) continue;
    const noteKey = `${vault.alias}\0${resolved.rel}`;
    if (seenNotes.has(noteKey)) continue;
    seenNotes.add(noteKey);

    const body =
      resolved.text.length > MAX_MENTION_CHARS
        ? tr("{0}\n…[truncated to {1} characters]", resolved.text.slice(0, MAX_MENTION_CHARS), MAX_MENTION_CHARS)
        : resolved.text;

    blocks.push(`--- [${vault.alias}] ${resolved.rel} ---\n${body}`);
    expanded.push(`${vault.alias}:${resolved.rel}`);
  }

  if (!blocks.length) {
    return { text, expanded: [] };
  }

  return {
    text: `${text.trimEnd()}\n\n<obsidian_context>\n${blocks.join("\n\n")}\n</obsidian_context>`,
    expanded,
  };
}

export async function completeObsidianCommandArgs(
  argumentPrefix: string,
  cwd: string,
): Promise<AutocompleteItem[] | null> {
  try {
    const vaults = Object.values(listVaults());
    if (!vaults.length) return null;

    const trimmedStart = argumentPrefix.trimStart();
    const spaceIdx = trimmedStart.indexOf(" ");

    if (spaceIdx < 0) {
      const low = trimmedStart.toLowerCase();
      const items: AutocompleteItem[] = [];
      for (const v of vaults) {
        if (!low || v.alias.toLowerCase().startsWith(low) || v.name.toLowerCase().startsWith(low)) {
          items.push({
            value: v.alias,
            label: `${v.alias} (${v.name})`,
            description: tr("vault"),
          });
        }
      }
      const defVault = defaultVault(cwd);
      if (!defVault) return items;
      const hits = await queryVaultSuggestions(defVault, trimmedStart, 10);
      for (const h of hits) {
        items.push({
          value: h.path,
          label: h.title,
          description: `${defVault.alias}:${h.path}`,
        });
      }
      return items.length ? items : null;
    }

    const firstToken = trimmedStart.slice(0, spaceIdx).trim();
    const matchedVault = vaultByToken(firstToken);
    const targetVault = matchedVault || defaultVault(cwd);
    if (!targetVault) return [];
    const query = matchedVault ? trimmedStart.slice(spaceIdx + 1) : trimmedStart;
    const hits = await queryVaultSuggestions(targetVault, query, 12);
    const items = hits.map((h) => ({
      value: matchedVault ? `${matchedVault.alias} ${h.path}` : h.path,
      label: h.title,
      description: `${targetVault.alias}:${h.path}`,
    }));
    return items.length ? items : null;
  } catch {
    return null;
  }
}
