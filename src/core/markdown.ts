import { tr } from "./i18n";
import { isMap, isScalar, parseDocument, stringify as yamlStringify } from "yaml";
import { dominantNewline, toNewline } from "./paths";

export interface FrontmatterParseResult {
  hasFrontmatter: boolean;
  frontmatter: Record<string, unknown>;
  rawYaml: string;
  body: string;
  bodyStartOffset: number;
}

export interface HeadingEntry {
  level: number;
  title: string;
  path: string;
  line: number; // 1-based line in body
}

export interface OutlineResult {
  headings: string[];
  headingEntries: HeadingEntry[];
  blocks: string[];
  frontmatterFields: string[];
}

export interface ParsedLink {
  rawTarget: string;
  target: string;
  anchor: string | null;
  isEmbed: boolean;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;
const BLOCK_ID_RE = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/;
const INLINE_TAG_RE = /(?:^|[\s(\[])#([\p{L}\p{N}_/-]+)/gu;
const WIKILINK_RE = /(!?)\[\[([^\]]+)\]\]/g;

export type FenceState = { char: string; length: number } | null;

export function stepFence(
  line: string,
  current: FenceState,
): { fence: FenceState; isFenceLine: boolean } {
  const m = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return { fence: current, isFenceLine: false };
  const char = m[1][0];
  const length = m[1].length;
  if (!current) {
    if (char === "`" && m[2].includes("`")) {
      return { fence: null, isFenceLine: false };
    }
    return { fence: { char, length }, isFenceLine: true };
  }
  if (char === current.char && length >= current.length && m[2].trim() === "") {
    return { fence: null, isFenceLine: true };
  }
  return { fence: current, isFenceLine: false };
}

function splitLinesKeepOffsets(text: string): { lines: string[]; offsets: number[] } {
  const lines: string[] = [];
  const offsets: number[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      offsets.push(start);
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length || text.length === 0) {
    offsets.push(start);
    lines.push(text.slice(start));
  }
  return { lines, offsets };
}

function stripLineEnding(line: string): string {
  return line.replace(/\r?\n$/, "");
}

export function parseFrontmatter(text: string): FrontmatterParseResult {
  const hasBom = text.startsWith("\uFEFF");
  const probe = hasBom ? text.slice(1) : text;
  if (!probe.startsWith("---")) {
    return { hasFrontmatter: false, frontmatter: {}, rawYaml: "", body: text, bodyStartOffset: 0 };
  }
  const { lines, offsets } = splitLinesKeepOffsets(text);
  const firstLine = stripLineEnding(lines[0]).replace(/^\uFEFF/, "").trim();
  if (firstLine !== "---") {
    return { hasFrontmatter: false, frontmatter: {}, rawYaml: "", body: text, bodyStartOffset: 0 };
  }
  let endLine = -1;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = stripLineEnding(lines[i]).trimEnd();
    if (trimmed === "---" || trimmed === "...") {
      endLine = i;
      break;
    }
  }
  if (endLine < 0) {
    return { hasFrontmatter: false, frontmatter: {}, rawYaml: "", body: text, bodyStartOffset: 0 };
  }

  const rawYaml = lines.slice(1, endLine).join("");
  const bodyStartOffset =
    endLine + 1 < offsets.length ? offsets[endLine + 1] : text.length;
  const body = text.slice(bodyStartOffset);

  let frontmatter: Record<string, unknown> = {};
  try {
    const doc = parseDocument(rawYaml);
    const js = doc.toJS({ mapAsMap: false });
    if (js && typeof js === "object" && !Array.isArray(js)) {
      frontmatter = js as Record<string, unknown>;
    }
  } catch {
    frontmatter = {};
  }

  return { hasFrontmatter: true, frontmatter, rawYaml, body, bodyStartOffset };
}

export function updateFrontmatterProps(
  text: string,
  ops: { set?: Record<string, unknown>; remove?: string[] },
): {
  text: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  removed: string[];
  notFound: string[];
} {
  const nl = dominantNewline(text);
  const parsed = parseFrontmatter(text);
  const before = { ...parsed.frontmatter };
  const doc = parsed.hasFrontmatter ? parseDocument(parsed.rawYaml) : parseDocument("");

  const contents = doc.contents;
  const empty = contents === null || (isScalar(contents) && contents.value === null);
  if (doc.errors.length > 0 || (!empty && !isMap(contents))) {
    throw new Error(tr("Frontmatter must be a valid YAML mapping."));
  }
  if (empty) doc.contents = null;

  const removed: string[] = [];
  const notFound: string[] = [];
  for (const key of ops.remove || []) {
    if (doc.has(key)) {
      doc.delete(key);
      removed.push(key);
    } else {
      notFound.push(key);
    }
  }

  const updates = Object.entries(ops.set || {}).filter(([, val]) => val !== undefined);
  if (removed.length === 0 && updates.length === 0) {
    return { text, before, after: before, removed, notFound };
  }
  for (const [key, val] of updates) {
    doc.set(key, doc.createNode(val));
  }

  const afterObj = doc.toJS({ mapAsMap: false });
  const after: Record<string, unknown> =
    afterObj && typeof afterObj === "object" && !Array.isArray(afterObj)
      ? (afterObj as Record<string, unknown>)
      : {};

  if (!parsed.hasFrontmatter && Object.keys(after).length === 0) {
    return { text, before, after, removed, notFound };
  }

  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  let nextText: string;
  if (Object.keys(after).length === 0) {
    nextText = parsed.body.replace(/^(?:\r?\n)+/, "");
  } else {
    const serialized = doc.toString({ lineWidth: 0 }).replace(/\r?\n$/, "");
    const fmBlock = `---${nl}${toNewline(serialized, nl)}${nl}---`;
    if (parsed.hasFrontmatter) {
      const sep = parsed.body.startsWith("\n") || parsed.body.startsWith("\r\n") || parsed.body === "" ? "" : nl;
      nextText = `${fmBlock}${nl}${sep}${parsed.body}`;
    } else {
      const cleanBody = parsed.body.slice(bom.length).replace(/^(?:\r?\n)+/, "");
      nextText = cleanBody ? `${fmBlock}${nl}${nl}${cleanBody}` : `${fmBlock}${nl}`;
    }
  }

  return { text: bom + nextText, before, after, removed, notFound };
}

export function collectTags(frontmatter: Record<string, unknown>, body: string): string[] {
  const seen = new Set<string>();
  const add = (val: unknown) => {
    if (typeof val === "string") {
      const clean = val.trim().replace(/^#/, "");
      if (clean && !seen.has(clean)) seen.add(clean);
    } else if (Array.isArray(val)) {
      for (const item of val) add(item);
    }
  };

  add(frontmatter.tags);
  add(frontmatter.tag);

  let fence: FenceState = null;
  for (const rawLine of body.split(/\r?\n/)) {
    const step = stepFence(rawLine, fence);
    fence = step.fence;
    if (step.isFenceLine || fence) continue;
    const withoutCode = stripInlineCode(rawLine);
    for (const m of withoutCode.matchAll(INLINE_TAG_RE)) {
      const tag = m[1];
      if (!tag.replace(/[0-9/]/g, "")) continue;
      add(tag);
    }
  }

  return [...seen];
}

function stripInlineCode(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      out += line[i++];
      continue;
    }
    let tickLen = 0;
    while (i + tickLen < line.length && line[i + tickLen] === "`") tickLen++;
    let closePos = -1;
    let j = i + tickLen;
    while (j < line.length) {
      if (line[j] !== "`") {
        j++;
        continue;
      }
      let run = 0;
      while (j + run < line.length && line[j + run] === "`") run++;
      if (run === tickLen) {
        closePos = j + run;
        break;
      }
      j += run;
    }
    if (closePos >= 0) {
      i = closePos;
    } else {
      out += line.slice(i, i + tickLen);
      i += tickLen;
    }
  }
  return out;
}

function hasUnclosedInlineCode(before: string): boolean {
  return stripInlineCode(before).includes("`");
}

export function extractOutline(text: string): OutlineResult {
  const parsed = parseFrontmatter(text);
  const headings: string[] = [];
  const headingEntries: HeadingEntry[] = [];
  const blocks: string[] = [];
  const stack: Array<{ level: number; title: string }> = [];
  let fence: FenceState = null;

  const lines = parsed.body.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const step = stepFence(line, fence);
    fence = step.fence;
    if (step.isFenceLine || fence) continue;

    const h = HEADING_RE.exec(line);
    if (h) {
      const level = h[1].length;
      const title = h[2].trim();
      while (stack.length && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      stack.push({ level, title });
      const hPath = stack.map((s) => s.title).join("::");
      headings.push(hPath);
      headingEntries.push({ level, title, path: hPath, line: idx + 1 });
      continue;
    }

    const trimmedEnd = line.trimEnd();
    const b = BLOCK_ID_RE.exec(trimmedEnd);
    if (b) {
      const before = trimmedEnd.slice(0, b.index);
      if (!hasUnclosedInlineCode(before)) blocks.push(b[1]);
    }
  }

  return {
    headings,
    headingEntries,
    blocks,
    frontmatterFields: Object.keys(parsed.frontmatter).sort(),
  };
}

export function canonicalAnchor(heading: string): string {
  return heading
    .trim()
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function extractLinksFromLine(rawLine: string, out: ParsedLink[]): void {
  const cleanLine = stripInlineCode(rawLine);
  for (const m of cleanLine.matchAll(WIKILINK_RE)) {
    const isEmbed = m[1] === "!";
    const inner = m[2].trim();
    if (!inner) continue;
    // Inside markdown tables, escaped pipes `\|` separate alias
    const withoutAlias = inner.split(/\\?\|/)[0].trim();
    const hashIdx = withoutAlias.indexOf("#");
    const rawTarget = (hashIdx >= 0 ? withoutAlias.slice(0, hashIdx) : withoutAlias).trim();
    const anchor = hashIdx >= 0 ? withoutAlias.slice(hashIdx + 1).trim() || null : null;
    if (!rawTarget && !anchor) continue;
    out.push({
      rawTarget: withoutAlias,
      target: rawTarget,
      anchor,
      isEmbed,
    });
  }
}

function collectFrontmatterLinks(value: unknown, out: ParsedLink[]): void {
  if (typeof value === "string") {
    for (const line of value.split(/\r?\n/)) {
      extractLinksFromLine(line, out);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectFrontmatterLinks(item, out);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectFrontmatterLinks(v, out);
    }
  }
}

export function extractLinks(text: string, parsed = parseFrontmatter(text)): ParsedLink[] {
  const out: ParsedLink[] = [];
  if (parsed.hasFrontmatter) {
    collectFrontmatterLinks(parsed.frontmatter, out);
  }
  let fence: FenceState = null;

  for (const rawLine of parsed.body.split(/\r?\n/)) {
    const step = stepFence(rawLine, fence);
    fence = step.fence;
    if (step.isFenceLine || fence) continue;
    extractLinksFromLine(rawLine, out);
  }
  return out;
}

function parseHeadingTarget(target: string): string[] {
  const t = target.trim();
  if (t.startsWith("[")) {
    try {
      const arr = JSON.parse(t);
      if (Array.isArray(arr) && arr.every((x) => typeof x === "string")) {
        return arr.map((x) => x.trim()).filter(Boolean);
      }
    } catch {
      /* fallback to :: split */
    }
  }
  return t.split("::").map((x) => x.trim()).filter(Boolean);
}

interface HeadingRange {
  markerStart: number; // byte offset of "# Heading"
  markerEnd: number;   // byte offset right after "# Heading" line (before newline)
  contentStart: number;
  contentEnd: number;  // byte offset of end of section
  level: number;
  title: string;
}

interface Section extends HeadingRange {
  parent?: Section
}

function sectionsOf(text: string): Section[] {
  const { bodyStartOffset } = parseFrontmatter(text);
  const { lines, offsets } = splitLinesKeepOffsets(text);
  const sections: Section[] = [];
  const stack: Section[] = [];
  let fence: FenceState = null;
  for (let i = 0; i < lines.length; i++) {
    if (offsets[i] < bodyStartOffset) continue;
    const raw = stripLineEnding(lines[i]);
    const step = stepFence(raw, fence);
    fence = step.fence;
    if (step.isFenceLine || fence) continue;
    const match = HEADING_RE.exec(raw);
    if (!match) continue;
    const level = match[1].length;
    while (stack.length && stack[stack.length - 1].level >= level) {
      stack.pop()!.contentEnd = offsets[i];
    }
    const section = {
      level, title: match[2].trim(), parent: stack.at(-1),
      markerStart: offsets[i], markerEnd: offsets[i] + raw.length,
      contentStart: offsets[i] + lines[i].length, contentEnd: text.length,
    };
    sections.push(section);
    stack.push(section);
  }
  return sections;
}

function matchesHeading(section: Section, path: string[]): boolean {
  let current: Section | undefined = section;
  for (let i = path.length - 1; i >= 0; i--) {
    if (!current || current.title !== path[i]) return false;
    current = current.parent;
  }
  return path.length > 0;
}

function findHeadingRange(text: string, target: string): HeadingRange | null {
  const path = parseHeadingTarget(target);
  return sectionsOf(text).find(section => matchesHeading(section, path)) ?? null;
}

export const sectionPositions = ["before", "after", "first_child", "last_child"] as const;
export type SectionPosition = typeof sectionPositions[number];
export type SectionOperation = "insert_section" | "move_section" | "swap_sections";

export function patchSection(text: string, operation: SectionOperation, args: {
  target: string; position?: SectionPosition; destination?: string; other?: string;
  title?: string; content?: string;
}): string {
  const sections = sectionsOf(text);
  function resolve(target?: string): Section {
    const path = parseHeadingTarget(target ?? "");
    const matches = sections.filter(section => matchesHeading(section, path));
    if (matches.length !== 1) throw new Error(tr("Expected one heading for \"{0}\", found {1}", target ?? "", matches.length));
    return matches[0];
  }
  const target = resolve(args.target);
  const nl = dominantNewline(text);
  const endsWithNewline = text.endsWith("\n");
  // Keep the final line ending at its original location, including at EOF.
  const end = (s: Section) => s.contentEnd - (text.slice(s.markerStart, s.contentEnd).match(/\r?\n$/)?.[0].length ?? 0);
  const body = (s: Section) => text.slice(s.markerStart, end(s));
  function atLevel(section: Section, level: number): string {
    let chunk = body(section);
    const delta = level - section.level;
    if (!delta) return chunk;
    const descendants = sections.filter(s => s.markerStart >= section.markerStart && s.markerStart < section.contentEnd);
    for (const s of descendants.reverse()) {
      if (s.level + delta > 6) throw new Error(tr("Descendant heading level exceeds six"));
      const i = s.markerStart - section.markerStart;
      chunk = chunk.slice(0, i) + "#".repeat(s.level + delta) + chunk.slice(i + s.level);
    }
    return chunk;
  }
  if (operation === "swap_sections") {
    const other = resolve(args.other);
    if (target === other || target.parent !== other.parent) {
      throw new Error(tr("Swap requires distinct sibling headings"));
    }
    const [a, b] = target.markerStart < other.markerStart ? [target, other] : [other, target];
    return text.slice(0, a.markerStart) + atLevel(b, a.level) + text.slice(end(a), b.markerStart) + atLevel(a, b.level) + text.slice(end(b));
  }

  const anchor = operation === "move_section" ? resolve(args.destination) : target;
  const pos = args.position;
  if (!pos || !sectionPositions.includes(pos)) throw new Error(tr("A section position is required"));
  const child = pos === "first_child" || pos === "last_child";
  const children = child ? sections.filter(s => s.parent === anchor) : [];
  const neighbor = pos === "first_child" ? children[0] : children.at(-1);
  const level = child ? neighbor?.level ?? anchor.level + 1 : anchor.level;
  let offset = pos === "before" ? anchor.markerStart : pos === "first_child" && neighbor ? neighbor.markerStart : anchor.contentEnd;
  let chunk: string;
  if (level > 6) throw new Error(tr("Heading level exceeds six"));
  if (operation === "insert_section") {
    if (!args.title?.trim() || /[\r\n]/.test(args.title)) throw new Error(tr("A single-line section title is required"));
    chunk = "#".repeat(level) + " " + args.title.trim();
    if (args.content) chunk += nl + toNewline(args.content, nl);
    if (sectionsOf(chunk).slice(1).some(s => s.level <= level)) throw new Error(tr("Body headings must be descendants of the inserted heading"));
  } else {
    if (anchor.markerStart >= target.markerStart && anchor.markerStart < target.contentEnd) throw new Error(tr("Destination lies inside source section"));
    if ((offset === target.markerStart || offset === target.contentEnd) && level === target.level) return text;
    chunk = atLevel(target, level);
    if (offset >= target.contentEnd) offset -= target.contentEnd - target.markerStart;
    text = text.slice(0, target.markerStart) + text.slice(target.contentEnd);
  }
  const before = text.slice(0, offset);
  const after = text.slice(offset);
  const prefix = before && !before.endsWith("\n") ? nl : "";
  const suffix = after || endsWithNewline ? nl : "";
  const result = before + prefix + chunk + suffix + after;
  if (operation === "move_section" && !endsWithNewline && after) return result.replace(/\r?\n$/, "");
  return result;
}

interface BlockRange {
  start: number;
  end: number;
  idStart: number;
  idEnd: number;
}

function findBlockRange(text: string, blockId: string): BlockRange | null {
  const wanted = blockId.replace(/^\^/, "").trim();
  const parsed = parseFrontmatter(text);
  const { lines, offsets } = splitLinesKeepOffsets(text);
  const startLineIdx = lines.findIndex((_, i) => offsets[i] >= parsed.bodyStartOffset);
  if (startLineIdx < 0) return null;

  let fence: FenceState = null;
  const fenceLines = new Set<number>();
  for (let i = startLineIdx; i < lines.length; i++) {
    const raw = stripLineEnding(lines[i]);
    const step = stepFence(raw, fence);
    fence = step.fence;
    if (step.isFenceLine || fence) {
      fenceLines.add(i);
      continue;
    }
    const trimmedEnd = raw.trimEnd();
    const m = BLOCK_ID_RE.exec(trimmedEnd);
    if (!m || m[1] !== wanted) continue;
    const before = trimmedEnd.slice(0, m.index);
    if (hasUnclosedInlineCode(before)) continue;
    let first = i;
    while (
      first > startLineIdx &&
      stripLineEnding(lines[first - 1]).trim() !== "" &&
      !fenceLines.has(first - 1) &&
      !HEADING_RE.test(stripLineEnding(lines[first - 1]))
    ) {
      first--;
    }
    const idPos = raw.lastIndexOf(`^${wanted}`);
    const idStart = offsets[i] + idPos;
    const idEnd = idStart + wanted.length + 1;
    return {
      start: offsets[first],
      end: offsets[i] + trimmedEnd.length,
      idStart,
      idEnd,
    };
  }
  return null;
}

export function sliceSection(
  text: string,
  sectionType: "heading" | "block" | "frontmatter",
  target: string,
): unknown {
  if (sectionType === "frontmatter") {
    const parsed = parseFrontmatter(text);
    return Object.prototype.hasOwnProperty.call(parsed.frontmatter, target)
      ? parsed.frontmatter[target]
      : null;
  }
  if (sectionType === "heading") {
    const range = findHeadingRange(text, target);
    if (!range) return null;
    return text.slice(range.contentStart, range.contentEnd).replace(/^\r?\n+|\r?\n+$/g, "");
  }
  if (sectionType === "block") {
    const range = findBlockRange(text, target);
    if (!range) return null;
    return text.slice(range.start, range.end).trim();
  }
  return null;
}

export interface PatchOptions {
  targetType: "heading" | "block" | "frontmatter";
  target: string;
  operation: "replace" | "prepend" | "append";
  content: string;
  contentType?: string;
  createTargetIfMissing?: boolean;
  rejectIfContentPreexists?: boolean;
  targetScope?: "content" | "marker" | "markerAndContent";
}

export function patchMarkdown(text: string, opts: PatchOptions): string {
  const nl = dominantNewline(text);
  const scope = opts.targetScope || "content";

  if (opts.targetType === "frontmatter") {
    let val: unknown = opts.content;
    if (opts.contentType === "application/json") {
      val = JSON.parse(opts.content);
    }

    const parsed = parseFrontmatter(text);
    const exists = Object.prototype.hasOwnProperty.call(parsed.frontmatter, opts.target);

    if (scope === "marker") {
      if (!exists) throw new Error(tr("Frontmatter key {0} not found", JSON.stringify(opts.target)));
      const oldVal = parsed.frontmatter[opts.target];
      const newKey = String(val).trim();
      if (!newKey) {
        throw new Error(tr("The new frontmatter key cannot be empty"));
      }
      return updateFrontmatterProps(text, {
        remove: [opts.target],
        set: { [newKey]: oldVal },
      }).text;
    }

    if (!exists && !opts.createTargetIfMissing) {
      throw new Error(tr("Frontmatter key {0} not found", JSON.stringify(opts.target)));
    }

    const current = parsed.frontmatter[opts.target];
    let nextVal: unknown = val;
    if (opts.operation !== "replace" && exists) {
      if (Array.isArray(current)) {
        const items = Array.isArray(val) ? val : [val];
        if (opts.rejectIfContentPreexists && items.some((x) => current.includes(x))) {
          throw new Error(tr("content already exists at target"));
        }
        nextVal = opts.operation === "prepend" ? [...items, ...current] : [...current, ...items];
      } else if (typeof current === "string") {
        const str = String(val);
        if (opts.rejectIfContentPreexists && current.includes(str)) {
          throw new Error(tr("content already exists at target"));
        }
        nextVal = opts.operation === "prepend" ? str + current : current + str;
      }
    } else if (opts.rejectIfContentPreexists && exists && JSON.stringify(current) === JSON.stringify(val)) {
      throw new Error(tr("content already exists at target"));
    }

    return updateFrontmatterProps(text, { set: { [opts.target]: nextVal } }).text;
  }

  if (opts.targetType === "heading") {
    let range = findHeadingRange(text, opts.target);
    if (!range) {
      if (!opts.createTargetIfMissing) {
        throw new Error(tr("target not found in document: {0}", opts.target));
      }
      const parts = parseHeadingTarget(opts.target);
      if (!parts.length) {
        throw new Error(tr("Heading target cannot be empty"));
      }
      const leaf = parts[parts.length - 1];
      const level = Math.min(6, Math.max(1, parts.length));
      const headingLine = `${"#".repeat(level)} ${leaf}`;
      const bodyInsert = toNewline(opts.content, nl).replace(/^(?:\r?\n)+/, "");
      const sep = text && !text.endsWith("\n") && !text.endsWith("\r") ? `${nl}${nl}` : text.endsWith(`${nl}${nl}`) ? "" : text ? nl : "";
      return `${text}${sep}${headingLine}${nl}${bodyInsert}${bodyInsert.endsWith(nl) ? "" : nl}`;
    }

    const payload = toNewline(opts.content, nl);
    if (scope === "marker") {
      const prefix = "#".repeat(range.level) + " ";
      return text.slice(0, range.markerStart) + prefix + payload.trim() + text.slice(range.markerEnd);
    }

    const start = scope === "markerAndContent" ? range.markerStart : range.contentStart;
    const end = range.contentEnd;
    const current = text.slice(start, end);

    if (opts.rejectIfContentPreexists && payload.trim() && current.includes(payload.trim())) {
      throw new Error(tr("content already exists at target"));
    }

    let replacement: string;
    if (opts.operation === "replace") {
      replacement = payload.endsWith(nl) || end === text.length ? payload : payload + nl;
    } else if (opts.operation === "prepend") {
      const cleanPayload = payload.endsWith(nl) ? payload : payload + nl;
      const trimmedCurrent = current.replace(/^(?:\r?\n)+/, "");
      replacement = trimmedCurrent ? `${cleanPayload}${trimmedCurrent}` : cleanPayload;
    } else {
      // append: ensure no word-gluing even if the file lacks a trailing newline
      const trimmedCurrent = current.replace(/(?:\r?\n)+$/, "");
      const cleanPayload = payload.replace(/^(?:\r?\n)+/, "");
      if (!trimmedCurrent) {
        replacement = cleanPayload.endsWith(nl) ? cleanPayload : cleanPayload + nl;
      } else {
        const trailing = current.endsWith(nl) || end < text.length ? nl : "";
        replacement = `${trimmedCurrent}${nl}${cleanPayload}${cleanPayload.endsWith(nl) ? "" : trailing}`;
      }
    }

    const separator = scope === "content" && start === range.markerEnd && replacement ? nl : "";
    return text.slice(0, start) + separator + replacement + text.slice(end);
  }

  if (opts.targetType === "block") {
    const range = findBlockRange(text, opts.target);
    if (!range) throw new Error(tr("block ^{0} not found", opts.target.replace(/^\^/, "")));
    const payload = toNewline(opts.content, nl);
    if (scope === "marker") {
      const cleanId = payload.trim().replace(/^\^/, "");
      return text.slice(0, range.idStart) + `^${cleanId}` + text.slice(range.idEnd);
    }
    const current = text.slice(range.start, range.end);
    if (opts.rejectIfContentPreexists && payload.trim() && current.includes(payload.trim())) {
      throw new Error(tr("content already exists at target"));
    }
    const id = text.slice(range.idStart, range.idEnd);
    let replacement: string;
    if (opts.operation === "replace") {
      if (scope === "markerAndContent") {
        replacement = payload;
      } else {
        const trimmed = payload.trimEnd();
        const escapedId = id.replace("^", "\\^");
        replacement = new RegExp(`(?:^|\\s)${escapedId}$`).test(trimmed)
          ? payload
          : trimmed
            ? `${trimmed} ${id}`
            : id;
      }
    } else if (opts.operation === "prepend") {
      replacement = `${payload}${nl}${current}`;
    } else {
      const withoutId = text.slice(range.start, range.idStart).trimEnd();
      const piece = payload.trim();
      replacement = withoutId
        ? piece
          ? `${withoutId} ${piece} ${id}`
          : `${withoutId} ${id}`
        : `${piece} ${id}`;
    }
    return text.slice(0, range.start) + replacement + text.slice(range.end);
  }

  throw new Error(tr("Unsupported targetType: {0}", opts.targetType));
}

export function serializeFrontmatter(obj: Record<string, unknown>): string {
  return yamlStringify(obj, { lineWidth: 0 }).trimEnd();
}
