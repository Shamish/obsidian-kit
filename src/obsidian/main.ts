import { tr } from "../core/i18n";
import {
  Plugin,
  Notice,
  FileSystemAdapter,
  PluginSettingTab,
  Setting,
  TFile,
} from "obsidian";
import http from "node:http";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { unlinkSync } from "node:fs";
import path from "node:path";
import { NativeRenderer } from "./render";
import {
  Connection,
  PLUGIN_ID,
  VERSION,
  MAX_RESPONSE_BYTES,
  MAX_RENDER_WIDTH,
  PreviewError,
  PreviewSnapshot,
  errorMessage,
} from "../core/protocol";
import { markdownPath, normalizeRelPath } from "../core/paths";
import { stateDir } from "../core/vaults";

class RenderQueue<T> {
  private inflight = new Map<
    string,
    {
      promise: Promise<T>;
      controller: AbortController;
      waiters: number;
      settled: boolean;
    }
  >();
  private tail: Promise<void> = Promise.resolve();
  private disposed = false;

  async run(
    key: string,
    work: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<{ value: T; shared: boolean }> {
    if (this.disposed) throw new PreviewError("CLOSED", tr("Connection closed."));
    let entry = this.inflight.get(key);
    let shared = true;
    if (!entry) {
      shared = false;
      const controller = new AbortController();
      const promise = this.tail.then(
        () => work(controller.signal),
        () => work(controller.signal),
      );
      this.tail = promise.then(
        () => {},
        () => {},
      );
      entry = { promise, controller, waiters: 0, settled: false };
      this.inflight.set(key, entry);
      const cleanup = () => {
        entry!.settled = true;
        if (this.inflight.get(key) === entry) {
          this.inflight.delete(key);
        }
      };
      promise.then(cleanup, cleanup);
    }

    entry.waiters++;
    try {
      const value = await raceAbort(entry.promise, signal);
      return { value, shared };
    } finally {
      entry.waiters--;
      if (!entry.settled && entry.waiters <= 0 && !entry.controller.signal.aborted) {
        entry.controller.abort();
        if (this.inflight.get(key) === entry) {
          this.inflight.delete(key);
        }
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.inflight.values()) {
      entry.controller.abort();
    }
    this.inflight.clear();
  }
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new PreviewError("CLOSED", tr("Request canceled.")));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new PreviewError("CLOSED", tr("Request canceled.")));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

export default class ObsidianKitCompanionPlugin extends Plugin {
  private server?: http.Server;
  private renderer?: NativeRenderer;
  private discovery?: string;
  private vaultRoot = "";
  private queue = new RenderQueue<PreviewSnapshot>();
  private pending = 0;
  settings = { allowVaultDataviewJs: true };

  async onload(): Promise<void> {
    if (!(this.app.vault.adapter instanceof FileSystemAdapter)) return;
    this.vaultRoot = this.app.vault.adapter.getBasePath();
    const saved = await this.loadData();
    if (typeof saved?.allowVaultDataviewJs === "boolean") {
      this.settings.allowVaultDataviewJs = saved.allowVaultDataviewJs;
    }

    this.renderer = new NativeRenderer(
      this.app,
      this.vaultRoot,
      () => this.settings.allowVaultDataviewJs,
    );

    const pluginRef = this;
    this.addSettingTab(
      new (class extends PluginSettingTab {
        display = () => {
          this.containerEl.empty();
          new Setting(this.containerEl)
            .setName(tr("Run DataviewJS in previews"))
            .setDesc(
              tr("Allow DataviewJS blocks to run when previewing notes in the open vault."),
            )
            .addToggle((toggle) =>
              toggle
                .setValue(pluginRef.settings.allowVaultDataviewJs)
                .onChange(async (value) => {
                  pluginRef.settings.allowVaultDataviewJs = value;
                  pluginRef.renderer?.invalidateContent();
                  await pluginRef.saveData(pluginRef.settings);
                }),
            );
        };
      })(this.app, this),
    );

    this.registerEvent(
      this.app.workspace.on("css-change", () =>
        this.renderer?.invalidateStyles(),
      ),
    );
    const invalidate = () => this.renderer?.invalidateContent();
    this.registerEvent(this.app.vault.on("create", invalidate));
    this.registerEvent(this.app.vault.on("modify", invalidate));
    this.registerEvent(this.app.vault.on("delete", invalidate));
    this.registerEvent(this.app.vault.on("rename", invalidate));
    this.registerEvent(
      this.app.metadataCache.on("resolved", () =>
        this.renderer?.invalidateContent(),
      ),
    );

    const token = randomBytes(32).toString("hex");
    this.server = http.createServer((request, response) => {
      void this.handle(request, response, token).catch((error) => {
        if (response.destroyed) return;
        const status =
          error instanceof PreviewError
            ? error.code === "TOO_LARGE"
              ? 413
              : error.code === "NOT_FOUND"
                ? 404
                : error.code === "CONFLICT"
                  ? 409
                  : 400
            : 500;
        if (!response.headersSent) {
          response.writeHead(status, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          });
        }
        response.end(
          JSON.stringify({
            error: errorMessage(error),
            code: error instanceof PreviewError ? error.code : "BRIDGE_ERROR",
          }),
        );
      });
    });

    this.server.requestTimeout = 20_000;
    this.server.headersTimeout = 5_000;
    this.server.maxConnections = 16;
    this.server.on("error", (error) =>
      new Notice(`Obsidian Kit Companion: ${error.message}`),
    );

    await new Promise<void>((resolve) =>
      this.server!.listen(0, "127.0.0.1", resolve),
    );
    const address = this.server.address();
    if (!address || typeof address === "string") return;

    const directory = path.join(stateDir(), "connections");
    await mkdir(directory, { recursive: true });
    this.discovery = path.join(
      directory,
      `${createHash("sha256").update(this.vaultRoot.toLowerCase()).digest("hex").slice(0, 16)}.json`,
    );

    const connection: Connection = {
      version: 1,
      port: address.port,
      token,
      vaultPath: this.vaultRoot,
      vaultName: this.app.vault.getName(),
      pid: process.pid,
    };
    const tmpDiscovery = `${this.discovery}.${process.pid}.tmp`;
    try {
      await writeFile(tmpDiscovery, JSON.stringify(connection), {
        mode: 0o600,
      });
      await rename(tmpDiscovery, this.discovery);
    } catch (err) {
      await unlink(tmpDiscovery).catch(() => {});
      throw err;
    }

    this.addCommand({
      id: "status",
      name: tr("Show connection status"),
      callback: () =>
        new Notice(
          `Obsidian Kit Companion · ${this.app.vault.getName()} · :${address.port}`,
        ),
    });
  }

  onunload(): void {
    this.queue.dispose();
    this.renderer?.dispose();
    this.server?.closeAllConnections();
    this.server?.close();
    if (this.discovery) {
      try {
        unlinkSync(this.discovery);
      } catch {
        /* already removed */
      }
    }
  }

  private async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    token: string,
  ): Promise<void> {
    const send = (status: number, data: unknown): void => {
      if (res.destroyed || res.headersSent) return;
      const body = JSON.stringify(data);
      if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) {
        return send(413, {
          error: tr("Preview snapshot exceeds 24 MB."),
        });
      }
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(body);
    };

    const provided = Buffer.from(
      String(req.headers.authorization || "").replace(/^Bearer /, ""),
    );
    const expected = Buffer.from(token);
    const port = (this.server!.address() as import("node:net").AddressInfo).port;
    if (
      req.headers.origin ||
      req.headers.host !== `127.0.0.1:${port}` ||
      provided.length !== expected.length ||
      !timingSafeEqual(provided, expected)
    ) {
      req.resume();
      send(401, { error: tr("Unauthorized request.") });
      return;
    }

    if (req.method === "GET" && req.url === "/health") {
      send(200, {
        ready: true,
        version: VERSION,
        plugin: PLUGIN_ID,
        vaultName: this.app.vault.getName(),
        vaultPath: this.vaultRoot,
      });
      return;
    }

    if (req.method === "GET" && req.url === "/active") {
      send(200, {
        activeFile: this.app.workspace.getActiveFile()?.path ?? null,
      });
      return;
    }

    if (
      req.method !== "POST" ||
      !["/render", "/open", "/move"].includes(req.url || "")
    ) {
      req.resume();
      send(404, { error: tr("Unknown endpoint.") });
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16384) {
        send(413, { error: tr("Request too large.") });
        return;
      }
      chunks.push(chunk);
    }

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      send(400, { error: tr("Invalid JSON.") });
      return;
    }
    if (!data || typeof data !== "object" || typeof data.path !== "string") {
      send(400, { error: tr("Specify path as a string.") });
      return;
    }

    if (req.url === "/move") {
      if (typeof data.destination !== "string" || !data.destination.trim()) {
        send(400, { error: tr("The destination field is required.") });
        return;
      }
      const srcRel = normalizeRelPath(data.path, "path");
      const dstRel = normalizeRelPath(data.destination, "destination");
      const file = this.app.vault.getAbstractFileByPath(srcRel);
      if (!(file instanceof TFile)) {
        throw new PreviewError("NOT_FOUND", tr("File not found in vault: {0}", srcRel));
      }
      if (srcRel === dstRel) {
        send(200, { moved: srcRel, destination: dstRel, linksUpdated: false });
        return;
      }
      const existing = this.app.vault.getAbstractFileByPath(dstRel);
      if (existing && existing !== file) {
        if (!data.allowOverwrite || !(existing instanceof TFile)) {
          throw new PreviewError("CONFLICT", tr("Destination already exists: {0}", dstRel));
        }
        await this.app.vault.trash(existing, false);
      }
      const parentDir = path.posix.dirname(dstRel);
      if (parentDir && parentDir !== ".") {
        await this.ensureVaultFolder(parentDir);
      }
      await this.app.fileManager.renameFile(file, dstRel);
      send(200, { moved: srcRel, destination: dstRel, linksUpdated: true });
      return;
    }

    const absolute = await markdownPath(data.path);

    if (req.url === "/open") {
      const fragment =
        typeof data.fragment === "string" && data.fragment.startsWith("#")
          ? data.fragment
          : undefined;
      const file = this.renderer!.file(absolute);
      await this.app.workspace.getLeaf("tab").openFile(file, {
        active: true,
        eState: fragment ? { subpath: fragment } : undefined,
      });
      window.focus();
      send(200, { opened: true });
      return;
    }

    // POST /render
    const width =
      typeof data.width === "number" &&
      Number.isInteger(data.width) &&
      data.width >= 1 &&
      data.width <= MAX_RENDER_WIDTH
        ? data.width
        : 900;
    const fresh = data.fresh === true;
    const styleRevision =
      typeof data.styleRevision === "string" ? data.styleRevision : undefined;

    if (res.destroyed) return;
    if (this.pending >= 4) {
      send(429, { error: tr("Too many previews are rendering at once.") });
      return;
    }
    this.pending++;
    const abort = new AbortController();
    const cancel = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.on("close", cancel);
    try {
      const key = JSON.stringify([
        absolute,
        width,
        fresh,
        this.renderer!.contextKey(),
      ]);
      const { value, shared } = await this.queue.run(
        key,
        (signal) =>
          this.renderer!.render(absolute, undefined, signal, width, fresh),
        abort.signal,
      );
      send(200, {
        ...value,
        css: styleRevision === value.styleRevision ? undefined : value.css,
        timings: value.timings && {
          ...value.timings,
          shared: shared || undefined,
        },
      });
    } finally {
      this.pending--;
      res.off("close", cancel);
    }
  }

  private async ensureVaultFolder(folderPath: string): Promise<void> {
    const parts = folderPath.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        await this.app.vault.createFolder(current);
      }
    }
  }
}
