import { tr } from "../core/i18n";
import {
  App,
  Component,
  MarkdownRenderer,
  TFile,
  apiVersion,
  getFrontMatterInfo,
  parseYaml,
  setIcon,
} from "obsidian";
import DOMPurify from "dompurify";
import { createHash } from "node:crypto";
import { readFile, stat, realpath } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  setTimeout as nodeTimeout,
  clearTimeout as clearNodeTimeout,
} from "node:timers";
import {
  withBlockMarkers,
  retainBlockTargets,
  withoutDataviewJs,
  wrapNativeSections,
} from "./source";
import { markdownPath, obsidianPath, within } from "../core/paths";
import { inlineMedia } from "./assets";
import {
  normalizeEmbedMarkup,
  prepareBasesExport,
  requiresNativeLayout,
} from "./export";
import { resumeBackgroundFrames } from "./background";
import { sanitizePreview } from "./sanitize";
import { appendProperties } from "./properties";
import { ByteCache, canReuseRender } from "../core/cache";
import {
  MAX_ASSET_BYTES,
  MAX_RESPONSE_BYTES,
  PreviewError,
  PreviewSnapshot,
} from "../core/protocol";

const digest = (data: string | Buffer): string =>
  createHash("sha256").update(data).digest("hex");
const mime: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

export class NativeRenderer {
  private renderCache = new ByteCache<PreviewSnapshot>(8 * 1024 * 1024, 12);
  private assetCache = new ByteCache<string>(16 * 1024 * 1024, 64);
  private contentEpoch = 0;
  private styleCache?: {
    css: string;
    revision: string;
    sourceRevision: string;
    sheets: { sheet: CSSStyleSheet; count: number }[];
  };
  private styleDirty = false;
  private styleObserver = new MutationObserver(() => {
    this.styleDirty = true;
  });
  private disposed = false;
  private active = new Set<AbortController>();
  constructor(
    private app: App,
    private vaultRoot: string,
    private allowVaultDataviewJs: () => boolean = () => false,
  ) {}
  invalidateStyles(): void {
    this.contentEpoch++;
    this.styleCache = undefined;
    this.renderCache.clear();
    this.assetCache.clear();
  }
  invalidateContent(): void {
    this.contentEpoch++;
    this.renderCache.clear();
  }
  contextKey(): string {
    return JSON.stringify([
      document.body.className,
      document.body.style.cssText,
      document.documentElement.style.cssText,
      (this.app.vault as any).getConfig("readableLineLength"),
      this.allowVaultDataviewJs(),
      this.contentEpoch,
    ]);
  }
  dispose(): void {
    this.disposed = true;
    this.styleObserver.disconnect();
    this.styleCache = undefined;
    this.renderCache.clear();
    this.assetCache.clear();
    for (const controller of this.active) controller.abort();
  }

  file(absolute: string): TFile {
    const file = this.app.vault.getFileByPath(
      obsidianPath(this.vaultRoot, absolute),
    );
    if (!file)
      throw new PreviewError(
        "FILE_CONTEXT",
        tr("Obsidian could not open this file. Version 1.14.4 or later is required."),
      );
    return file;
  }

  async render(
    input: string,
    knownStyles?: string,
    signal?: AbortSignal,
    width = 900,
    fresh = false,
  ): Promise<PreviewSnapshot> {
    const started = performance.now();
    if (this.disposed || signal?.aborted)
      throw new PreviewError("CLOSED", tr("Obsidian preview connection closed."));
    const absolute = await markdownPath(input);
    const file = this.file(absolute);
    const source = await readFile(absolute, "utf8");
    const revision = digest(source);
    const sourceDone = performance.now();
    if (this.disposed || signal?.aborted)
      throw new PreviewError("CLOSED", tr("Obsidian preview connection closed."));
    const epoch = this.contentEpoch;
    const context = this.contextKey();
    // Text can reuse snapshots across widths. Native layout is known only after
    // rendering; a width-dependent cached result is checked below before reuse.
    const cacheKey = JSON.stringify([
      absolute,
      revision,
      canReuseRender(source) ? 0 : width,
      context,
    ]);
    const cached = !fresh && this.renderCache.get(cacheKey);
    if (cached && (!cached.requiresLayout || cached.layoutWidth === width)) {
      const styleStarted = performance.now();
      const styles = await this.styles(document.createElement("div"));
      const styleDone = performance.now();
      if (this.disposed || signal?.aborted)
        throw new PreviewError("CLOSED", tr("Obsidian preview connection closed."));
      if (
        styles.revision === cached.styleRevision &&
        epoch === this.contentEpoch
      ) {
        const validationStarted = performance.now();
        const currentRevision = digest(await readFile(absolute, "utf8"));
        const validationDone = performance.now();
        if (this.disposed || signal?.aborted)
          throw new PreviewError("CLOSED", tr("Obsidian preview connection closed."));
        if (currentRevision !== revision || epoch !== this.contentEpoch)
          throw new PreviewError(
            "CHANGED",
            tr("The file changed while loading. Reloading…"),
          );
        return {
          ...cached,
          layoutWidth: width,
          css: knownStyles === styles.revision ? undefined : styles.css,
          cacheHit: true,
          durationMs: Math.round(performance.now() - started),
          timings: {
            nativeMs: 0,
            sourceMs: Math.round(
              sourceDone - started + validationDone - validationStarted,
            ),
            markdownMs: 0,
            settleMs: 0,
            exportMs: 0,
            stylesMs: Math.round(styleDone - styleStarted),
          },
        };
      }
    }
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    this.active.add(abort);
    const component = new Component();
    component.load();
    const wrapper = document.createElement("div");
    // Obsidian's export context materializes virtualized Bases rows. This class
    // stays on the temporary native container and is never exported to the reader.
    wrapper.className = "workspace-leaf-content print";
    wrapper.dataset.type = "markdown";
    Object.assign(wrapper.style, {
      position: "fixed",
      left: "-20000px",
      top: "0",
      width: `${width}px`,
      pointerEvents: "none",
      contain: "layout style",
    });
    const view = wrapper.createDiv({
      cls: "markdown-preview-view markdown-rendered",
    });
    const config = this.app.vault as unknown as {
      getConfig(key: string): unknown;
    };
    if (config.getConfig("readableLineLength"))
      view.classList.add("is-readable-line-width");
    const warnings: string[] = [];
    const frontmatter = getFrontMatterInfo(source);
    let metadata: unknown;
    try {
      metadata = frontmatter.exists ? parseYaml(frontmatter.frontmatter) : {};
      if (
        metadata &&
        typeof metadata === "object" &&
        !Array.isArray(metadata) &&
        Object.keys(metadata).length
      )
        view.classList.add("show-properties");
      const properties = metadata as Record<string, unknown> | undefined;
      const cssclasses = properties?.cssclasses ?? properties?.cssclass;
      const classes = Array.isArray(cssclasses)
        ? cssclasses
        : typeof cssclasses === "string"
          ? cssclasses.split(/[\s,]+/)
          : [];
      for (const name of classes)
        if (typeof name === "string" && name && !/\s/.test(name))
          view.classList.add(name);
    } catch {
      warnings.push(tr("Invalid frontmatter. CSS classes were not applied."));
    }
    const content = view.createDiv({
      cls: "markdown-preview-sizer markdown-preview-section",
    });
    document.body.append(wrapper);
    // Native processors run with Obsidian's permissions. The exported reader never runs their scripts.
    const dataview = (this.app as any).plugins?.getPlugin("dataview")?.settings;
    const trusted =
      within(this.vaultRoot, absolute) && this.allowVaultDataviewJs();
    // Reading View owns properties separately. Rendering YAML into the body lets the
    // native frontmatter processor hide the entire root, stalling visibility-aware embeds.
    const body = source.slice(frontmatter.contentStart);
    const renderSource = withBlockMarkers(
      trusted
        ? body
        : withoutDataviewJs(
            body,
            warnings,
            dataview?.dataviewJsKeyword,
            dataview?.inlineJsQueryPrefix,
          ),
    );
    let restoreFrames: (() => void) | undefined;
    let markdownMs = 0;
    try {
      // Rendering is serialized by the bridge. Restore the pre-request scheduler
      // state on success, cancellation, timeout, and plugin unload.
      try {
        const webContents = require("electron")?.remote?.getCurrentWebContents?.();
        if (webContents) {
          restoreFrames = resumeBackgroundFrames(webContents, document.hidden);
        }
      } catch {
        // Optional when electron remote is restricted.
      }
      await Promise.race([
        (async () => {
          const markdownStarted = performance.now();
          await MarkdownRenderer.render(
            this.app,
            renderSource,
            content,
            file.path,
            component,
          );
          markdownMs = Math.round(performance.now() - markdownStarted);
          retainBlockTargets(content);
          // Layout-sensitive embeds must measure the same theme section widths we export.
          wrapNativeSections(content);
          appendProperties(content, metadata, {
            icon: setIcon,
            type: (key) =>
              (this.app as any).metadataTypeManager?.properties?.[
                key.toLowerCase()
              ]?.widget,
          });
          // MarkdownRenderer awaits its math processor, including stylesheet
          // flushing. Flushing again adds another native debounce per request.
        })(),
        new Promise<never>((_, reject) => {
          const timer = nodeTimeout(
            () =>
              reject(
                new PreviewError(
                  "TIMEOUT",
                  tr("Obsidian rendering timed out. Refresh or open the note in Obsidian."),
                ),
              ),
            12000,
          );
          component.register(() => clearNodeTimeout(timer));
          abort.signal.addEventListener(
            "abort",
            () => reject(new PreviewError("CLOSED", tr("Preview closed."))),
            { once: true },
          );
        }),
      ]);
      const nativeDone = performance.now();
      const settled = await settle(content, abort.signal);
      const settledAt = performance.now();
      if (!settled)
        warnings.push(
          tr("Some plugin blocks are still updating. Refresh the preview or open the note in Obsidian."),
        );
      const missingBlocks = content.querySelectorAll(
        ".block-language-dataview:empty, .block-language-tasks:empty",
      );
      if (missingBlocks.length) warnings.push(tr("Some plugin blocks have not rendered yet."));

      const clone = content.cloneNode(true) as HTMLElement;
      normalizeEmbedMarkup(content, clone);
      const bases = prepareBasesExport(clone, () => this.app.vault.getFiles());
      warnings.push(...bases.warnings);
      retainBlockTargets(clone);
      wrapNativeSections(clone);
      warnings.push(
        ...(await inlineMedia(
          clone,
          (url) => this.asset(url, absolute),
          MAX_RESPONSE_BYTES / 2,
          abort.signal,
        )),
      );

      const links: PreviewSnapshot["links"] = {};
      for (const link of clone.querySelectorAll<HTMLAnchorElement>("a")) {
        const href =
          link.getAttribute("data-href") || link.getAttribute("href") || "";
        if (!href) continue;
        if (href.startsWith("#")) continue;
        let target = href;
        const external = /^(https?:|mailto:)/i.test(href);
        if (!external) {
          const exactPath = bases.files.get(link);
          const match = exactPath
            ? this.app.vault.getFileByPath(exactPath)
            : this.app.metadataCache.getFirstLinkpathDest(
                href.split("#")[0],
                file.path,
              ) ||
              (link.closest(".dataview")
                ? this.app.vault.getFileByPath(href.split("#")[0])
                : null);
          if (!match) {
            link.dataset.previewUnavailable = tr("File “{0}” not found. Check the path or open the source note in Obsidian.", link.textContent || href);
            link.setAttribute("href", "#");
            link.classList.add("is-unresolved");
            link.title = link.dataset.previewUnavailable;
            continue;
          }
          target = match.path.startsWith("file:")
            ? match.path.slice(5)
            : path.join(this.vaultRoot, match.path);
          if (path.extname(target).toLowerCase() !== ".md") {
            link.dataset.previewUnavailable =
              tr("This attachment is only available in Obsidian. Open the source note first.");
            link.setAttribute("href", "#");
            link.title = link.dataset.previewUnavailable;
            continue;
          }
        }
        const id = String(Object.keys(links).length);
        links[id] = {
          target,
          label: link.textContent || href,
          external,
          fragment:
            !external && !bases.files.has(link) && href.includes("#")
              ? href.slice(href.indexOf("#"))
              : undefined,
        };
        link.dataset.previewLink = id;
        link.setAttribute("href", "#");
        link.title = external
          ? href
          : tr("Open in Obsidian: {0}", link.textContent || href);
        link.removeAttribute("target");
      }
      for (const input of clone.querySelectorAll<HTMLInputElement>(
        "input,select,textarea",
      )) {
        input.disabled = true;
        input.dataset.previewReadonly = "true";
        input.title = tr("Read-only preview. Use Edit or open the note in Obsidian to make changes.");
        if (input.type === "checkbox")
          input.toggleAttribute("checked", input.checked);
      }
      for (const button of clone.querySelectorAll<HTMLElement>(
        "button:not(.copy-code-button),[role=button]:not(.callout-title):not(.copy-code-button):not(.metadata-properties-heading),[contenteditable]",
      )) {
        button.removeAttribute("contenteditable");
        button.dataset.previewReadonly = "true";
        button.setAttribute("aria-disabled", "true");
        button.title = tr("This control only works in Obsidian.");
      }
      for (const draggable of clone.querySelectorAll("[draggable]"))
        draggable.removeAttribute("draggable");
      const html = sanitizePreview(DOMPurify, clone.outerHTML);
      const exportedAt = performance.now();
      const styles = await this.styles(wrapper);
      const stylesAt = performance.now();
      if (digest(await readFile(absolute, "utf8")) !== revision) {
        throw new PreviewError(
          "CHANGED",
          tr("The file changed while rendering. Reloading…"),
        );
      }
      const snapshot: PreviewSnapshot = {
        name: file.name,
        revision,
        html,
        css: styles.revision === knownStyles ? undefined : styles.css,
        styleRevision: styles.revision,
        bodyStyle: document.body.style.cssText,
        htmlStyle: document.documentElement.style.cssText,
        viewClasses: view.className,
        bodyClasses: document.body.className
          .split(/\s+/)
          .filter(
            (c) =>
              ![
                "is-frameless",
                "is-hidden-frameless",
                "is-maximized",
                "auto-full-screen",
                "show-ribbon",
              ].includes(c),
          )
          .join(" "),
        engineVersion: apiVersion,
        theme:
          (
            this.app.vault as unknown as { getConfig(k: string): string }
          ).getConfig("cssTheme") || "Obsidian",
        warnings: [...new Set(warnings)],
        renderedAt: Date.now(),
        durationMs: Math.round(performance.now() - started),
        layoutWidth: width,
        requiresLayout: requiresNativeLayout(content),
        timings: {
          nativeMs: Math.round(nativeDone - started),
          sourceMs: Math.round(sourceDone - started),
          markdownMs,
          settleMs: Math.round(settledAt - nativeDone),
          exportMs: Math.round(exportedAt - settledAt),
          stylesMs: Math.round(stylesAt - exportedAt),
        },
        links,
      };
      if (
        epoch === this.contentEpoch &&
        canReuseRender(body) &&
        warnings.length === 0 &&
        !content.querySelector(
          '.bases-view,.internal-embed,.dataview,.dataview-inline-query,.dataview-inline-js-query,[class*="block-language-"]',
        )
      ) {
        const retained = { ...snapshot, css: undefined };
        this.renderCache.set(
          cacheKey,
          retained,
          JSON.stringify(retained).length * 2,
          Date.now() + 60000,
        );
      }
      return snapshot;
    } finally {
      restoreFrames?.();
      component.unload();
      wrapper.remove();
      this.active.delete(abort);
      signal?.removeEventListener("abort", cancel);
    }
  }

  private async asset(
    url: string,
    source: string,
  ): Promise<string | undefined> {
    if (url.startsWith("data:"))
      return url.length <= (MAX_ASSET_BYTES * 4) / 3 + 100 ? url : undefined;
    if (/^(https?:|blob:|javascript:)/i.test(url)) return undefined;
    const full = new URL(url, "app://obsidian.md/");
    const extension = path.extname(full.pathname).slice(1).toLowerCase();
    const type = mime[extension];
    if (!type) return undefined;
    let data: Buffer;
    if (full.protocol === "app:" && full.hostname === "obsidian.md") {
      const cached = this.assetCache.get(full.href);
      if (cached) return cached;
      const response = await fetch(full.href);
      if (!response.ok) return undefined;
      data = Buffer.from(await response.arrayBuffer());
    } else {
      let filename = decodeURIComponent(full.pathname);
      if (/^\/[a-z]:/i.test(filename)) filename = filename.slice(1);
      filename = await realpath(filename);
      if (
        !within(this.vaultRoot, filename) &&
        !within(path.dirname(source), filename)
      )
        return undefined;
      const status = await stat(filename);
      if (status.size > MAX_ASSET_BYTES) return undefined;
      const key = JSON.stringify([
        filename,
        status.size,
        status.mtimeMs,
        status.ctimeMs,
      ]);
      const cached = this.assetCache.get(key);
      if (cached) return cached;
      data = await readFile(filename);
      if (data.length > MAX_ASSET_BYTES) return undefined;
      const result = `data:${type};base64,${data.toString("base64")}`;
      this.assetCache.set(key, result, result.length * 2);
      return result;
    }
    if (data.length > MAX_ASSET_BYTES) return undefined;
    const result = `data:${type};base64,${data.toString("base64")}`;
    this.assetCache.set(full.href, result, result.length * 2);
    return result;
  }

  private async styles(
    renderRoot: HTMLElement,
  ): Promise<{ css: string; revision: string }> {
    // Diagram-local styles already travel inside the exported SVG. Including
    // their random IDs in the global theme invalidates its cache on every render.
    const sheets = Array.from(document.styleSheets)
      .filter(
        (sheet) => !sheet.ownerNode || !renderRoot.contains(sheet.ownerNode),
      )
      .map((sheet) => {
        try {
          return { sheet, count: sheet.cssRules.length };
        } catch {
          return { sheet, count: -1 };
        }
      });
    if (
      !this.styleDirty &&
      this.styleCache &&
      sheets.length === this.styleCache.sheets.length &&
      sheets.every(
        (entry, i) =>
          entry.sheet === this.styleCache!.sheets[i].sheet &&
          entry.count === this.styleCache!.sheets[i].count,
      )
    )
      return this.styleCache;
    this.styleObserver.disconnect();
    for (const { sheet } of sheets)
      if (sheet.ownerNode)
        this.styleObserver.observe(sheet.ownerNode, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
        });
    const parts: string[] = [];
    for (const { sheet } of sheets) {
      try {
        parts.push(
          Array.from(sheet.cssRules)
            .map((rule) => rule.cssText)
            .join("\n"),
        );
      } catch {
        /* Unreadable third-party styles cannot be exported. */
      }
    }
    let css = parts.join("\n");
    const sourceRevision = digest(css);
    this.styleDirty = false;
    if (this.styleCache?.sourceRevision === sourceRevision) {
      this.styleCache.sheets = sheets;
      return this.styleCache;
    }
    const matches = [...css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)];
    if (matches.length) {
      const cache = new Map<string, string>();
      const outParts: string[] = [];
      let cursor = 0;
      const styleRef = path.join(this.vaultRoot, "_style.md");
      for (const m of matches) {
        const [fullMatch, , url] = m;
        outParts.push(css.slice(cursor, m.index));
        cursor = m.index! + fullMatch.length;
        if (!url || url.startsWith("data:") || url.startsWith("#")) {
          outParts.push(fullMatch);
          continue;
        }
        let replacement = cache.get(url);
        if (replacement === undefined) {
          try {
            replacement = (await this.asset(url, styleRef)) || "data:,";
          } catch {
            replacement = "data:,";
          }
          cache.set(url, replacement);
        }
        outParts.push(`url("${replacement}")`);
      }
      outParts.push(css.slice(cursor));
      css = outParts.join("");
    }
    // Only detach the native reading surface from workspace sizing. Preserve theme padding, tables and line width.
    css +=
      '\nhtml,body{margin:0!important;width:100%!important;height:100%!important;contain:none!important;overflow:hidden!important}body{display:block!important}body>.workspace-leaf-content{height:100%;width:100%}body>.workspace-leaf-content>.markdown-preview-view{height:100%;overflow:auto}.markdown-preview-sizer{min-height:0!important}.markdown-preview-view mjx-container[display="true"],.markdown-preview-view .mermaid{overflow-x:auto;overflow-y:hidden;max-width:100%}.callout-content[hidden]{display:none!important}[data-preview-readonly]{cursor:default!important}input[data-preview-readonly]:disabled{opacity:1}.callout-title[role=button]:focus-visible{outline:2px solid var(--interactive-accent);outline-offset:2px}';
    this.styleCache = { css, revision: digest(css), sourceRevision, sheets };
    return this.styleCache;
  }
}

async function settle(
  element: HTMLElement,
  signal: AbortSignal,
): Promise<boolean> {
  let changed = performance.now();
  const observer = new MutationObserver(() => {
    changed = performance.now();
  });
  observer.observe(element, {
    childList: true,
    subtree: true,
    attributes: true,
    characterData: true,
  });
  const start = performance.now();
  const asynchronous = !!element.querySelector(
    '[class*="block-language-"],.internal-embed',
  );
  const minimum = asynchronous ? 350 : 80;
  const quiet = asynchronous ? 150 : 50;
  try {
    while (performance.now() - start < 4500) {
      if (signal.aborted) throw new PreviewError("CLOSED", tr("Preview closed."));
      // Browser timers are throttled when Obsidian is behind ChatGPT. Node timers keep this bounded wait accurate.
      try {
        await delay(50, undefined, { signal });
      } catch {
        if (signal.aborted) throw new PreviewError("CLOSED", tr("Preview closed."));
      }
      const pending = element.querySelector(
        '.block-language-dataview:empty,.block-language-dataviewjs:empty,.block-language-tasks:empty,.is-loading,[aria-busy="true"]',
      );
      if (
        !pending &&
        performance.now() - start >= minimum &&
        performance.now() - changed >= quiet
      )
        return true;
    }
    return false;
  } finally {
    observer.disconnect();
  }
}
