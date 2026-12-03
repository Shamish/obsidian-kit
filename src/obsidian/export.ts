import { tr } from "../core/i18n";
/** Whether an exported snapshot needs Obsidian to recalculate its geometry. */
export function requiresNativeLayout(root: ParentNode): boolean {
  // Obsidian 1.15's Pele chooses a diagram layout for the available width.
  // The exported SVG cannot run its native resize handler inside the viewer.
  return !!root.querySelector(".bases-view, .mermaid svg.pele");
}

/** Keep native block embeds intact when the exported DOM is parsed as HTML again. */
export function normalizeEmbedMarkup(
  source: HTMLElement,
  clone: HTMLElement,
): void {
  const originals = [
    ...source.querySelectorAll<HTMLElement>(".internal-embed"),
  ];
  const copies = [...clone.querySelectorAll<HTMLElement>(".internal-embed")];
  for (const [index, embed] of copies.entries()) {
    if (
      embed.tagName !== "SPAN" ||
      !embed.querySelector("div,p,blockquote,pre,table,ul,ol,h1,h2,h3,h4,h5,h6")
    )
      continue;
    // Native processors insert block nodes into a span inside a paragraph. HTML
    // parsing closes that paragraph early and moves the children out of the embed.
    // Only the export copy changes; native components retain their original nodes.
    const paragraph = embed.closest("p");
    const originalParagraph = originals[index]?.closest("p");
    if (paragraph) {
      const replacement = replaceTag(paragraph);
      if (originalParagraph) {
        const style =
          source.ownerDocument.defaultView?.getComputedStyle(originalParagraph);
        if (style) replacement.style.margin = style.margin;
      }
    }
    replaceTag(embed);
  }
}

function replaceTag(element: HTMLElement): HTMLDivElement {
  const replacement = element.ownerDocument.createElement("div");
  for (const attr of element.attributes)
    replacement.setAttribute(attr.name, attr.value);
  replacement.append(...element.childNodes);
  element.replaceWith(replacement);
  return replacement;
}

/** Restore only file identities that can be established without guessing. */
export function prepareBasesExport(
  clone: HTMLElement,
  vaultFiles: () => readonly {
    path: string;
    name: string;
    basename: string;
    extension: string;
  }[],
): { files: Map<HTMLAnchorElement, string>; warnings: string[] } {
  const files = new Map<HTMLAnchorElement, string>();
  const warnings: string[] = [];
  const views = clone.querySelectorAll<HTMLElement>(
    '.bases-view[data-view-type="cards"]',
  );
  if (!views.length) return { files, warnings };
  const titles: { element: HTMLElement; label: string; key: string }[] = [];
  for (const view of views) {
    // Native Cards keeps an invisible measurement template alongside real rows.
    for (const template of view.querySelectorAll<HTMLElement>(
      ".bases-cards-group,.bases-group-heading",
    ))
      if (template.style.opacity === "0") template.remove();
    const cards = view.querySelectorAll<HTMLElement>(".bases-cards-item");
    const countText =
      view
        .closest(".bases-embed")
        ?.querySelector(".bases-toolbar-result-count .text-button-label")
        ?.textContent || "";
    const numbers = countText.match(/[0-9]+(?:[,.\s\u00a0][0-9]{3})*/g);
    const expected =
      numbers?.length === 1 ? Number(numbers[0].replace(/\D/g, "")) : undefined;
    if (expected === undefined)
      warnings.push(tr("Could not verify the Bases card count. Check the full view in Obsidian."));
    else if (expected !== cards.length)
      warnings.push(
        tr("Exported {0} of {1} Bases cards. Open Obsidian for the full view.", cards.length, expected),
      );
    for (const card of cards) {
      const title = card.querySelector<HTMLElement>(
        '[data-property="file.name"] .bases-cards-line',
      );
      if (!title || title.querySelector("a")) continue;
      const label = title.textContent?.trim() || "";
      titles.push({ element: title, label, key: label.normalize("NFC") });
    }
  }
  if (!titles.length) return { files, warnings };
  const wanted = new Set(titles.map((title) => title.key));
  // Scan every candidate to preserve ambiguity checks, but retain only names
  // present in these cards. Large vaults must not allocate an index per export.
  const names = new Map<string, string | null>();
  for (const file of vaultFiles()) {
    // Bases hides the suffix only for Markdown. A matching cover is not a note.
    const key = (file.extension === "md" ? file.basename : file.name).normalize(
      "NFC",
    );
    if (!wanted.has(key)) continue;
    const previous = names.get(key);
    if (previous === undefined) names.set(key, file.path);
    else if (previous !== file.path) names.set(key, null);
  }
  for (const { element, label, key } of titles) {
    const target = names.get(key);
    const link = clone.ownerDocument.createElement("a");
    link.className = "internal-link";
    link.setAttribute("href", target || "#");
    link.append(...element.childNodes);
    element.append(link);
    if (target) files.set(link, target);
    else
      link.dataset.previewUnavailable = tr("Could not uniquely identify “{0}”. Open the view in Obsidian.", label);
  }
  return { files, warnings };
}
