import { tr } from "./i18n";
export interface FileContext {
  vault: string;
  path: string;
  uri?: string;
  revision?: string;
}

export interface ReadingSelection {
  text: string;
  location: string;
}

const MAX_SELECTION_BYTES = 32 * 1024;

export function readSelection(root: HTMLElement, isSource: boolean): ReadingSelection | undefined {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  const text = isSource ? range.toString() : selection.toString();
  if (!text.trim()) return;

  let location = isSource ? tr("Source") : tr("Read");
  if (isSource) {
    const before = range.cloneRange();
    before.selectNodeContents(root);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().split("\n").length;
    const end = start + text.split("\n").length - 1;
    location = start === end ? tr("line {0}", start) : tr("lines {0}–{1}", start, end);
  } else {
    const anchor =
      range.startContainer.nodeType === 1
        ? (range.startContainer as Element)
        : range.startContainer.parentElement;
    const heading = [...root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")]
      .reverse()
      .find(
        (node) =>
          node.contains(anchor) ||
          Boolean(node.compareDocumentPosition(range.startContainer) & 4),
      );
    if (heading) {
      location = tr("section “{0}”", heading.dataset.heading || heading.textContent?.trim());
    }
  }
  return { text, location };
}

export function formatSelectionContext(
  file: FileContext,
  selection: ReadingSelection,
): string {
  if (!selection.text.trim()) {
    throw new Error(tr("Select some text first."));
  }
  if (new TextEncoder().encode(selection.text).length > MAX_SELECTION_BYTES) {
    throw new Error(tr("Selection exceeds 32 KB. Select a smaller excerpt."));
  }
  return [
    tr("Vault: {0}", file.vault),
    tr("Note: {0}", file.path),
    tr("Location: {0}", selection.location),
    file.revision ? tr("Revision: {0}", file.revision.slice(0, 12)) : "",
    "",
    selection.text,
  ]
    .filter((line, index) => line || index >= 4)
    .join("\n");
}

export function buildOpenAIContextDraft(
  file: FileContext,
  selection: ReadingSelection,
) {
  const text = formatSelectionContext(file, selection);
  return {
    role: "user" as const,
    content: [
      {
        type: "resource" as const,
        resource: {
          uri: file.uri || `obsidian://${file.vault}/${file.path}`,
          mimeType: "text/plain",
          text,
        },
      },
    ],
    _meta: { "openai/message": { target: "active" as const, send: false } },
  };
}
