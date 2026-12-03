import { tr } from "./i18n";
import DOMPurify from "dompurify";
import { parseDocument } from "yaml";

export interface OfflineRenderResult {
  html: string;
  warnings: string[];
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function splitFrontmatter(source: string): {
  yamlText: string;
  body: string;
} {
  const flat = source.replaceAll("\r\n", "\n");
  if (!flat.startsWith("---\n") && flat !== "---") {
    return { yamlText: "", body: flat };
  }
  const lines = flat.split("\n");
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "---" || t === "...") {
      end = i;
      break;
    }
  }
  if (end < 0) return { yamlText: "", body: flat };
  return {
    yamlText: lines.slice(1, end).join("\n"),
    body: lines.slice(end + 1).join("\n"),
  };
}

function renderInline(text: string): string {
  const codes: string[] = [];
  let work = text.replace(/`([^`\n]+)`/g, (_all, code) => {
    const idx = codes.length;
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  work = escapeHtml(work);

  const tokens: string[] = [];
  const stash = (html: string) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000TOK${idx}\u0000`;
  };

  // Wikilink embeds & links (already HTML-escaped above, support `\|` in tables)
  work = work.replace(/!\[\[([^\]]+)\]\]/g, (_all, inner: string) => {
    const [target, ...rest] = inner.split(/\\?\|/);
    const alias = rest.join("|").trim();
    const cleanTarget = target.trim();
    const label = alias || cleanTarget;
    return stash(
      `<span class="offline-embed">${tr("Attachment:")} <a class="internal-link" href="#" data-wikilink="${cleanTarget}">${label}</a></span>`,
    );
  });

  work = work.replace(/\[\[([^\]]+)\]\]/g, (_all, inner: string) => {
    const [target, ...rest] = inner.split(/\\?\|/);
    const alias = rest.join("|").trim();
    const cleanTarget = target.trim();
    const label = alias || cleanTarget;
    return stash(
      `<a class="internal-link" href="#" data-wikilink="${cleanTarget}">${label}</a>`,
    );
  });

  // Markdown links
  work = work.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
    (_all, label: string, url: string) =>
      stash(
        `<a class="external-link" href="${url}" data-external-url="${url}">${label}</a>`,
      ),
  );

  // Escaped table delimiters are literal pipes in ordinary text too.
  work = work.replace(/\\\|/g, "|");

  // Formatting
  work = work
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
    .replace(/==([^=\n]+)==/g, "<mark>$1</mark>")
    .replace(/(^|[\s(>])#([A-Za-zА-Яа-яЁё0-9_/-]+)/g, '$1<span class="tag">#$2</span>');

  work = work.replace(/\u0000TOK(\d+)\u0000/g, (_all, idx) => tokens[Number(idx)] || "");
  work = work.replace(/\u0000CODE(\d+)\u0000/g, (_all, idx) => codes[Number(idx)] || "");
  return work;
}

function renderFrontmatterHtml(yamlText: string): string {
  if (!yamlText.trim()) return "";
  try {
    const doc = parseDocument(yamlText);
    const data = doc.toJSON();
    if (!data || typeof data !== "object" || Array.isArray(data)) return "";
    const entries = Object.entries(data as Record<string, unknown>);
    if (!entries.length) return "";
    const rows = entries
      .map(([key, val]) => {
        let cell = "";
        if (Array.isArray(val)) {
          cell = val
            .map((v) => `<span class="offline-pill">${renderInline(String(v ?? ""))}</span>`)
            .join(" ");
        } else if (typeof val === "boolean") {
          cell = `<span class="offline-bool">${val ? "true" : "false"}</span>`;
        } else if (val === null || val === undefined) {
          cell = `<span class="offline-muted">—</span>`;
        } else {
          cell = renderInline(String(val));
        }
        return `<tr><th>${escapeHtml(key)}</th><td>${cell}</td></tr>`;
      })
      .join("");
    return `<details class="offline-properties" open><summary>${tr("Properties")} (${entries.length})</summary><table>${rows}</table></details>`;
  } catch {
    return `<pre class="offline-frontmatter-raw"><code>${escapeHtml(yamlText)}</code></pre>`;
  }
}

export function renderMarkdownOffline(
  source: string,
  purifier: Pick<typeof DOMPurify, "sanitize"> = DOMPurify,
): OfflineRenderResult {
  const warnings: string[] = [];
  const { yamlText, body } = splitFrontmatter(source);
  const lines = body.split("\n");
  const out: string[] = [];
  const propHtml = renderFrontmatterHtml(yamlText);
  if (propHtml) out.push(propHtml);

  let i = 0;
  let inList: "ul" | "ol" | null = null;
  const closeList = () => {
    if (inList) {
      out.push(`</${inList}>`);
      inList = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code blocks
    const fenceMatch = /^\s*(```+|~~~+)(.*)$/.exec(line);
    if (fenceMatch) {
      closeList();
      const fence = fenceMatch[1];
      const lang = fenceMatch[2].trim().toLowerCase();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[0].repeat(fence.length))) {
        codeLines.push(lines[i]);
        i++;
      }
      if (lang === "dataview" || lang === "dataviewjs" || lang === "tasks" || lang === "base") {
        warnings.push(tr("The `{0}` block is shown as source in offline mode.", lang));
      }
      out.push(
        `<pre class="offline-code" data-lang="${escapeHtml(lang)}"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`,
      );
      i++;
      continue;
    }

    // Blank line
    if (!line.trim()) {
      closeList();
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      closeList();
      out.push("<hr>");
      i++;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (headingMatch) {
      closeList();
      const level = headingMatch[1].length;
      const rawTitle = headingMatch[2].replace(/\s+#+\s*$/, "").trim();
      out.push(
        `<h${level} data-heading="${escapeHtml(rawTitle)}">${renderInline(rawTitle)}</h${level}>`,
      );
      i++;
      continue;
    }

    // Callout or Blockquote
    if (/^\s*>/.test(line)) {
      closeList();
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      const calloutHeader = /^\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+(.*))?$/.exec(
        qLines[0]?.trim() || "",
      );
      if (calloutHeader) {
        const type = calloutHeader[1].toLowerCase();
        const title = calloutHeader[3]?.trim() || type.toUpperCase();
        const bodyHtml = qLines
          .slice(1)
          .map((l) => `<p>${renderInline(l)}</p>`)
          .join("");
        out.push(
          `<div class="callout offline-callout" data-callout="${escapeHtml(type)}"><div class="callout-title">${renderInline(title)}</div><div class="callout-content">${bodyHtml}</div></div>`,
        );
      } else {
        out.push(
          `<blockquote>${qLines.map((l) => `<p>${renderInline(l)}</p>`).join("")}</blockquote>`,
        );
      }
      continue;
    }

    // Markdown Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*[:?-]+(?:\s*\|\s*[:?-]+)+\s*\|?\s*$/.test(lines[i + 1])
    ) {
      closeList();
      const splitCells = (row: string) => {
        const cells: string[] = [];
        let cell = "";
        const trimmed = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
        for (let pos = 0; pos < trimmed.length; pos++) {
          if (trimmed[pos] === "\\" && trimmed[pos + 1] === "|") {
            cell += "\\|";
            pos++;
          } else if (trimmed[pos] === "|") {
            cells.push(cell.trim());
            cell = "";
          } else {
            cell += trimmed[pos];
          }
        }
        cells.push(cell.trim());
        return cells;
      };
      const headers = splitCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitCells(lines[i]));
        i++;
      }
      const th = headers.map((h) => `<th>${renderInline(h)}</th>`).join("");
      const trs = rows
        .map((r) => `<tr>${headers.map((_, idx) => `<td>${renderInline(r[idx] || "")}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`);
      continue;
    }

    // Lists & Task items
    const ulMatch = /^\s*[-*+]\s+(.*)$/.exec(line);
    const olMatch = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ulMatch || olMatch) {
      const targetList = ulMatch ? "ul" : "ol";
      if (inList && inList !== targetList) closeList();
      if (!inList) {
        out.push(`<${targetList}>`);
        inList = targetList;
      }
      const itemText = (ulMatch ? ulMatch[1] : olMatch![1]).trim();
      const taskMatch = /^\[( |x|X|-)\]\s+(.*)$/.exec(itemText);
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === "x" ? " checked" : "";
        out.push(
          `<li class="task-list-item"><input type="checkbox" disabled${checked}> ${renderInline(taskMatch[2])}</li>`,
        );
      } else {
        out.push(`<li>${renderInline(itemText)}</li>`);
      }
      i++;
      continue;
    }

    // Paragraph
    closeList();
    const para: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|```|~~~|>|\s*[-*+]\s|\s*\d+[.)]\s|\s*([-*_])(\s*\1){2,}\s*$)/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    out.push(`<p>${renderInline(para.join(" "))}</p>`);
  }

  closeList();
  const clean = purifier.sanitize(out.join("\n"), {
    ADD_ATTR: ["data-wikilink", "data-heading", "data-callout", "data-external-url", "data-lang"],
  });
  return { html: clean, warnings };
}
