import { localizeShell, tr } from "./i18n";
import { renderVaultOptions } from "./vault-picker";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { VERSION, type PreviewSnapshot } from "../core/protocol";
import { noteResourceUri } from "../core/uris";
import { renderMarkdownOffline } from "./offline-render";
import {
  buildOpenAIContextDraft,
  formatSelectionContext,
  readSelection,
  type ReadingSelection,
} from "./selection";
import type { MarkdownEditorHandle } from "./editor";

declare const OBSIDIAN_KIT_EDITOR_RESOURCE: string;
declare const OBSIDIAN_KIT_EDITOR_HASH: string;

const app = new App(
  { name: "obsidian-kit", version: VERSION },
  {},
  { autoResize: false },
);

localizeShell(document);
const vaultSelect = document.querySelector<HTMLSelectElement>("#vault-select")!;
const searchInput = document.querySelector<HTMLInputElement>("#search-input")!;
const searchResults = document.querySelector<HTMLElement>("#search-results")!;
const tabButtons = [...document.querySelectorAll<HTMLButtonElement>("[role=tab]")];
const tabEditBtn = document.querySelector<HTMLButtonElement>("#tab-edit")!;
const tabSourceBtn = document.querySelector<HTMLButtonElement>("#tab-source")!;
const modeBadge = document.querySelector<HTMLElement>("#mode-badge")!;
const modeLabel = document.querySelector<HTMLElement>("#mode-label")!;
const refreshBtn = document.querySelector<HTMLButtonElement>("#refresh-btn")!;
const openIdeBtn = document.querySelector<HTMLButtonElement>("#open-ide-btn")!;
const openBtn = document.querySelector<HTMLButtonElement>("#open-btn")!;
const subbarEl = document.querySelector<HTMLElement>("#subbar")!;
const noteVaultEl = document.querySelector<HTMLElement>("#note-vault")!;
const notePathEl = document.querySelector<HTMLElement>("#note-path")!;
const noteMetaEl = document.querySelector<HTMLElement>("#note-meta")!;
const statusBanner = document.querySelector<HTMLElement>("#status-banner")!;
const emptyPanel = document.querySelector<HTMLElement>("#empty-panel")!;
const recentSection = document.querySelector<HTMLElement>("#recent-section")!;
const recentListEl = document.querySelector<HTMLElement>("#recent-list")!;
const previewPanel = document.querySelector<HTMLElement>("#preview-panel")!;
const frame = document.querySelector<HTMLIFrameElement>("#document")!;
const fallbackDoc = document.querySelector<HTMLElement>("#fallback-doc")!;
const editPanel = document.querySelector<HTMLElement>("#edit-panel")!;
const editorHost = document.querySelector<HTMLElement>("#editor-host")!;
const saveStateEl = document.querySelector<HTMLElement>("#save-state")!;
const saveBtn = document.querySelector<HTMLButtonElement>("#save-btn")!;
const sourcePanel = document.querySelector<HTMLElement>("#source-panel")!;
const sourcePre = document.querySelector<HTMLElement>("#source-pre")!;
const selectionBar = document.querySelector<HTMLElement>("#selection-bar")!;
const selectionLabel = document.querySelector<HTMLElement>("#selection-label")!;
const sendContextBtn = document.querySelector<HTMLButtonElement>("#send-context-btn")!;

type ViewMode = "preview" | "edit" | "source";

interface VaultEntry {
  alias: string;
  name: string;
}

interface NoteItem {
  path: string;
  title: string;
}

interface ToolResultLike {
  isError?: boolean;
  structuredContent?: unknown;
  _meta?: unknown;
  content?: Array<{ type?: string; text?: string }>;
}

let currentVault = "";
let currentPath = "";
let currentFileUri = "";
let currentResourceUri = "";
let ideToggleSupported = true;
let currentMode: ViewMode = "preview";
let currentRenderId = "";
let currentStyleRevision = "";
let currentStyleCss = "";
let currentContentRevision = "";
let currentFileVersion = "";
let checkingVersion = false;
let currentSourceRevision = "";
let currentSourceText = "";
let dirty = false;
let loadGen = 0;
let searchGen = 0;
let savingPromise: Promise<boolean> | null = null;
let saveQueued = false;
let editorHandle: MarkdownEditorHandle | null = null;
let editorModulePromise: Promise<typeof import("./editor")> | null = null;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let activeSelection: ReadingSelection | undefined;
let currentSearchItems: NoteItem[] = [];
let activeSearchIndex = -1;

function readToolPayload<T extends Record<string, unknown>>(res: ToolResultLike): T {
  const sc = res.structuredContent;
  if (sc && typeof sc === "object" && Object.keys(sc).length > 0) {
    return sc as T;
  }
  const meta = res._meta;
  if (meta && typeof meta === "object" && Object.keys(meta).length > 0) {
    return meta as T;
  }
  const text = res.content?.find((c) => c.type === "text" && typeof c.text === "string")?.text;
  if (text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object") return parsed as T;
    } catch {
      // Ignore non-JSON text payloads.
    }
  }
  return {} as T;
}

function getToolErrorText(res: ToolResultLike, fallback: string): string {
  return res.content?.find((c) => typeof c.text === "string")?.text || fallback;
}

function setStatus(text: string, kind: "status" | "warn" | "error" = "status") {
  statusBanner.textContent = text;
  statusBanner.dataset.kind = kind;
  statusBanner.hidden = !text;
}

function setModeBadge(online: boolean) {
  modeBadge.dataset.mode = online ? "native" : "offline";
  modeLabel.textContent = online ? "Obsidian Live" : tr("Offline");
  modeBadge.title = online
    ? tr("Rendering: Obsidian Live (companion connected)")
    : tr("Rendering: Offline (local Markdown)");
}

function syncActionStates() {
  searchInput.disabled = !currentVault;
  const hasNote = Boolean(currentPath);
  const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
  const canOpenIde = Boolean(
    hasNote && currentFileUri && caps?.updateModelContext && ideToggleSupported,
  );
  tabEditBtn.disabled = !hasNote;
  tabSourceBtn.disabled = !hasNote;
  refreshBtn.disabled = !hasNote;
  openBtn.disabled = !hasNote;
  openIdeBtn.hidden = !canOpenIde;
  openIdeBtn.disabled = !canOpenIde;
  subbarEl.hidden = !hasNote;
  if (hasNote) {
    noteVaultEl.textContent = currentVault;
    notePathEl.textContent = document.body.classList.contains("note-reader")
      ? currentPath.split("/").pop()?.replace(/\.md$/i, "") || currentPath
      : currentPath;
    notePathEl.title = currentPath;
  } else {
    noteVaultEl.textContent = "";
    notePathEl.textContent = "";
    noteMetaEl.textContent = "";
  }
}

function renderRecentList(items: NoteItem[] | undefined) {
  recentListEl.innerHTML = "";
  const list = items?.slice(0, 10) || [];
  if (!list.length) {
    recentSection.hidden = true;
    return;
  }
  for (const item of list) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "recent-item";
    const t = document.createElement("span");
    t.className = "recent-item-title";
    t.textContent = item.title;
    const p = document.createElement("span");
    p.className = "recent-item-path";
    p.textContent = item.path;
    btn.append(t, p);
    btn.addEventListener("click", () => void loadNote(currentVault || vaultSelect.value, item.path));
    recentListEl.append(btn);
  }
  recentSection.hidden = false;
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function gunzipText(b64: string): Promise<string> {
  const bytes = decodeBase64(b64);
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

async function loadEditorModule(): Promise<typeof import("./editor")> {
  if (!editorModulePromise) {
    editorModulePromise = (async () => {
      const res = await app.readServerResource({ uri: OBSIDIAN_KIT_EDITOR_RESOURCE });
      const content = res.contents.find((c) => c.uri === OBSIDIAN_KIT_EDITOR_RESOURCE);
      if (!content || !("blob" in content)) {
        throw new Error(tr("Could not load the editor module."));
      }
      const bytes = decodeBase64(content.blob);
      const stream = new Blob([bytes as BlobPart])
        .stream()
        .pipeThrough(new DecompressionStream("gzip"));
      const script = await new Response(stream).arrayBuffer();
      const digestBuf = await crypto.subtle.digest("SHA-256", script);
      const hash = [...new Uint8Array(digestBuf)]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      if (OBSIDIAN_KIT_EDITOR_HASH !== "dev" && hash !== OBSIDIAN_KIT_EDITOR_HASH) {
        throw new Error(tr("Editor module checksum mismatch."));
      }
      const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
      try {
        return (await import(url)) as typeof import("./editor");
      } finally {
        URL.revokeObjectURL(url);
      }
    })().catch((err) => {
      editorModulePromise = null;
      throw err;
    });
  }
  return editorModulePromise;
}

function createFallbackTextareaEditor(
  parent: HTMLElement,
  initialText: string,
  options: { onChange?: (text: string) => void; onSaveShortcut?: () => void },
): MarkdownEditorHandle {
  parent.innerHTML = "";
  const ta = document.createElement("textarea");
  ta.className = "fallback-editor";
  ta.value = initialText;
  ta.spellcheck = false;
  ta.addEventListener("input", () => options.onChange?.(ta.value));
  ta.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      options.onSaveShortcut?.();
    }
  });
  parent.append(ta);
  return {
    getText: () => ta.value,
    setText: (next: string) => {
      if (ta.value !== next) ta.value = next;
    },
    setReadOnly: (readOnly: boolean) => {
      ta.readOnly = readOnly;
    },
    focus: () => ta.focus(),
    destroy: () => ta.remove(),
  };
}

function canSendSelectionToHost(): boolean {
  const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
  return Boolean(caps?.updateModelContext || caps?.message);
}

function updateSelectionUi() {
  if (!canSendSelectionToHost() || !currentPath) {
    selectionBar.hidden = true;
    return;
  }
  if (currentMode === "source") {
    activeSelection = readSelection(sourcePre, true);
  } else if (currentMode === "preview") {
    const root = fallbackDoc.hidden ? frame.contentDocument?.body : fallbackDoc;
    activeSelection = root ? readSelection(root, false) : undefined;
  } else {
    activeSelection = undefined;
  }

  if (activeSelection && activeSelection.text.trim()) {
    selectionLabel.textContent = activeSelection.location;
    selectionBar.hidden = false;
  } else {
    selectionBar.hidden = true;
  }
}

function offlineFrameStyles(): string {
  const light = document.documentElement.dataset.theme === "light";
  return `
    :root { color-scheme: ${light ? "light" : "dark"}; }
    body {
      margin: 0;
      padding: 24px max(24px, calc((100% - 760px) / 2)) 72px;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      font-size: 15px;
      line-height: 1.65;
      color: ${light ? "#1b2028" : "#e6e9ef"};
      background: transparent;
    }
    h1, h2, h3, h4, h5, h6 { margin: 1.3em 0 0.5em; line-height: 1.3; }
    h1 { font-size: 1.75em; border-bottom: 1px solid ${light ? "#dfe3eb" : "#282d38"}; padding-bottom: 6px; }
    h2 { font-size: 1.38em; }
    a.internal-link { color: ${light ? "#3d63dd" : "#89a7ff"}; text-decoration: none; border-bottom: 1px dashed currentColor; }
    a.external-link { color: ${light ? "#0f766e" : "#5eead4"}; }
    code { font-family: ui-monospace, Consolas, monospace; font-size: 0.9em; padding: 1px 5px; border-radius: 4px; background: ${light ? "#eef1f6" : "#1f2430"}; }
    pre.offline-code { padding: 12px 14px; border-radius: 8px; overflow-x: auto; background: ${light ? "#f3f5f8" : "#181b22"}; border: 1px solid ${light ? "#dfe3eb" : "#282d38"}; }
    pre.offline-code code { background: transparent; padding: 0; }
    blockquote { margin: 12px 0; padding: 4px 14px; border-left: 3px solid ${light ? "#94a3b8" : "#4b5563"}; color: ${light ? "#475569" : "#9ca3af"}; }
    .offline-callout { margin: 12px 0; padding: 10px 14px; border-radius: 8px; background: ${light ? "#f0f4ff" : "#1a2133"}; border-left: 3px solid ${light ? "#3d63dd" : "#7c9cff"}; }
    .offline-callout .callout-title { font-weight: 700; margin-bottom: 4px; }
    .offline-properties { margin-bottom: 18px; padding: 8px 12px; border-radius: 8px; border: 1px solid ${light ? "#dfe3eb" : "#282d38"}; background: ${light ? "#f8fafc" : "#161920"}; font-size: 13px; }
    .offline-properties summary { cursor: pointer; font-weight: 600; }
    .offline-properties table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    .offline-properties th { text-align: left; width: 150px; padding: 3px 8px 3px 0; color: ${light ? "#5d6678" : "#939bb0"}; vertical-align: top; }
    .offline-properties td { padding: 3px 0; }
    .offline-pill, .tag { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 12px; background: ${light ? "#e8eefc" : "#232a3b"}; color: ${light ? "#2f4ec0" : "#9cb4ff"}; }
    table { border-collapse: collapse; width: 100%; margin: 12px 0; }
    th, td { border: 1px solid ${light ? "#dfe3eb" : "#282d38"}; padding: 6px 10px; }
    li.task-list-item { list-style: none; margin-left: -18px; }
  `;
}

function bindDocumentListeners(doc: Document, rootEl: HTMLElement | Document = doc) {
  rootEl.addEventListener("selectionchange", () => updateSelectionUi());
  rootEl.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const propHead = target?.closest<HTMLElement>(".metadata-properties-heading");
    if (propHead) {
      const container = propHead.closest<HTMLElement>(".metadata-container");
      const content = container?.querySelector<HTMLElement>(".metadata-content");
      const expanded = propHead.getAttribute("aria-expanded") !== "false";
      propHead.setAttribute("aria-expanded", expanded ? "false" : "true");
      container?.classList.toggle("is-collapsed", expanded);
      if (content) content.hidden = expanded;
      return;
    }
    const calloutTitle = target?.closest<HTMLElement>(".callout-title");
    if (calloutTitle) {
      const callout = calloutTitle.closest<HTMLElement>(".callout");
      const content = callout?.querySelector<HTMLElement>(".callout-content");
      if (callout && content) {
        const collapsed = !callout.classList.contains("is-collapsed");
        callout.classList.toggle("is-collapsed", collapsed);
        calloutTitle.querySelector(".callout-fold")?.classList.toggle("is-collapsed", collapsed);
        calloutTitle.setAttribute("aria-expanded", String(!collapsed));
        if (!collapsed && content.style.display === "none") content.style.removeProperty("display");
        content.hidden = collapsed;
      }
      return;
    }
    const anchor = target?.closest("a");
    if (!anchor) return;
    event.preventDefault();
    const previewLinkId = anchor.getAttribute("data-preview-link");
    const wikilink = anchor.getAttribute("data-wikilink");
    const externalUrl = anchor.getAttribute("data-external-url");

    if (externalUrl) {
      void app.openLink({ url: externalUrl }).catch(() => {});
      return;
    }

    if (previewLinkId && currentRenderId) {
      void handleRenderedLinkClick(previewLinkId);
      return;
    }

    if (wikilink) {
      const linkTarget = wikilink.split("#")[0].trim();
      if (linkTarget) void openNoteByQuery(linkTarget);
    }
  });
}

function renderFallbackHtml(html: string) {
  frame.hidden = true;
  fallbackDoc.hidden = false;
  fallbackDoc.innerHTML = html;
}

let fallbackBound = false;

function writeNativeFrame(
  snap: PreviewSnapshot,
  css: string,
  updateStylesOnly = false,
): boolean {
  const doc = frame.contentDocument;
  if (!doc) return false;
  try {
    frame.hidden = false;
    fallbackDoc.hidden = true;
    const bodyStyle = `${snap.bodyStyle || ""};margin:0;box-sizing:border-box;min-height:100%;overflow:auto;padding:18px 24px`;
    if (updateStylesOnly && doc.getElementById("ok-theme-style")) {
      doc.getElementById("ok-theme-style")!.textContent = css;
      doc.documentElement.style.cssText = snap.htmlStyle || "";
      doc.body.className = snap.bodyClasses || "";
      doc.body.style.cssText = bodyStyle;
      const viewEl = doc.body.firstElementChild;
      if (viewEl) viewEl.className = snap.viewClasses || "";
      return true;
    }
    doc.open();
    doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    doc.close();
    const styleEl = doc.createElement("style");
    styleEl.id = "ok-theme-style";
    styleEl.textContent = css;
    doc.head.append(styleEl);
    doc.documentElement.style.cssText = snap.htmlStyle || "";
    doc.body.className = snap.bodyClasses || "";
    doc.body.style.cssText = bodyStyle;
    const viewEl = doc.createElement("div");
    viewEl.className = snap.viewClasses || "";
    viewEl.innerHTML = snap.html || "";
    doc.body.append(viewEl);
    bindDocumentListeners(doc);
    return true;
  } catch {
    return false;
  }
}

function writeOfflineFrame(html: string) {
  const doc = frame.contentDocument;
  if (!doc) {
    renderFallbackHtml(html);
    if (!fallbackBound) {
      bindDocumentListeners(document, fallbackDoc);
      fallbackBound = true;
    }
    return;
  }
  try {
    frame.hidden = false;
    fallbackDoc.hidden = true;
    doc.open();
    doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    doc.close();
    const styleEl = doc.createElement("style");
    styleEl.id = "ok-theme-style";
    styleEl.textContent = offlineFrameStyles();
    doc.head.append(styleEl);
    doc.body.innerHTML = html;
    bindDocumentListeners(doc);
  } catch {
    renderFallbackHtml(html);
    if (!fallbackBound) {
      bindDocumentListeners(document, fallbackDoc);
      fallbackBound = true;
    }
  }
}

async function handleRenderedLinkClick(linkId: string) {
  try {
    const res = await app.callServerTool({
      name: "ui_open_in_obsidian",
      arguments: { renderId: currentRenderId, linkId },
    });
    if (res.isError) {
      setStatus(getToolErrorText(res, tr("Could not open the link.")), "error");
      return;
    }
    const meta = readToolPayload<{
      externalUrl?: string;
      vault?: string;
      path?: string;
      opened?: boolean;
      obsidianUri?: string;
    }>(res);
    if (meta.externalUrl) {
      await app.openLink({ url: meta.externalUrl });
      return;
    }
    if (meta.path && meta.vault) {
      await loadNote(meta.vault, meta.path);
    } else if (meta.obsidianUri && !meta.opened) {
      await app.openLink({ url: meta.obsidianUri });
    }
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), "error");
  }
}

async function openNoteByQuery(target: string) {
  try {
    const res = await app.callServerTool({
      name: "ui_search",
      arguments: { vault: currentVault || undefined, text: target, limit: 5 },
    });
    if (res.isError) {
      setStatus(getToolErrorText(res, tr("Could not search for the note.")), "error");
      return;
    }
    const meta = readToolPayload<{ items?: NoteItem[] }>(res);
    const hit =
      meta.items?.find(
        (i) =>
          i.path.toLowerCase() === `${target.toLowerCase()}.md` ||
          i.title.toLowerCase() === target.toLowerCase(),
      ) || meta.items?.[0];
    if (hit) {
      await loadNote(currentVault, hit.path);
    } else {
      setStatus(tr("Note “{0}” not found in the index.", target), "warn");
    }
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), "error");
  }
}

async function renderPreview(fresh = false, gen = loadGen, checkVersion = false) {
  if (!checkVersion) currentFileVersion = "";
  if (!currentPath) {
    emptyPanel.hidden = false;
    previewPanel.hidden = true;
    syncActionStates();
    return;
  }
  emptyPanel.hidden = true;
  previewPanel.hidden = false;
  syncActionStates();

  try {
    const res = await app.callServerTool({
      name: "ui_render",
      arguments: {
        vault: currentVault || undefined,
        path: currentPath,
        styleRevision: currentStyleRevision || undefined,
        contentRevision: fresh ? undefined : currentContentRevision || undefined,
        ifFileVersion: checkVersion ? currentFileVersion : undefined,
        width: Math.max(320, previewPanel.clientWidth || 800),
        fresh: fresh || undefined,
      },
    });
    if (gen !== loadGen) return;
    if (res.isError) {
      setStatus(getToolErrorText(res, tr("Could not render the note.")), "error");
      return;
    }

    const meta = readToolPayload<{
      mode?: "native" | "offline";
      fileUri?: string;
      resourceUri?: string;
      snapshot?: string;
      styles?: string;
      text?: string;
      revision?: string;
      fileVersion?: string;
      unchanged?: boolean;
    }>(res);
    if (meta.unchanged) return;
    if (meta.fileUri) currentFileUri = meta.fileUri;
    if (meta.resourceUri) currentResourceUri = meta.resourceUri;
    syncActionStates();

    if (meta.mode === "native" && meta.snapshot) {
      setModeBadge(true);
      const snap = JSON.parse(await gunzipText(meta.snapshot)) as PreviewSnapshot & {
        renderId?: string;
        contentRevision?: string;
      };
      if (gen !== loadGen) return;
      if (meta.styles) {
        currentStyleCss = await gunzipText(meta.styles);
        if (gen !== loadGen) return;
        currentStyleRevision = snap.styleRevision;
      }
      if (snap.renderId) currentRenderId = snap.renderId;
      if (snap.contentRevision) currentContentRevision = snap.contentRevision;
      const scrollY = frame.contentWindow?.scrollY || 0;
      let frameOk = true;
      if (snap.html) {
        frameOk = writeNativeFrame(snap, currentStyleCss, false);
      } else if (meta.styles) {
        frameOk = writeNativeFrame(snap, currentStyleCss, true);
      }
      if (!frameOk) {
        renderFallbackHtml(tr("<p>The host blocked the preview <code>iframe</code>. Switch to Edit or Source.</p>"));
        setStatus(tr("The current content security policy blocks nested iframes."), "warn");
      } else {
        if (checkVersion && snap.html) frame.contentWindow?.scrollTo(0, scrollY);
        currentFileVersion = meta.fileVersion || "";
        setStatus(snap.warnings?.join(" · ") || "", snap.warnings?.length ? "warn" : "status");
      }
      noteMetaEl.textContent = tr("{0} · {1} ms", snap.theme, snap.durationMs);
      return;
    }

    // Offline render fallback
    setModeBadge(false);
    currentRenderId = "";
    currentContentRevision = "";
    const text = meta.text || "";
    const offline = renderMarkdownOffline(text);
    const scrollY = frame.contentWindow?.scrollY || 0;
    writeOfflineFrame(offline.html);
    if (checkVersion) frame.contentWindow?.scrollTo(0, scrollY);
    currentFileVersion = meta.fileVersion || "";
    setStatus(offline.warnings.join(" · "), offline.warnings.length ? "warn" : "status");
    noteMetaEl.textContent = tr("Local rendering (Obsidian closed)");
  } catch (err) {
    if (gen !== loadGen) return;
    setStatus(err instanceof Error ? err.message : String(err), "error");
  }
}

async function loadSourceAndMountEditor(mountEditor: boolean, gen = loadGen) {
  if (!currentPath) return;
  syncActionStates();
  const res = await app.callServerTool({
    name: "ui_read_source",
    arguments: { vault: currentVault || undefined, path: currentPath },
  });
  if (gen !== loadGen) return;
  if (res.isError) {
    setStatus(getToolErrorText(res, tr("Could not read the source.")), "error");
    return;
  }
  const meta = readToolPayload<{
    text: string;
    revision: string;
    fileUri?: string;
    resourceUri?: string;
  }>(res);
  if (meta.fileUri) currentFileUri = meta.fileUri;
  if (meta.resourceUri) currentResourceUri = meta.resourceUri;
  syncActionStates();
  currentSourceText = meta.text;
  currentSourceRevision = meta.revision;
  dirty = false;
  saveStateEl.textContent = tr("Saved");
  sourcePre.textContent = meta.text;

  if (mountEditor) {
    const editorCallbacks = {
      onChange: () => {
        dirty = true;
        saveStateEl.textContent = tr("Unsaved changes…");
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => void saveCurrentEdit(), 1200);
      },
      onSaveShortcut: () => void saveCurrentEdit(),
    };
    if (!editorHandle) {
      saveStateEl.textContent = tr("Loading CodeMirror 6…");
      try {
        const mod = await loadEditorModule();
        if (gen !== loadGen) return;
        editorHandle = mod.createMarkdownEditor(editorHost, currentSourceText, editorCallbacks);
        saveStateEl.textContent = tr("Saved");
      } catch {
        if (gen !== loadGen) return;
        editorHandle = createFallbackTextareaEditor(editorHost, currentSourceText, editorCallbacks);
        saveStateEl.textContent = tr("Basic editor (CSP)");
      }
    } else {
      editorHandle.setText(meta.text);
    }
  }
}

async function saveCurrentEdit(): Promise<boolean> {
  if (savingPromise) {
    saveQueued = true;
    return savingPromise;
  }
  const run = (async (): Promise<boolean> => {
    clearTimeout(autosaveTimer);
    let ok = true;
    do {
      saveQueued = false;
      if (!editorHandle || !currentPath) break;
      const targetVault = currentVault;
      const targetPath = currentPath;
      const nextText = editorHandle.getText();
      if (!dirty && nextText === currentSourceText) break;
      saveStateEl.textContent = tr("Saving…");
      try {
        const res = await app.callServerTool({
          name: "ui_save_source",
          arguments: {
            vault: targetVault || undefined,
            path: targetPath,
            text: nextText,
            expectedRevision: currentSourceRevision || undefined,
          },
        });
        if (res.isError) {
          saveStateEl.textContent = tr("Save failed");
          setStatus(getToolErrorText(res, tr("Could not save the note.")), "error");
          ok = false;
          break;
        }
        const meta = readToolPayload<{ revision: string }>(res);
        currentSourceText = nextText;
        currentSourceRevision = meta.revision;
        currentContentRevision = "";
        sourcePre.textContent = nextText;
        if (
          currentVault === targetVault &&
          currentPath === targetPath &&
          editorHandle?.getText() === nextText
        ) {
          dirty = false;
          saveStateEl.textContent = tr("Saved");
        } else if (currentVault === targetVault && currentPath === targetPath) {
          dirty = true;
          saveQueued = true;
        }
        setStatus("");
      } catch (err) {
        saveStateEl.textContent = tr("Save failed");
        setStatus(err instanceof Error ? err.message : String(err), "error");
        ok = false;
        break;
      }
    } while (saveQueued);
    return ok;
  })().finally(() => {
    savingPromise = null;
  });
  savingPromise = run;
  return run;
}

async function switchMode(next: ViewMode) {
  if (!currentPath && next !== "preview") return;
  if (currentMode === "edit" && dirty) {
    const ok = await saveCurrentEdit();
    if (!ok) return;
  }
  const gen = ++loadGen;
  currentMode = next;
  for (const btn of tabButtons) {
    btn.setAttribute("aria-selected", btn.dataset.mode === next ? "true" : "false");
  }
  previewPanel.hidden = next !== "preview" || !currentPath;
  editPanel.hidden = next !== "edit" || !currentPath;
  sourcePanel.hidden = next !== "source" || !currentPath;
  emptyPanel.hidden = Boolean(currentPath);
  selectionBar.hidden = true;
  syncActionStates();

  if (!currentPath) return;
  if (next === "preview") await renderPreview(false, gen);
  else if (next === "edit") await loadSourceAndMountEditor(true, gen);
  else if (next === "source") await loadSourceAndMountEditor(false, gen);
}

async function loadNote(vault: string, notePath: string, mode = currentMode) {
  if (currentMode === "edit" && dirty) {
    const ok = await saveCurrentEdit();
    if (!ok) return;
  }
  clearTimeout(autosaveTimer);
  dirty = false;
  currentVault = vault;
  currentPath = notePath;
  currentFileVersion = "";
  currentFileUri = "";
  currentResourceUri = "";
  currentContentRevision = "";
  currentRenderId = "";
  if (vaultSelect.value !== vault && vault) vaultSelect.value = vault;
  syncActionStates();
  await switchMode(mode);
}

async function populateVaults(initialVault?: string, initialPath?: string, generation = resultGeneration) {
  try {
    const res = await app.callServerTool({ name: "ui_vaults", arguments: {} });
    if (generation !== resultGeneration) return;
    if (res.isError) {
      setStatus(getToolErrorText(res, tr("Could not list vaults.")), "error");
      return;
    }
    const meta = readToolPayload<{
      vaults?: VaultEntry[];
      defaultVault?: string | null;
      activePath?: string | null;
      companionOnline?: boolean;
      recent?: NoteItem[];
    }>(res);
    const vaults = meta.vaults || [];
    const vAlias = renderVaultOptions(vaultSelect, vaults, initialVault || meta.defaultVault);
    if (typeof meta.companionOnline === "boolean") {
      setModeBadge(meta.companionOnline);
    }
    currentVault = vAlias;
    renderRecentList(vAlias && vAlias === meta.defaultVault ? meta.recent : []);
    const p = initialPath;
    syncActionStates();
    if (vAlias && p) {
      await loadNote(vAlias, p);
    }
  } catch (err) {
    if (generation !== resultGeneration) return;
    currentVault = renderVaultOptions(vaultSelect, []);
    syncActionStates();
    setStatus(
      tr("Could not initialize vaults: {0}", err instanceof Error ? err.message : String(err)),
      "error",
    );
  }
}

function updateSearchHighlight() {
  const buttons = [...searchResults.querySelectorAll<HTMLButtonElement>(".search-item")];
  buttons.forEach((btn, idx) => {
    const selected = idx === activeSearchIndex;
    btn.setAttribute("aria-selected", selected ? "true" : "false");
    if (selected) btn.scrollIntoView({ block: "nearest" });
  });
}

async function runQuickSearch(query: string) {
  if (!currentVault) return;
  const gen = ++searchGen;
  try {
    const res = await app.callServerTool({
      name: "ui_search",
      arguments: { vault: currentVault || undefined, text: query, limit: 15 },
    });
    if (gen !== searchGen) return;
    if (res.isError) {
      searchResults.hidden = true;
      return;
    }
    const meta = readToolPayload<{ items?: NoteItem[] }>(res);
    searchResults.innerHTML = "";
    const items = meta.items || [];
    currentSearchItems = items;
    activeSearchIndex = items.length ? 0 : -1;

    if (!items.length) {
      if (query.trim()) {
        const empty = document.createElement("div");
        empty.className = "search-empty";
        empty.textContent = tr("No results");
        searchResults.append(empty);
        searchResults.hidden = false;
      } else {
        searchResults.hidden = true;
      }
      return;
    }

    for (const [idx, item] of items.entries()) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "search-item";
      btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
      const t = document.createElement("span");
      t.className = "search-item-title";
      t.textContent = item.title;
      const p = document.createElement("span");
      p.className = "search-item-path";
      p.textContent = item.path;
      btn.append(t, p);
      btn.addEventListener("mouseenter", () => {
        activeSearchIndex = idx;
        updateSearchHighlight();
      });
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        searchResults.hidden = true;
        void loadNote(currentVault, item.path);
      });
      searchResults.append(btn);
    }
    searchResults.hidden = false;
  } catch {
    currentSearchItems = [];
    activeSearchIndex = -1;
    searchResults.hidden = true;
  }
}

async function refreshRecentForVault(vaultAlias: string) {
  try {
    const res = await app.callServerTool({
      name: "ui_search",
      arguments: { vault: vaultAlias, text: "", limit: 10 },
    });
    if (res.isError || currentVault !== vaultAlias) return;
    const meta = readToolPayload<{ items?: NoteItem[] }>(res);
    renderRecentList(meta.items);
  } catch {
    // Non-fatal.
  }
}

tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const m = btn.dataset.mode as ViewMode;
    if (m) void switchMode(m);
  });
});

vaultSelect.addEventListener("change", () => {
  void (async () => {
    const nextVault = vaultSelect.value;
    if (currentMode === "edit" && dirty) {
      const ok = await saveCurrentEdit();
      if (!ok) {
        vaultSelect.value = currentVault;
        return;
      }
    }
    clearTimeout(autosaveTimer);
    dirty = false;
    loadGen++;
    currentVault = nextVault;
    currentPath = "";
    currentFileUri = "";
    currentResourceUri = "";
    currentMode = "preview";
    for (const btn of tabButtons) {
      btn.setAttribute("aria-selected", btn.dataset.mode === "preview" ? "true" : "false");
    }
    currentContentRevision = "";
    currentRenderId = "";
    currentSourceRevision = "";
    currentSourceText = "";
    setStatus("");
    previewPanel.hidden = true;
    editPanel.hidden = true;
    sourcePanel.hidden = true;
    emptyPanel.hidden = false;
    selectionBar.hidden = true;
    syncActionStates();
    searchGen++;
    searchResults.hidden = true;
    renderRecentList([]);
    if (nextVault) void refreshRecentForVault(nextVault);
  })();
});

searchInput.addEventListener("focus", () => void runQuickSearch(searchInput.value));
searchInput.addEventListener("blur", () => {
  setTimeout(() => {
    searchResults.hidden = true;
  }, 150);
});
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void runQuickSearch(searchInput.value), 160);
});
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    searchResults.hidden = true;
    searchInput.blur();
    return;
  }
  if (searchResults.hidden || !currentSearchItems.length) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    activeSearchIndex = (activeSearchIndex + 1) % currentSearchItems.length;
    updateSearchHighlight();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    activeSearchIndex =
      (activeSearchIndex - 1 + currentSearchItems.length) % currentSearchItems.length;
    updateSearchHighlight();
  } else if (e.key === "Enter" && activeSearchIndex >= 0) {
    e.preventDefault();
    const chosen = currentSearchItems[activeSearchIndex];
    if (chosen) {
      searchResults.hidden = true;
      void loadNote(currentVault, chosen.path);
    }
  }
});

async function checkVisiblePreview() {
  if (document.hidden || currentMode !== "preview" || !currentPath || !currentFileVersion || checkingVersion) return;
  checkingVersion = true;
  try {
    await renderPreview(false, loadGen, true);
  } finally {
    checkingVersion = false;
  }
}
window.setInterval(checkVisiblePreview, 5000);
document.addEventListener("visibilitychange", checkVisiblePreview);

refreshBtn.addEventListener("click", () => {
  void (async () => {
    if (!currentPath) return;
    if (currentMode === "preview") {
      currentContentRevision = "";
      const gen = ++loadGen;
      await renderPreview(true, gen);
      return;
    }
    if (currentMode === "edit" && dirty) {
      const ok = await saveCurrentEdit();
      if (!ok) return;
    }
    const gen = ++loadGen;
    await loadSourceAndMountEditor(currentMode === "edit", gen);
  })();
});
saveBtn.addEventListener("click", () => void saveCurrentEdit());

openIdeBtn.addEventListener("click", async () => {
  if (!currentFileUri) return;
  try {
    const schema = {
      safeParse: (data: unknown) => ({
        success: true as const,
        data: (data && typeof data === "object" ? data : {}) as { isError?: boolean },
      }),
    } as unknown as Parameters<typeof app.request>[1];
    const result = (await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri: currentFileUri },
      } as unknown as Parameters<typeof app.request>[0],
      schema,
    )) as { isError?: boolean };
    if (result?.isError) {
      ideToggleSupported = false;
      syncActionStates();
    }
  } catch {
    ideToggleSupported = false;
    syncActionStates();
  }
});

openBtn.addEventListener("click", async () => {
  if (!currentPath) return;
  try {
    const res = await app.callServerTool({
      name: "ui_open_in_obsidian",
      arguments: { vault: currentVault || undefined, path: currentPath },
    });
    if (res.isError) {
      setStatus(getToolErrorText(res, tr("Could not open the note in Obsidian.")), "error");
      return;
    }
    const meta = readToolPayload<{ opened?: boolean; obsidianUri?: string }>(res);
    if (!meta.opened && meta.obsidianUri) {
      await app.openLink({ url: meta.obsidianUri });
    }
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), "error");
  }
});

sendContextBtn.addEventListener("click", async () => {
  if (!activeSelection || !currentPath) return;
  const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
  const resourceUri = currentResourceUri || noteResourceUri(currentVault, currentPath);
  const fileCtx = {
    vault: currentVault,
    path: currentPath,
    uri: resourceUri,
    revision: currentSourceRevision || currentContentRevision,
  };
  try {
    if (caps?.updateModelContext) {
      await app.updateModelContext({
        content: [
          { type: "text", text: formatSelectionContext(fileCtx, activeSelection) },
          {
            type: "resource_link",
            uri: resourceUri,
            name: currentPath,
            mimeType: "text/markdown",
          },
        ],
      });
      setStatus(tr("Selection added to model context."));
    } else if (caps?.message) {
      await app.sendMessage(buildOpenAIContextDraft(fileCtx, activeSelection));
      setStatus(tr("Selection added to chat draft."));
    }
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), "error");
  }
});

document.addEventListener("selectionchange", () => {
  if (currentMode === "source" || (currentMode === "preview" && !fallbackDoc.hidden)) {
    updateSelectionUi();
  }
});

let resultGeneration = 0;

app.ontoolresult = (params) => {
  ++resultGeneration;
  const sc = params.structuredContent as
    | {
        vault?: string;
        path?: string | null;
        mode?: "reader" | "workspace";
        vaults?: VaultEntry[];
        companionOnline?: boolean;
        recent?: NoteItem[];
      }
    | undefined;
  if (!sc) return;
  const reader = sc.mode === "reader";
  document.body.classList.toggle("note-reader", reader);
  const host = app.getHostContext();
  if (reader && (!host?.displayMode || host.displayMode === "inline")) {
    const bounds = host?.containerDimensions;
    const maxHeight = bounds && "maxHeight" in bounds ? bounds.maxHeight : undefined;
    void app.sendSizeChanged({ height: Math.min(520, maxHeight ?? 520) }).catch(() => {});
  }
  const toolbar = document.querySelector<HTMLElement>("header.toolbar")!;
  if (reader) toolbar.prepend(subbarEl);
  else toolbar.after(subbarEl);
  if (sc.vaults?.length) {
    const vAlias = renderVaultOptions(vaultSelect, sc.vaults, sc.vault);
    if (!vAlias) {
      vaultSelect.dispatchEvent(new Event("change"));
      return;
    }
    if (!sc.path) currentVault = vAlias;
    if (typeof sc.companionOnline === "boolean") {
      setModeBadge(sc.companionOnline);
    }
    renderRecentList(sc.recent);
    syncActionStates();
    if (sc.path) {
      void loadNote(vAlias, sc.path, reader ? "preview" : currentMode);
    }
    return;
  }
  if (sc.vault) {
    void populateVaults(sc.vault, sc.path || undefined);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) {
    document.documentElement.dataset.theme = ctx.theme;
    applyDocumentTheme(ctx.theme);
    if (
      modeBadge.dataset.mode === "offline" &&
      currentMode === "preview" &&
      currentPath
    ) {
      const styleEl = frame.contentDocument?.getElementById("ok-theme-style");
      if (styleEl) styleEl.textContent = offlineFrameStyles();
    }
  }
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  syncActionStates();
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      document.documentElement.dataset.theme = ctx.theme;
      applyDocumentTheme(ctx.theme);
    }
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (!resultGeneration) await populateVaults();
  } catch (err) {
    setStatus(
      tr("Could not connect to the host: {0}", err instanceof Error ? err.message : String(err)),
      "error",
    );
  }
}

void init();
