import { tr } from "../core/i18n";
export function withoutDataviewJs(
  source: string,
  warnings: string[],
  keyword = "dataviewjs",
  prefix = "$=",
): string {
  const escape = (value: string) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return source
    .replace(
      new RegExp("(`{3,}|~{3,})[ \\t]*" + escape(keyword) + "\\b", "gi"),
      (_all, fence) => {
        warnings.push(tr("DataviewJS is disabled in previews. Open this block in Obsidian."));
        return `${fence}text`;
      },
    )
    .replace(
      new RegExp("`" + escape(prefix) + "([^`\\n]*)`", "g"),
      (_all, expression) => {
        warnings.push(tr("Inline DataviewJS is disabled in previews."));
        return "`JS: " + expression + "`";
      },
    );
}

/** Retain native block targets lost by MarkdownRenderer.render. Only the render copy changes. */
export function withBlockMarkers(source: string): string {
  let fence: { char: string; length: number } | undefined;
  let frontmatter = false,
    comment = false;
  return source
    .split("\n")
    .map((line, index) => {
      if (index === 0 && line.trim() === "---") {
        frontmatter = true;
        return line;
      }
      if (frontmatter) {
        if (line.trim() === "---") frontmatter = false;
        return line;
      }
      const content = line
        .replace(/^(?: {0,3}>[ \t]?)+/, "")
        .replace(/^\s*[-+*] /, "")
        .trimStart();
      const match = content.match(/^(`{3,}|~{3,})/);
      if (match) {
        if (!fence) fence = { char: match[1][0], length: match[1].length };
        else if (
          match[1][0] === fence.char &&
          match[1].length >= fence.length &&
          content.slice(match[1].length).trim() === ""
        )
          fence = undefined;
        return line;
      }
      if (fence) return line;
      const wasComment = comment;
      if ((line.match(/%%/g)?.length || 0) % 2) comment = !comment;
      if (wasComment || comment || /^(?: {4}|\t)/.test(line)) return line;
      const block = line.match(/(^|\s)\^([a-zA-Z0-9-]+)\s*$/);
      if (!block) return line;
      const before = line.slice(0, block.index);
      // A trailing marker in an unclosed code span is literal text, not a block id.
      let ticks = "";
      for (const token of before.matchAll(/`+/g)) {
        if (!ticks) ticks = token[0];
        else if (ticks === token[0]) ticks = "";
      }
      if (ticks) return line;
      return (
        before +
        `<span data-preview-block-marker="${block[2]}"></span> ` +
        line.slice(block.index)
      );
    })
    .join("\n");
}

export function retainBlockTargets(root: HTMLElement): void {
  for (const marker of root.querySelectorAll<HTMLElement>(
    "[data-preview-block-marker]",
  )) {
    const parent =
      marker.closest<HTMLElement>("p,li,blockquote") || marker.parentElement!;
    const standalone =
      parent.tagName === "P" &&
      !parent.textContent?.trim() &&
      parent.children.length === 1;
    const target = standalone
      ? parent.previousElementSibling || parent
      : parent;
    (target as HTMLElement).dataset.previewBlock =
      marker.dataset.previewBlockMarker;
    marker.remove();
    if (standalone && target !== parent) parent.remove();
  }
}

/** Native Reading View gives every block an el-* section; themes use these for line and table widths. */
export function wrapNativeSections(root: HTMLElement): void {
  for (const child of Array.from(root.children)) {
    if (child.hasAttribute("data-preview-section")) continue;
    const section = root.ownerDocument.createElement("div");
    section.dataset.previewSection = "";
    const code = child.matches('[class*="block-language-"]');
    section.className = `el-${code ? "pre" : child.tagName.toLowerCase()}`;
    if (child.matches("pre.frontmatter"))
      section.classList.add("mod-frontmatter", "mod-ui");
    child.replaceWith(section);
    section.append(child);
  }
}
