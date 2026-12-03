import { tr } from "./i18n";
import path from "node:path";
import { appendFile, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { MAX_MARKDOWN_BYTES, PreviewError } from "./protocol";

export const VAULT_EXTS = new Set([
  "md", "canvas", "base", "json", "css", "js", "txt", "csv", "html", "svg",
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "pdf",
  "mp3", "mp4", "webm", "ogg", "wav", "m4a", "mov",
  "zip", "docx", "xlsx", "pptx", "drawio", "bpmn", "puml",
]);

export function ensureExt(rel: string): string {
  const tail = rel.split("/").pop() || "";
  const dot = tail.lastIndexOf(".");
  if (dot > 0) {
    const ext = tail.slice(dot + 1).toLowerCase();
    if (VAULT_EXTS.has(ext)) return rel;
  }
  return `${rel}.md`;
}

export function normalizeRelPath(raw: string, label = "path"): string {
  if ((raw || "").includes("\0")) {
    throw new Error(tr("{0}: NUL characters are not allowed in paths", label));
  }
  const cleaned = (raw || "").replaceAll("\\", "/").trim().replace(/^\/+|\/+$/g, "");
  if (!cleaned) throw new Error(tr("{0}: empty path", label));
  if (/^[a-z]:/i.test(cleaned)) {
    throw new Error(tr("{0}: absolute drive paths are not allowed", label));
  }
  const parts = cleaned.split("/");
  if (parts.some((p) => p === "..")) {
    throw new Error(tr("{0}: use a vault-relative path without '..'", label));
  }
  return ensureExt(parts.filter((p) => p !== "." && p !== "").join("/"));
}

export function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32"
    ? ra.toLowerCase() === rb.toLowerCase()
    : ra === rb;
}

export function within(root: string, candidate: string): boolean {
  const r = process.platform === "win32" ? path.resolve(root).toLowerCase() : path.resolve(root);
  const c = process.platform === "win32" ? path.resolve(candidate).toLowerCase() : path.resolve(candidate);
  const relative = path.relative(r, c);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}

export function vaultFile(vaultRoot: string, relPath: string): string {
  const cleaned = (relPath || "").replaceAll("\\", "/").trim().replace(/^\/+|\/+$/g, "");
  if (!cleaned) return path.resolve(vaultRoot);
  const root = path.resolve(vaultRoot);
  const target = path.resolve(root, cleaned);
  if (!within(root, target)) {
    throw new Error(tr("Path {0} is outside the vault", JSON.stringify(relPath)));
  }
  return target;
}

export async function markdownPath(input: unknown): Promise<string> {
  if (
    typeof input === "string" &&
    process.platform === "win32" &&
    /^\/[a-z]:\//i.test(input)
  ) {
    input = input.slice(1);
  }
  if (typeof input !== "string" || input.includes("\0") || !path.isAbsolute(input)) {
    throw new PreviewError("INVALID_PATH", tr("Specify an absolute local file path."));
  }
  if (input.startsWith("\\\\") || input.startsWith("//")) {
    throw new PreviewError("REMOTE_PATH", tr("UNC network paths are not supported."));
  }
  if (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(input)) {
    throw new PreviewError("INVALID_PATH", tr("Specify a path with a drive letter."));
  }
  let resolved: string;
  try {
    resolved = await realpath(input);
  } catch {
    throw new PreviewError("NOT_FOUND", tr("The file was moved or could not be found."));
  }
  if (path.extname(resolved).toLowerCase() !== ".md") {
    throw new PreviewError("FILE_TYPE", tr("Only Markdown files (.md) are supported."));
  }
  const info = await stat(resolved);
  if (!info.isFile()) throw new PreviewError("FILE_TYPE", tr("The path points to a directory."));
  if (info.size > MAX_MARKDOWN_BYTES) {
    throw new PreviewError("TOO_LARGE", tr("This file exceeds 2 MB. Open it in Obsidian."));
  }
  return resolved;
}

export function obsidianPath(vaultRoot: string, absolute: string): string {
  return within(vaultRoot, absolute)
    ? path.relative(vaultRoot, absolute).replaceAll("\\", "/")
    : `file:${absolute.replaceAll("\\", "/")}`;
}

export function dominantNewline(text: string): "\r\n" | "\n" {
  let crlf = 0;
  let idx = 0;
  while ((idx = text.indexOf("\r\n", idx)) !== -1) {
    crlf++;
    idx += 2;
  }
  let lf = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") lf++;
  }
  return crlf > lf - crlf ? "\r\n" : "\n";
}

export function toNewline(text: string, nl: "\r\n" | "\n"): string {
  const flat = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  return nl === "\r\n" ? flat.replaceAll("\n", "\r\n") : flat;
}

export async function readTextExact(absPath: string): Promise<string> {
  return readFile(absPath, "utf8");
}

export async function writeTextPreservingNewline(
  absPath: string,
  content: string,
  mode: "create" | "overwrite" | "append",
): Promise<void> {
  await mkdir(path.dirname(absPath), { recursive: true });

  if (mode === "create") {
    try {
      await writeFile(absPath, content, { encoding: "utf8", flag: "wx" });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
        throw new Error(tr("File already exists: {0}", absPath));
      }
      throw err;
    }
  }

  let existing = "";
  let exists = false;
  try {
    existing = await readFile(absPath, "utf8");
    exists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  if (mode === "overwrite") {
    const nl = exists ? dominantNewline(existing) : dominantNewline(content);
    await writeFile(absPath, toNewline(content, nl), "utf8");
    return;
  }

  if (mode === "append") {
    const nl = exists && existing ? dominantNewline(existing) : dominantNewline(content);
    const separator = existing && !existing.endsWith("\n") && !existing.endsWith("\r") ? nl : "";
    await appendFile(absPath, separator + toNewline(content, nl), "utf8");
    return;
  }

  throw new Error(tr("Unknown write mode: {0}", mode));
}
