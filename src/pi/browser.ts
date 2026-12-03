import { tr } from "../core/i18n";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  Key, matchesKey, truncateToWidth, type TuiMouseEvent, type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { canonicalAnchor, extractOutline, parseFrontmatter, type HeadingEntry } from "../core/markdown";
import { normalizeRelPath, readTextExact, vaultFile } from "../core/paths";
import { listVaults, resolveVault, type VaultInfo } from "../core/vaults";
import {
  listRecentNotes,
  queryGraph,
  searchVault,
  syncVault,
  vaultIndexStats,
} from "../index/store";
import { getCompanionHealth, openInCompanion } from "../server/bridge";
import { NotePreview } from "./note-preview";

export type ListTab = "notes" | "unresolved" | "orphans";

interface NoteListRow {
  path: string;
  title: string;
  subtitle?: string;
}

interface UnresolvedRow {
  source: string;
  target: string;
  reason: string;
}

interface ListScreen {
  kind: "list";
  tab: ListTab;
  cursor: number;
  loaded: boolean;
  notes: NoteListRow[];
  unresolved: UnresolvedRow[];
  orphans: NoteListRow[];
}

interface LinkEntry {
  kind: "outgoing" | "backlink";
  path: string;
  raw: string;
  resolved: boolean;
}

interface NoteScreen {
  kind: "note";
  vault: string;
  path: string;
  section?: string;
  sectionStartLine: number;
  preview: NotePreview;
  frontmatterEntries: Array<[string, unknown]>;
  links: LinkEntry[];
  headings: HeadingEntry[];
  panel: "text" | "links" | "outline";
  panelCursors: { links: number; outline: number };
  scroll: number;
}

type Screen = ListScreen | NoteScreen;

export interface ObsidianBrowserOptions {
  theme: Theme;
  rows: () => number;
  requestRender: () => void;
  done: (insert?: string) => void;
  initialVault?: string;
  initialQuery?: string;
  initialPath?: string;
  initialSection?: string;
  cwd?: string;
}

export class ObsidianBrowser {
  readonly capturesViewportInput = true;
  private readonly stack: Screen[] = [];
  private readonly vaults: VaultInfo[];
  private vaultIdx = 0;
  private searchQuery = "";
  private searching = false;
  private loading = false;
  private generation = 0;
  private disposed = false;
  private statusMsg = "";
  private errorMsg = "";
  private companionOnline = false;
  private indexStats: { notes: number; links: number; tags: number } | null = null;
  private metaVaultAlias: string | null = null;
  private lastWidth = 80;

  constructor(private readonly options: ObsidianBrowserOptions) {
    this.vaults = Object.values(listVaults(true));
    const picked = resolveVault(options.initialVault, options.cwd);
    this.vaultIdx = this.vaults.findIndex(v => v.alias === picked.alias);

    if (options.initialQuery) {
      this.searchQuery = options.initialQuery;
    }

    this.stack.push({
      kind: "list",
      tab: "notes",
      cursor: 0,
      loaded: false,
      notes: [],
      unresolved: [],
      orphans: [],
    });

    if (options.initialPath && this.currentVault) {
      this.stack.push(this.createNoteScreen(this.currentVault.alias, options.initialPath, options.initialSection));
    }

    void this.load();
  }

  private get currentVault(): VaultInfo | undefined {
    return this.vaults[this.vaultIdx];
  }

  private get screen(): Screen {
    return this.stack[this.stack.length - 1];
  }

  private get bodyHeight(): number {
    return Math.max(5, this.options.rows() - 6);
  }

  private get pageSize(): number {
    return Math.max(3, this.bodyHeight - 3);
  }

  dispose(): void {
    this.disposed = true;
  }

  private close(insert?: string): void {
    this.dispose();
    this.options.done(insert);
  }

  private requestRender(): void {
    if (!this.disposed) this.options.requestRender();
  }

  private async load(
    forceSync = false,
    refreshMeta = forceSync || this.metaVaultAlias !== this.currentVault?.alias,
  ): Promise<void> {
    const gen = ++this.generation;
    const vault = this.currentVault;
    if (!vault) {
      this.errorMsg = tr("No Obsidian vaults found in obsidian.json.");
      this.requestRender();
      return;
    }

    this.loading = true;
    this.errorMsg = "";
    this.requestRender();

    try {
      if (forceSync) {
        await syncVault(vault, true);
      }
      if (refreshMeta) {
        const [stats, online] = await Promise.all([
          vaultIndexStats(vault, forceSync),
          getCompanionHealth(vault.path),
        ]);
        if (gen !== this.generation || this.disposed) return;
        this.indexStats = stats;
        this.companionOnline = online;
        this.metaVaultAlias = vault.alias;
      }

      const screen = this.screen;
      if (screen.kind === "list") {
        await this.loadList(vault, screen, gen);
      } else {
        await this.loadNote(vault, screen, gen);
      }
    } catch (err) {
      if (gen === this.generation && !this.disposed) {
        this.errorMsg = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (gen === this.generation && !this.disposed) {
        this.loading = false;
        this.requestRender();
      }
    }
  }

  private async loadList(
    vault: VaultInfo,
    screen: ListScreen,
    gen: number,
  ): Promise<void> {
    if (screen.tab === "notes") {
      if (this.searchQuery.trim()) {
        const res = await searchVault(vault, {
          text: this.searchQuery.trim(),
          limit: 60,
          context_length: 80,
        });
        if (gen !== this.generation || this.disposed) return;
        screen.notes = res.results.map((r) => ({
          path: r.path,
          title: r.title,
          subtitle: r.context?.[0]?.replace(/\s+/g, " "),
        }));
      } else {
        const recent = await listRecentNotes(vault, 60);
        if (gen !== this.generation || this.disposed) return;
        screen.notes = recent.map((r) => ({
          path: r.path,
          title: r.title,
        }));
      }
      screen.loaded = true;
      screen.cursor = Math.min(screen.cursor, Math.max(0, screen.notes.length - 1));
      return;
    }

    if (screen.tab === "unresolved") {
      const res = (await queryGraph(vault, {
        action: "unresolved",
        limit: 120,
      })) as { unresolved?: UnresolvedRow[] };
      if (gen !== this.generation || this.disposed) return;
      screen.unresolved = res.unresolved || [];
      screen.loaded = true;
      screen.cursor = Math.min(screen.cursor, Math.max(0, screen.unresolved.length - 1));
      return;
    }

    const res = (await queryGraph(vault, {
      action: "orphans",
      limit: 120,
    })) as { orphans?: Array<{ path: string; title: string }> };
    if (gen !== this.generation || this.disposed) return;
    screen.orphans = (res.orphans || []).map((o) => ({
      path: o.path,
      title: o.title,
    }));
    screen.loaded = true;
    screen.cursor = Math.min(screen.cursor, Math.max(0, screen.orphans.length - 1));
  }

  private async loadNote(
    fallbackVault: VaultInfo,
    screen: NoteScreen,
    gen: number,
  ): Promise<void> {
    const v = resolveVault(screen.vault, this.options.cwd) ?? fallbackVault;
    const rel = normalizeRelPath(screen.path);
    const abs = vaultFile(v.path, rel);
    const raw = await readTextExact(abs);
    if (gen !== this.generation || this.disposed) return;

    const parsed = parseFrontmatter(raw);
    screen.path = rel;
    screen.frontmatterEntries = Object.entries(parsed.frontmatter);
    screen.headings = extractOutline(raw).headingEntries;
    if (screen.section !== undefined) {
      const target = screen.section;
      const anchor = canonicalAnchor(target);
      const exactLine = screen.headings.findIndex((heading) =>
        heading.path === target && heading.line === screen.sectionStartLine,
      );
      const exactPath = exactLine >= 0 ? exactLine : screen.headings.findIndex((heading) => heading.path === target);
      const match = exactPath >= 0 ? exactPath : screen.headings.findIndex((heading) =>
        heading.title === target || (anchor !== "" && canonicalAnchor(heading.title) === anchor),
      );
      if (match < 0) {
        screen.preview.setSource("");
        throw new Error(tr("Section not found — {0}", target));
      }
      const heading = screen.headings[match];
      const next = screen.headings.slice(match + 1).find((entry) => entry.level <= heading.level);
      screen.sectionStartLine = heading.line;
      const section = parsed.body.split(/\r?\n/).slice(heading.line - 1, next && next.line - 1);
      screen.preview.setSource(section.join("\n"));
    } else {
      screen.preview.setSource(parsed.body);
    }

    const [outRes, backRes] = await Promise.all([
      queryGraph(v, { action: "outgoing", path: rel, limit: 60 }) as Promise<{
        outgoing?: Array<{ raw_target: string; resolved_path: string | null }>;
      }>,
      queryGraph(v, { action: "backlinks", path: rel, limit: 60 }) as Promise<{
        backlinks?: Array<{ source: string; raw_target: string }>;
      }>,
    ]);
    if (gen !== this.generation || this.disposed) return;

    const links: LinkEntry[] = [];
    for (const o of outRes.outgoing || []) {
      if (o.resolved_path) {
        links.push({
          kind: "outgoing",
          path: o.resolved_path,
          raw: o.raw_target,
          resolved: true,
        });
      }
    }
    for (const b of backRes.backlinks || []) {
      links.push({
        kind: "backlink",
        path: b.source,
        raw: b.raw_target,
        resolved: true,
      });
    }
    screen.links = links;
    screen.panelCursors.links = Math.min(screen.panelCursors.links, Math.max(0, links.length - 1));
    screen.panelCursors.outline = Math.min(screen.panelCursors.outline, Math.max(0, screen.headings.length - 1));
  }

  private createNoteScreen(vault: string, path: string, section?: string, sectionStartLine = 1): NoteScreen {
    return {
      kind: "note",
      vault,
      path,
      section,
      sectionStartLine,
      preview: new NotePreview(),
      frontmatterEntries: [],
      links: [],
      headings: [],
      panelCursors: { links: 0, outline: 0 },
      panel: "text",
      scroll: 0,
    };
  }

  private openNote(vault: string, path: string, heading?: HeadingEntry): void {
    this.statusMsg = "";
    this.stack.push(this.createNoteScreen(vault, path, heading?.path, heading?.line));
    void this.load();
  }

  private back(): void {
    if (this.stack.length <= 1) {
      this.close();
      return;
    }
    this.stack.pop();
    this.generation++;
    this.loading = false;
    this.errorMsg = "";
    this.statusMsg = "";
    const top = this.screen;
    if (top.kind === "list" && !top.loaded) {
      void this.load();
      return;
    }
    this.requestRender();
  }

  private listCount(screen: ListScreen): number {
    if (screen.tab === "notes") return screen.notes.length;
    if (screen.tab === "unresolved") return screen.unresolved.length;
    return screen.orphans.length;
  }

  private selectedListPath(screen: ListScreen): string | undefined {
    if (screen.tab === "notes") return screen.notes[screen.cursor]?.path;
    if (screen.tab === "unresolved") return screen.unresolved[screen.cursor]?.source;
    return screen.orphans[screen.cursor]?.path;
  }

  private moveCursor(delta: number): void {
    const screen = this.screen;
    const clamp = (val: number, max: number) => Math.max(0, Math.min(val, Math.max(0, max)));
    if (screen.kind === "list") {
      screen.cursor = clamp(screen.cursor + delta, this.listCount(screen) - 1);
    } else if (screen.panel !== "text") {
      const count = screen.panel === "outline" ? screen.headings.length : screen.links.length;
      screen.panelCursors[screen.panel] = clamp(screen.panelCursors[screen.panel] + delta, count - 1);
    } else {
      screen.scroll = clamp(
        screen.scroll + delta,
        screen.preview.render(this.lastWidth).length - this.pageSize,
      );
    }
    this.requestRender();
  }

  private async triggerOpenInObsidian(): Promise<void> {
    const screen = this.screen;
    const vault =
      screen.kind === "note"
        ? resolveVault(screen.vault, this.options.cwd)
        : this.currentVault;
    const rel =
      screen.kind === "note" ? screen.path : this.selectedListPath(screen);
    if (!vault || !rel) return;

    try {
      const abs = vaultFile(vault.path, rel);
      const ok = await openInCompanion(vault.path, abs);
      this.statusMsg = ok
        ? tr("Opened in Obsidian: {0}", rel)
        : tr("Obsidian Desktop is not running (obsidian://open?vault={0}&file={1})", encodeURIComponent(vault.name), encodeURIComponent(rel));
    } catch (err) {
      this.statusMsg = err instanceof Error ? err.message : String(err);
    }
    this.requestRender();
  }

  private switchTab(tab: ListTab): void {
    const screen = this.screen;
    if (screen.kind !== "list" || screen.tab === tab) return;
    screen.tab = tab;
    screen.cursor = 0;
    this.statusMsg = "";
    void this.load();
  }

  private cycleVault(): void {
    if (this.vaults.length <= 1) return;
    this.vaultIdx = (this.vaultIdx + 1) % this.vaults.length;
    this.metaVaultAlias = null;
    while (this.stack.length > 1) this.stack.pop();
    const screen = this.screen;
    if (screen.kind === "list") {
      screen.cursor = 0;
      screen.loaded = false;
    }
    this.statusMsg = "";
    void this.load(false, true);
  }

  handleInput(data: string): void {
    const screen = this.screen;

    if (matchesKey(data, Key.pageUp)) return this.moveCursor(-this.pageSize);
    if (matchesKey(data, Key.pageDown)) return this.moveCursor(this.pageSize);

    if (this.searching && screen.kind === "list") {
      if (matchesKey(data, Key.escape)) {
        this.searching = false;
        this.searchQuery = "";
        screen.cursor = 0;
        void this.load();
        return;
      }
      if (matchesKey(data, Key.enter)) {
        this.searching = false;
        void this.load();
        return;
      }
      if (matchesKey(data, Key.backspace)) {
        if (this.searchQuery.length > 0) {
          this.searchQuery = this.searchQuery.slice(0, -1);
          screen.cursor = 0;
          void this.load();
        } else {
          this.searching = false;
          this.requestRender();
        }
        return;
      }
      if (!data.startsWith("\x1b")) {
        const clean = data.replace(/[\x00-\x1f\x7f]/g, "");
        if (clean) {
          this.searchQuery += clean;
          screen.cursor = 0;
          void this.load();
        }
      }
      return;
    }

    if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
      return this.back();
    }
    if (screen.kind === "note" && matchesKey(data, Key.backspace)) {
      return this.back();
    }
    if (matchesKey(data, Key.up) || matchesKey(data, "k")) return this.moveCursor(-1);
    if (matchesKey(data, Key.down) || matchesKey(data, "j")) return this.moveCursor(1);
    if (matchesKey(data, Key.home)) return this.moveCursor(-1_000_000);
    if (matchesKey(data, Key.end)) return this.moveCursor(1_000_000);

    if (matchesKey(data, "r")) {
      void this.load(screen.kind === "list", true);
      return;
    }
    if (matchesKey(data, "o")) {
      void this.triggerOpenInObsidian();
      return;
    }

    if (screen.kind === "list") {
      if (matchesKey(data, "/")) {
        this.searching = true;
        screen.tab = "notes";
        this.requestRender();
        return;
      }
      if (matchesKey(data, Key.tab)) return this.cycleVault();
      if (matchesKey(data, "1")) return this.switchTab("notes");
      if (matchesKey(data, "2")) return this.switchTab("unresolved");
      if (matchesKey(data, "3")) return this.switchTab("orphans");
      if (matchesKey(data, "[")) {
        const order: ListTab[] = ["notes", "unresolved", "orphans"];
        const prev = order[(order.indexOf(screen.tab) + order.length - 1) % order.length];
        return this.switchTab(prev);
      }
      if (matchesKey(data, "]")) {
        const order: ListTab[] = ["notes", "unresolved", "orphans"];
        const next = order[(order.indexOf(screen.tab) + 1) % order.length];
        return this.switchTab(next);
      }
      if (matchesKey(data, Key.enter)) {
        const rel = this.selectedListPath(screen);
        if (rel && this.currentVault) this.openNote(this.currentVault.alias, rel);
        return;
      }
      if (matchesKey(data, "i")) {
        const rel = this.selectedListPath(screen);
        if (rel && this.currentVault) {
          this.close(`[vault=${this.currentVault.alias}] ${rel} `);
        }
        return;
      }
    } else {
      if (matchesKey(data, "b") || matchesKey(data, "h")) {
        const panel = matchesKey(data, "h") ? "outline" : "links";
        screen.panel = screen.panel === panel ? "text" : panel;
        this.requestRender();
        return;
      }
      if (matchesKey(data, Key.enter) && screen.panel !== "text") {
        if (screen.panel === "outline") {
          const heading = screen.headings[screen.panelCursors.outline];
          if (heading) this.openNote(screen.vault, screen.path, heading);
        } else {
          const entry = screen.links[screen.panelCursors.links];
          if (entry) this.openNote(screen.vault, entry.path);
        }
        return;
      }
      if (matchesKey(data, "i")) {
        this.close(`[vault=${screen.vault}] ${screen.path} `);
        return;
      }
      if (matchesKey(data, "c")) {
        const { startLine, text: snippet } = screen.preview.sourceFragment(screen.scroll, this.lastWidth);
        const runs = snippet.match(/`+/g) || [];
        const maxRun = runs.reduce((m, r) => Math.max(m, r.length), 0);
        const fence = "`".repeat(Math.max(3, maxRun + 1));
        const block =
          `[vault=${screen.vault} path=${screen.path} L${screen.sectionStartLine + startLine - 1}]\n` +
          `${fence}markdown\n` +
          snippet +
          `\n${fence}\n`;
        this.close(block);
        return;
      }
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "wheel" || !event.wheelDelta || this.disposed) return undefined;
    this.moveCursor(event.wheelDelta);
    return { handled: true };
  }

  invalidate(): void {
    for (const screen of this.stack) {
      if (screen.kind === "note") screen.preview.invalidate();
    }
  }

  render(width: number): string[] {
    this.lastWidth = Math.max(1, width);
    const theme = this.options.theme;
    const w = this.lastWidth;
    const screen = this.screen;
    const vaultLabel =
      screen.kind === "note"
        ? screen.vault
        : this.currentVault
          ? `${this.currentVault.alias} (${this.currentVault.name})`
          : tr("no vaults");
    const statsStr = this.indexStats
      ? tr(" · {0} notes, {1} links", this.indexStats.notes, this.indexStats.links)
      : "";
    const compStr = this.companionOnline
      ? theme.fg("success", " ● Obsidian Live")
      : theme.fg("dim", " ○ " + tr("Offline"));

    const header =
      theme.fg("toolTitle", theme.bold("Obsidian ")) +
      theme.fg("accent", vaultLabel) +
      theme.fg("muted", statsStr) +
      compStr;

    const body =
      screen.kind === "list"
        ? this.renderListBody(screen, w)
        : this.renderNoteBody(screen, w);

    const statusLine = this.errorMsg
      ? theme.fg("error", `⚠ ${this.errorMsg}`)
      : this.statusMsg
        ? theme.fg("accent", this.statusMsg)
        : this.loading
          ? theme.fg("dim", tr("Loading index…"))
          : theme.fg("dim", tr("Ready"));

    const hints =
      screen.kind === "list"
        ? tr("↑↓/jk · PgUp/PgDn · Enter open · / search · Tab vault · 1/2/3 tabs · i path · o in Obsidian · r refresh · Esc exit")
        : tr("↑↓/PgUp/PgDn · h outline · b links ({0}) · i path · c excerpt · o in Obsidian · r refresh · Esc back", screen.links.length);

    return [header, ...body, statusLine, theme.fg("dim", hints)].map((line) =>
      truncateToWidth(line, w),
    );
  }

  private renderListBody(screen: ListScreen, width: number): string[] {
    const theme = this.options.theme;
    const tabs: Array<[ListTab, string]> = [
      ["notes", tr("1:Notes")],
      ["unresolved", tr("2:Broken links")],
      ["orphans", tr("3:Orphans")],
    ];
    const tabBar = tabs
      .map(([id, label]) =>
        id === screen.tab
          ? theme.fg("accent", theme.bold(`[${label}]`))
          : theme.fg("dim", ` ${label} `),
      )
      .join(" ");

    const searchBar = this.searching
      ? theme.fg("warning", tr("Search> {0}█", this.searchQuery))
      : this.searchQuery
        ? theme.fg("muted", tr("Filter: \"{0}\" (/ edit, Esc clear)", this.searchQuery))
        : theme.fg("dim", tr("Press / to search with FTS5"));

    const lines: string[] = [tabBar, searchBar, theme.fg("dim", "─".repeat(Math.min(width, 90)))];
    const rowsCap = this.pageSize;

    const rows: Array<{ main: string; sub?: string }> =
      screen.tab === "notes"
        ? screen.notes.map((n) => ({ main: n.path, sub: n.subtitle }))
        : screen.tab === "unresolved"
          ? screen.unresolved.map((u) => ({
              main: `${u.source} → [[${u.target}]]`,
              sub: u.reason,
            }))
          : screen.orphans.map((o) => ({ main: o.path, sub: o.title }));

    if (!rows.length) {
      lines.push(theme.fg("dim", tr("  (empty)")));
    } else {
      const half = Math.floor(rowsCap / 2);
      const start = Math.max(0, Math.min(screen.cursor - half, Math.max(0, rows.length - rowsCap)));
      const slice = rows.slice(start, start + rowsCap);
      slice.forEach((row, idx) => {
        const realIdx = start + idx;
        const selected = realIdx === screen.cursor;
        const prefix = selected ? theme.fg("accent", "▸ ") : "  ";
        const label = selected ? theme.fg("accent", theme.bold(row.main)) : row.main;
        const extra = row.sub ? theme.fg("dim", ` — ${row.sub}`) : "";
        lines.push(`${prefix}${label}${extra}`);
      });
    }

    while (lines.length < this.bodyHeight) lines.push("");
    return lines.slice(0, this.bodyHeight);
  }

  private renderNoteBody(screen: NoteScreen, width: number): string[] {
    const theme = this.options.theme;
    const titleBar =
      theme.fg("accent", theme.bold(screen.path)) +
      (screen.panel === "links" ? theme.fg("warning", tr(" [Links — Enter follow, b text]")) : "") +
      (screen.panel === "outline" ? theme.fg("warning", tr(" [Outline — Enter open, h text]")) : "");

    const propsPreview = screen.frontmatterEntries
      .slice(0, 5)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v ?? "")}`)
      .join(" | ");
    const propsLine = propsPreview
      ? theme.fg("muted", `YAML: ${propsPreview}`)
      : theme.fg("dim", tr("YAML: (no frontmatter)"));

    const lines: string[] = [
      titleBar,
      propsLine,
      theme.fg("dim", "─".repeat(Math.min(width, 90))),
    ];
    const bodyCap = this.pageSize;
    const preview = screen.preview.render(width);
    screen.scroll = Math.min(screen.scroll, Math.max(0, preview.length - bodyCap));

    if (screen.panel !== "text") {
      const outline = screen.panel === "outline";
      const cursor = screen.panelCursors[screen.panel];
      const rows = outline
        ? screen.headings.map((heading) => `${"  ".repeat(heading.level - 1)}${heading.title}`)
        : screen.links.map((link) =>
          (link.kind === "backlink" ? theme.fg("success", "← ") : theme.fg("accent", "→ ")) + link.path,
        );
      if (!rows.length) {
        lines.push(theme.fg("dim", outline ? tr("  No headings in this note.") : tr("  No incoming or outgoing links.")));
      } else {
        const half = Math.floor(bodyCap / 2);
        const start = Math.max(
          0,
          Math.min(cursor - half, Math.max(0, rows.length - bodyCap)),
        );
        rows.slice(start, start + bodyCap).forEach((row, idx) => {
          const active = start + idx === cursor;
          lines.push(active ? theme.fg("accent", "▸ ") + theme.bold(row) : `  ${row}`);
        });
      }
    } else {
      lines.push(...preview.slice(screen.scroll, screen.scroll + bodyCap));
    }

    while (lines.length < this.bodyHeight) lines.push("");
    return lines.slice(0, this.bodyHeight);
  }
}
