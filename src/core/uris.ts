export function noteResourceUri(vaultAlias: string, relPath: string): string {
  const cleanVault = encodeURIComponent(vaultAlias);
  const cleanRel = relPath
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `obsidian://vault/${cleanVault}/${cleanRel}`;
}

export function vaultResourceUri(
  vaultAlias: string,
  suffix?: "active" | "daily",
): string {
  const cleanVault = encodeURIComponent(vaultAlias);
  return suffix
    ? `obsidian://vault/${cleanVault}/${suffix}`
    : `obsidian://vault/${cleanVault}`;
}

export function decodeTemplateVar(raw: string | string[] | undefined): string {
  if (raw === undefined) return "";
  const joined = Array.isArray(raw) ? raw.join("/") : raw;
  return joined
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join("/");
}
