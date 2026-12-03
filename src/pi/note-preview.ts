import { tr } from "../core/i18n";
import { stripVTControlCharacters } from "node:util";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { stepFence, type FenceState } from "../core/markdown";

function formatObsidianSyntax(source: string): string[] {
  let fence: FenceState = null;
  let fenceQuoteDepth = 0;
  return source.split("\n").map((line) => {
    // A quote can contain a callout header or a fenced code block of its own.
    const quotePrefix = /^(?: {0,3}>[ \t]?)+/.exec(line)?.[0] ?? "";
    const quoteDepth = quotePrefix.match(/>/g)?.length ?? 0;
    const content = line.slice(quotePrefix.length);
    if (fence && quoteDepth > fenceQuoteDepth) return line;
    if (fence && quoteDepth < fenceQuoteDepth) fence = null;
    const step = stepFence(content, fence);
    fence = step.fence;
    if (fence) fenceQuoteDepth = quoteDepth;
    if (step.isFenceLine || fence || /^(?: {4}|\t)/.test(content)) return line;

    let text = content.replace(
      /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|\\[\\[!]|(!?)\[\[([^\]]+)\]\]/g,
      (match, _ticks, embed, inner: string | undefined) => {
        if (!inner) return match;
        const [target, ...alias] = inner.split(/\\?\|/);
        const label = alias.join("|").trim() || target.trim();
        if (!label) return match;
        const escaped = label.replace(/[\\`*_{}\[\]()<>!|~&]/g, "\\$&");
        return "**" + (embed ? tr("Attachment — ") : "") + escaped + "**";
      },
    );
    if (quotePrefix) {
      text = text.replace(/^\[!([\w-]+)\][+-]?\s*(.*)$/, (_match, kind, title) =>
        `**${title || kind}**  `,
      );
    }
    return quotePrefix + text;
  });
}

export class NotePreview {
  private readonly markdownTheme = this.createMarkdownTheme();
  private readonly markdown = new Markdown("", 0, 0, this.markdownTheme);
  private sourceLines: string[] = [];
  private previewLines: string[] = [];

  private createMarkdownTheme(): ReturnType<typeof getMarkdownTheme> {
    const theme = getMarkdownTheme();
    return {
      ...theme,
      // Pi passes the generated level 3–6 marker as a separate styled span.
      heading: (text) => /^#{3,6} $/.test(stripVTControlCharacters(text))
        ? ""
        : theme.heading(text),
      codeBlockBorder: (text) => {
        const language = text.replace(/^```/, "").trim();
        return theme.codeBlockBorder(language ? `──── ${language}` : "────");
      },
    };
  }

  setSource(source: string): void {
    const normalized = source.replaceAll("\r\n", "\n");
    this.sourceLines = normalized.split("\n");
    this.previewLines = formatObsidianSyntax(normalized.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""));
    this.markdown.setText(this.previewLines.join("\n"));
  }

  render(width: number): readonly string[] {
    return this.markdown.render(width);
  }

  invalidate(): void {
    this.markdown.invalidate();
  }

  sourceFragment(row: number, width: number): { startLine: number; text: string } {
    // Rendering adds and wraps rows. Use rendered prefixes to locate the source
    // line for the viewport, while copying always uses the original Markdown.
    let start = 0;
    if (row > 0) {
      const prefix = new Markdown("", 0, 0, this.markdownTheme);
      let end = this.sourceLines.length - 1;
      while (start < end) {
        const mid = Math.floor((start + end) / 2);
        prefix.setText(this.previewLines.slice(0, mid + 1).join("\n"));
        if (prefix.render(width).length > row) end = mid;
        else start = mid + 1;
      }
    }
    return {
      startLine: start + 1,
      text: this.sourceLines.slice(start, start + 20).join("\n").trimEnd(),
    };
  }
}
