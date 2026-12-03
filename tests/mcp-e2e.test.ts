import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  ElicitRequestSchema,
  ListRootsRequestSchema,
  ResourceUpdatedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";

describe("MCP relay -> worker -> service E2E", () => {
  let tmpRoot = "";
  let researchDir = "";
  let libraryDir = "";
  let dataDir = "";
  let regPath = "";
  let client: Client;
  let transport: StdioClientTransport;
  let stderrLog = "";
  let workerDesc = "";

  before(async () => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "obsidian-kit-e2e-"));
    researchDir = path.join(tmpRoot, "Research");
    libraryDir = path.join(tmpRoot, "Library");
    dataDir = path.join(tmpRoot, "data");
    regPath = path.join(tmpRoot, "obsidian.json");
    mkdirSync(researchDir, { recursive: true });
    mkdirSync(libraryDir, { recursive: true });
    writeFileSync(
      regPath,
      JSON.stringify({
        vaults: {
          p: { path: researchDir, description: "Research notebook", ts: Date.now() },
          w: { path: libraryDir, ts: Date.now() },
        },
      }),
      "utf8",
    );
    writeFileSync(
      path.join(researchDir, "Home.md"),
      "---\ntype: moc\ntags: [index]\n---\n\n# Дом\n\nСсылка на [[TargetNote]].\n",
      "utf8",
    );

    const relayPath = path.resolve(import.meta.dirname, "..", "dist", "relay.mjs");
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--no-warnings", relayPath],
      env: {
        ...process.env,
        OBSIDIAN_KIT_DATA_DIR: dataDir,
        OBSIDIAN_REGISTRY: regPath,
        OBSIDIAN_KIT_IDLE_MS: "150",
      },
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      stderrLog += chunk.toString("utf8");
    });

    client = new Client({ name: "obsidian-kit-e2e-test", version: "0.1.0" });
    await client.connect(transport);
    const runDir = path.join(dataDir, "run");
    const descriptors = readdirSync(runDir).filter((name) => /^worker-[a-f0-9]{16}\.json$/.test(name));
    assert.equal(descriptors.length, 1);
    workerDesc = path.join(runDir, descriptors[0]);
  });

  after(async () => {
    await client?.close().catch(() => {});
    const deadline = Date.now() + 2500;
    while (existsSync(workerDesc) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (existsSync(workerDesc)) {
      try {
        const ep = JSON.parse(readFileSync(workerDesc, "utf8")) as { pid?: number };
        if (ep.pid) process.kill(ep.pid);
      } catch {
        // Already exited.
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("routes discovery to vault_status and persists partial profile updates", async () => {
    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /vault_status/);
    assert.ok(!instructions.includes(JSON.stringify(researchDir)));
    const unselected = await client.callTool({ name: "vault_status", arguments: {} });
    const overview = JSON.parse((unselected.content as { text: string }[])[0].text);
    assert.equal(overview.selected, null);
    assert.equal(overview.vaults.length, 2);
    assert.deepEqual(overview.workflows, {});
    const ambiguous = await client.callTool({ name: "note_write", arguments: { path: "Ambiguous.md", content: "test" } });
    assert.equal(ambiguous.isError, true);
    for (const root of [researchDir, libraryDir]) assert.ok(!existsSync(path.join(root, "Ambiguous.md")));
    const discovery = await client.callTool({ name: "vault_status", arguments: { vault: "research" } });
    const inventory = JSON.parse((discovery.content as { text: string }[])[0].text);
    assert.equal(inventory.selected.path, researchDir);
    assert.equal(inventory.selected.description, "Research notebook");
    for (const fields of [{ description: "Product documentation" }, { task: "Find release notes" }]) {
      const result = await client.callTool({ name: "vault_set_profile", arguments: { vault: "library", ...fields } });
      assert.ok(!result.isError);
    }
    const result = await client.callTool({ name: "vault_status", arguments: { vault: "library" } });
    const status = JSON.parse((result.content as { text: string }[])[0].text);
    assert.equal(status.selected.description, "Product documentation");
    assert.equal(status.selected.task, "Find release notes");
    assert.equal(status.selected.path, libraryDir);
  });

  it("emits zero stderr warnings and registers all 13 agent tools + 6 app-only UI tools + 2 resources", async () => {
    const toolsRes = await client.listTools();
    const names = toolsRes.tools.map((t) => t.name);

    const agentTools = [
      "note_read",
      "note_write",
      "note_patch",
      "note_props",
      "note_move",
      "note_delete",
      "vault_search",
      "vault_graph",
      "vault_ls",
      "vault_status",
      "vault_set_profile",
      "daily",
      "note_preview",
    ];
    for (const name of agentTools) {
      assert.equal(names.includes(name), true, `Missing agent tool ${name}`);
    }

    const uiTools = [
      "ui_vaults",
      "ui_search",
      "ui_render",
      "ui_read_source",
      "ui_save_source",
      "ui_open_in_obsidian",
    ];
    for (const name of uiTools) {
      const tool = toolsRes.tools.find((t) => t.name === name);
      assert.ok(tool, `Missing UI tool ${name}`);
      const uiMeta = (tool._meta as { ui?: { visibility?: string[] } } | undefined)?.ui;
      assert.deepEqual(uiMeta?.visibility, ["app"]);
    }

    const resources = await client.listResources();
    const viewerRes = resources.resources.find((r) =>
      r.uri.startsWith("ui://obsidian-kit/viewer-"),
    );
    const editorRes = resources.resources.find((r) =>
      r.uri.startsWith("ui://obsidian-kit/editor-"),
    );
    assert.ok(viewerRes);
    assert.ok(editorRes);
    assert.equal(viewerRes.mimeType, "text/html;profile=mcp-app");

    const htmlRead = await client.readResource({ uri: viewerRes.uri });
    const first = htmlRead.contents[0];
    assert.equal("text" in first && first.text.includes("<script>"), true);

    assert.equal(stderrLog.trim(), "", `Unexpected stderr: ${stderrLog}`);
  });

  it("performs full write -> props -> patch -> search -> graph -> preview -> move -> delete workflow", async () => {
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      const content = res.content as Array<{ text?: string }> | undefined;
      const text = content?.[0]?.text || "{}";
      return { res, data: JSON.parse(text) as Record<string, unknown> };
    };

    await call("note_write", {
      vault: "research",
      path: "TargetNote",
      content: "---\ntype: note\nСтатус: draft\n---\n\n# Цель\n\nПервый абзац.\n",
      mode: "create",
    });

    await call("note_props", {
      vault: "research",
      path: "TargetNote.md",
      action: "set",
      props: { Статус: "active", tags: ["topic/research"] },
    });

    await call("note_patch", {
      vault: "research",
      path: "TargetNote.md",
      operation: "append",
      target_type: "heading",
      target: "Цель",
      content: "\nВторой абзац.\n",
    });

    const patch = { vault: "research", path: "TargetNote.md", target_type: "heading" };
    for (const title of ["A", "B", "C"]) {
      await call("note_patch", { ...patch, operation: "insert_section", target: "Цель", position: "last_child", title });
    }
    await call("note_patch", { ...patch, operation: "swap_sections", target: "A", other: "C" });
    await call("note_patch", { ...patch, operation: "move_section", target: "B", destination: "C", position: "first_child" });

    const readRes = await call("note_read", {
      vault: "research",
      path: "TargetNote.md",
      format: "markdown",
    });
    assert.match(String(readRes.data.content), /## C\n### B\n## A/);
    assert.match(String(readRes.data.content), /Второй абзац/);
    assert.match(String(readRes.data.content), /Статус: active/);

    const graphRes = await call("vault_graph", {
      vault: "research",
      action: "backlinks",
      path: "TargetNote.md",
    });
    assert.equal(graphRes.data.total, 1);

    const previewRes = await call("note_preview", {
      vault: "research",
      path: "TargetNote.md",
    });
    const sc = previewRes.res.structuredContent as {
      vault: string;
      path: string;
      recent?: Array<{ path: string; title: string }>;
    };
    assert.equal(sc.vault, "research");
    assert.equal(sc.path, "TargetNote.md");
    assert.equal((previewRes.res.structuredContent as { mode: string }).mode, "reader");
    const workspace = await call("note_preview", { vault: "research", path: "TargetNote.md", mode: "workspace" });
    assert.equal((workspace.res.structuredContent as { mode: string }).mode, "workspace");
    assert.equal(Array.isArray(sc.recent), true);

    const uiVaultsRes = await client.callTool({ name: "ui_vaults", arguments: {} });
    const uiVaultsSc = uiVaultsRes.structuredContent as { vaults?: Array<{ alias: string }> };
    const uiVaultsMeta = uiVaultsRes._meta as { vaults?: Array<{ alias: string }> };
    assert.equal((uiVaultsSc.vaults?.length ?? 0) >= 2, true);
    assert.equal((uiVaultsMeta.vaults?.length ?? 0) >= 2, true);

    const uiRenderRes = await client.callTool({
      name: "ui_render",
      arguments: { vault: "research", path: "TargetNote.md" },
    });
    const uiSc = uiRenderRes.structuredContent as { mode: string; text?: string };
    const uiMeta = uiRenderRes._meta as { mode: string; text?: string };
    const uiText = JSON.parse(
      ((uiRenderRes.content as Array<{ text?: string }>)?.[0]?.text) || "{}",
    ) as { mode?: string };
    assert.equal(uiSc.mode, "offline");
    assert.equal(uiMeta.mode, "offline");
    assert.equal(uiText.mode, "offline");
    assert.match(uiMeta.text || "", /Второй абзац/);

    await call("note_move", {
      vault: "research",
      path: "TargetNote.md",
      destination: "Moved/RenamedNote.md",
    });

    const deniedDel = await client.callTool({
      name: "note_delete",
      arguments: { vault: "research", path: "Moved/RenamedNote.md", confirm: false },
    });
    assert.equal(deniedDel.isError, true);

    await call("note_delete", {
      vault: "research",
      path: "Moved/RenamedNote.md",
      confirm: true,
    });

    const dailyRes = await call("daily", {
      vault: "library",
      action: "append",
      date: "2026-11-26",
      content: "- Проверено e2e",
      heading: "Лог",
    });
    assert.equal(dailyRes.data.appended, true);
    assert.match(String(dailyRes.data.uri), /^obsidian:\/\/vault\/library\//);

    // Search and read expose obsidian:// URI without resource_link blocks in tool content (Codex-safe)
    const searchArgs = { vault: "research", text: "Дом" };
    const searchRes = await call("vault_search", { ...searchArgs, compact: false });
    const compactSearch = await call("vault_search", searchArgs);
    assert.deepEqual(compactSearch.data, (await call("vault_search", { ...searchArgs, compact: true })).data);
    assert.deepEqual(Object.keys((compactSearch.data.results as object[])[0]).sort(), ["context", "path"]);
    const outlineArgs = { vault: "research", path: "Home.md", format: "outline" };
    const outline = await call("note_read", outlineArgs);
    assert.deepEqual(outline.data, (await call("note_read", { ...outlineArgs, compact: true })).data);
    assert.equal("headingEntries" in outline.data, false);
    assert.ok(Array.isArray((await call("note_read", { ...outlineArgs, compact: false })).data.headingEntries));
    assert.equal(
      (searchRes.res.content as Array<{ type: string }>).some((c) => c.type === "resource_link"),
      false,
    );
    const searchHits = searchRes.data.results as Array<{ path: string; uri?: string }>;
    assert.equal(searchHits[0]?.uri, "obsidian://vault/research/Home.md");

    const homeRead = await call("note_read", { vault: "research", path: "Home.md" });
    assert.equal(homeRead.data.uri, "obsidian://vault/research/Home.md");
  });

  it("exposes vault/note resources, URI templates, FTS5 completion, and subscriptions", async () => {
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      const content = res.content as Array<{ text?: string }> | undefined;
      return JSON.parse(content?.[0]?.text || "{}") as Record<string, unknown>;
    };

    const cyrPath = "Области/Тест заметки.md";
    await call("note_write", {
      vault: "research",
      path: cyrPath,
      content: "---\ntype: note\n---\n\n# Кириллица с пробелом\n\nТекст ресурса.\n",
      mode: "create",
    });

    const listRes = await client.listResources();
    const uris = listRes.resources.map((r) => r.uri);
    assert.equal(uris.includes("obsidian://vault/research"), true);
    assert.equal(uris.includes("obsidian://vault/research/active"), true);
    assert.equal(uris.includes("obsidian://vault/research/daily"), true);
    assert.equal(
      uris.includes(
        "obsidian://vault/research/%D0%9E%D0%B1%D0%BB%D0%B0%D1%81%D1%82%D0%B8/%D0%A2%D0%B5%D1%81%D1%82%20%D0%B7%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B8.md",
      ),
      true,
    );

    const tplRes = await client.listResourceTemplates();
    const tplUris = tplRes.resourceTemplates.map((t) => t.uriTemplate);
    assert.equal(tplUris.includes("obsidian://vault/{vault}"), true);
    assert.equal(tplUris.includes("obsidian://vault/{vault}/active"), true);
    assert.equal(tplUris.includes("obsidian://vault/{vault}/daily"), true);
    assert.equal(tplUris.includes("obsidian://vault/{vault}/{+path}"), true);

    const summaryRead = await client.readResource({ uri: "obsidian://vault/research" });
    const summaryText = "text" in summaryRead.contents[0] ? summaryRead.contents[0].text : "{}";
    const summaryJson = JSON.parse(summaryText) as { alias: string; index: { notes: number } };
    assert.equal(summaryJson.alias, "research");
    assert.equal(summaryJson.index.notes >= 2, true);

    const dailyRead = await client.readResource({ uri: "obsidian://vault/research/daily" });
    assert.equal("text" in dailyRead.contents[0], true);

    const cyrUri =
      "obsidian://vault/research/%D0%9E%D0%B1%D0%BB%D0%B0%D1%81%D1%82%D0%B8/%D0%A2%D0%B5%D1%81%D1%82%20%D0%B7%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B8.md";
    const cyrRead = await client.readResource({ uri: cyrUri });
    assert.match("text" in cyrRead.contents[0] ? cyrRead.contents[0].text : "", /Текст ресурса/);

    const vaultComplete = await client.complete({
      ref: { type: "ref/resource", uri: "obsidian://vault/{vault}/{+path}" },
      argument: { name: "vault", value: "r" },
    });
    assert.deepEqual(vaultComplete.completion.values, ["research"]);

    const pathComplete = await client.complete({
      ref: { type: "ref/resource", uri: "obsidian://vault/{vault}/{+path}" },
      argument: { name: "path", value: "пробелом" },
      context: { arguments: { vault: "research" } },
    });
    assert.equal(pathComplete.completion.values.includes(cyrPath), true);

    // Subscriptions notify on reindexFile / file updates
    const updatedUris: string[] = [];
    const notified = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for resource update")), 2500);
      client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => {
        updatedUris.push(n.params.uri);
        if (n.params.uri === cyrUri) {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    await client.subscribeResource({ uri: cyrUri });
    await call("note_write", {
      vault: "research",
      path: cyrPath,
      content: "\nДополнено для подписки.\n",
      mode: "append",
    });
    await notified;
    assert.equal(updatedUris.includes(cyrUri), true);
  });

  it("isolates relay working directories and rejects conflicting roots even with a default", async () => {
    const config = path.join(dataDir, "config.json");
    const roots = [libraryDir];
    const connect = async (cwd: string, withRoots = false) => {
      const peer = new Client({ name: "routing-test", version: "1" },
        { capabilities: withRoots ? { roots: {} } : {} });
      if (withRoots) peer.setRequestHandler(ListRootsRequestSchema, async () => ({
        roots: roots.map(dir => ({ uri: pathToFileURL(dir).href })),
      }));
      await peer.connect(new StdioClientTransport({
        command: process.execPath, cwd,
        args: ["--no-warnings", path.resolve(import.meta.dirname, "../dist/relay.mjs")],
        env: { ...process.env, OBSIDIAN_KIT_DATA_DIR: dataDir, OBSIDIAN_REGISTRY: regPath },
      }));
      return peer;
    };
    const peers: Client[] = [];
    writeFileSync(config, JSON.stringify({ vaults: { research: researchDir }, defaultVault: "research" }));
    try {
      const local = await connect(libraryDir);
      peers.push(local);
      const multi = await connect(researchDir, true);
      peers.push(multi);
      const status = async (peer: Client) => {
        const r = await peer.callTool({ name: "vault_status", arguments: {} });
        assert.ok(!r.isError);
        return JSON.parse((r.content as { text: string }[])[0].text).selected?.alias;
      };
      assert.equal(await status(client), "research");
      assert.equal(await status(local), "library");
      const write = { name: "note_write", arguments: { path: "Relay.md", content: "local" } };
      assert.ok(!(await local.callTool(write)).isError);
      assert.ok(existsSync(path.join(libraryDir, "Relay.md")));
      assert.ok(!existsSync(path.join(researchDir, "Relay.md")));
      assert.equal(await status(multi), "library");
      roots.push(researchDir);
      assert.equal(await status(multi), undefined);
      assert.equal((await multi.callTool(write)).isError, true);
      assert.equal((await multi.callTool({ name: "daily", arguments: {
        action: "append", content: "blocked", date: "2031-01-02",
      } })).isError, true);
      for (const dir of roots) assert.ok(!existsSync(path.join(dir, "2031-01-02.md")));
      assert.ok(!existsSync(path.join(researchDir, "Relay.md")));
      const ui = await multi.callTool({ name: "ui_vaults", arguments: {} });
      assert.equal((ui.structuredContent as Record<string, unknown>).defaultVault, null);
      assert.deepEqual((ui.structuredContent as Record<string, unknown>).recent, []);
      const preview = await multi.callTool({ name: "note_preview", arguments: { mode: "workspace" } });
      assert.equal((preview.structuredContent as Record<string, unknown>).vault, null);
      assert.equal((preview.structuredContent as Record<string, unknown>).path, null);
      assert.equal((await multi.callTool({ name: "ui_search", arguments: {} })).isError, true);
      assert.ok(!(await multi.callTool({ ...write, arguments: { ...write.arguments, vault: "research" } })).isError);
      assert.ok(existsSync(path.join(researchDir, "Relay.md")));
      assert.equal(await status(local), "library");
    } finally {
      rmSync(config, { force: true });
      await Promise.all(peers.map(peer => peer.close()));
    }
  });

  it("supports roots/list vault resolution and form-mode elicitation on note_delete", async () => {
    const relayPath = path.resolve(import.meta.dirname, "..", "dist", "relay.mjs");
    const transport2 = new StdioClientTransport({
      command: process.execPath,
      args: ["--no-warnings", relayPath],
      env: {
        ...process.env,
        OBSIDIAN_KIT_DATA_DIR: dataDir,
        OBSIDIAN_REGISTRY: regPath,
        OBSIDIAN_KIT_IDLE_MS: "150",
      },
      stderr: "pipe",
    });
    const client2 = new Client(
      { name: "obsidian-kit-e2e-cap-test", version: "0.1.0" },
      { capabilities: { elicitation: {}, roots: { listChanged: true } } },
    );

    let elicitCount = 0;
    let elicitAccept = false;
    client2.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: [{ uri: pathToFileURL(libraryDir).href, name: "library" }],
    }));
    client2.setRequestHandler(ElicitRequestSchema, async (req) => {
      elicitCount++;
      assert.match(req.params.message, /DeleteElicit\.md/);
      return {
        action: "accept",
        content: { confirm: elicitAccept },
      };
    });

    await client2.connect(transport2);
    try {
      // Omitted vault resolves to the library via client roots/list
      const statusRes = await client2.callTool({ name: "vault_status", arguments: {} });
      const statusJson = JSON.parse(
        ((statusRes.content as Array<{ text?: string }>)?.[0]?.text) || "{}",
      ) as { selected: { alias: string } };
      assert.equal(statusJson.selected.alias, "library");

      await client2.callTool({
        name: "note_write",
        arguments: {
          path: "DeleteElicit.md",
          content: "# Temp\n\nBody.\n",
          mode: "create",
        },
      });
      const delPath = path.join(libraryDir, "DeleteElicit.md");
      assert.equal(existsSync(delPath), true);

      // Elicitation decline -> file stays
      elicitAccept = false;
      const denied = await client2.callTool({
        name: "note_delete",
        arguments: { path: "DeleteElicit.md" },
      });
      assert.equal(denied.isError, true);
      assert.equal(elicitCount, 1);
      assert.equal(existsSync(delPath), true);

      // Elicitation accept -> file removed
      elicitAccept = true;
      const accepted = await client2.callTool({
        name: "note_delete",
        arguments: { path: "DeleteElicit.md" },
      });
      assert.equal(Boolean(accepted.isError), false);
      assert.equal(elicitCount, 2);
      assert.equal(existsSync(delPath), false);
    } finally {
      await client2.close().catch(() => {});
    }
  });

  for (const revision of ["2025-06-18", "2025-11-25", "2026-07-28"]) {
    it(`serves notes and Viewer through the relay on ${revision}`, { timeout: 20000 }, async () => {
      const modern = revision === "2026-07-28";
      const peer = new StdioClientTransport({
        command: process.execPath,
        args: ["--no-warnings", path.resolve(import.meta.dirname, "../dist/relay.mjs")],
        env: { ...process.env, OBSIDIAN_KIT_DATA_DIR: dataDir, OBSIDIAN_REGISTRY: regPath,
          OBSIDIAN_KIT_IDLE_MS: "150" },
        stderr: "inherit",
      });
      const info = { name: modern ? "pi" : "codex-mcp-client", version: "test" };
      const capabilities = { extensions: { "io.modelcontextprotocol/ui": {
        mimeTypes: ["text/html;profile=mcp-app"],
      } } };
      let id = 0;
      // One outstanding request. Ignore unrelated notifications from the shared worker.
      async function rpc(method: string, params: Record<string, unknown> = {}) {
        const current = ++id;
        const meta = modern ? { _meta: {
          "io.modelcontextprotocol/protocolVersion": revision,
          "io.modelcontextprotocol/clientInfo": info,
          "io.modelcontextprotocol/clientCapabilities": capabilities,
        } } : {};
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          peer.onerror = reject;
          peer.onclose = () => reject(new Error("Relay closed during " + method));
          peer.onmessage = (message) => {
            if (!("id" in message) || message.id !== current || "method" in message) return;
            if ("error" in message) reject(new Error(JSON.stringify(message.error)));
            else resolve(message.result);
          };
          peer.send({ jsonrpc: "2.0", id: current, method, params: { ...params, ...meta } }).catch(reject);
        });
      }
      await peer.start();
      try {
        if (!modern) {
          const init = await rpc("initialize", { protocolVersion: revision, clientInfo: info, capabilities });
          assert.equal(init.protocolVersion, revision);
          await peer.send({ jsonrpc: "2.0", method: "notifications/initialized" });
        }
        const tools = (await rpc("tools/list")).tools as { name: string }[];
        assert.ok(tools.some(t => t.name === "note_read"));
        const file = "Protocol-" + revision + ".md";
        const args = { vault: "research", path: file };
        const write = await rpc("tools/call", { name: "note_write",
          arguments: { ...args, mode: "create", content: "# Protocol " + revision } });
        assert.ok(!write.isError, JSON.stringify(write.content));
        const read = await rpc("tools/call", { name: "note_read", arguments: args });
        assert.ok(!read.isError && JSON.stringify(read.content).includes(revision));
        const resources = (await rpc("resources/list")).resources as { uri: string }[];
        const viewer = resources.find(r => r.uri.startsWith("ui://obsidian-kit/viewer-"));
        assert.ok(viewer);
        const result = await rpc("resources/read", { uri: viewer.uri });
        const [html] = result.contents as { mimeType: string; text: string }[];
        assert.equal(html.mimeType, "text/html;profile=mcp-app");
        assert.ok(html.text.includes("<script>"));
      } finally {
        await peer.close();
      }
    });
  }

});
