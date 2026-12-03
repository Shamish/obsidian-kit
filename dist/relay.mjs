import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/server/relay.ts
import net from "node:net";
import path5 from "node:path";
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

// src/server/runtime.ts
import { createHash } from "node:crypto";
import { mkdirSync as mkdirSync2, readFileSync as readFileSync3 } from "node:fs";
import path4 from "node:path";
import { fileURLToPath } from "node:url";

// src/core/config.ts
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
function stateDir() {
  return process.env.OBSIDIAN_KIT_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), "ObsidianKit");
}
function readSettings() {
  const file = path.join(stateDir(), "config.json");
  if (!existsSync(file)) return { vaults: {}, workflows: {} };
  const fail = (field) => {
    throw new Error("Invalid " + field + " in " + file);
  };
  const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!object(raw)) fail("settings");
  const { locale: locale2, vaults = {}, defaultVault, obsidianDir, companionVaults, workflows = {} } = raw;
  if (locale2 !== void 0 && !["auto", "en", "ru"].includes(locale2)) fail("locale");
  if (!object(vaults) || !object(workflows)) fail("vaults/workflows");
  if (companionVaults !== void 0 && (!Array.isArray(companionVaults) || !companionVaults.length || companionVaults.some((alias) => typeof alias !== "string" || !Object.hasOwn(vaults, alias)) || new Set(companionVaults).size !== companionVaults.length)) fail("companionVaults");
  const paths = /* @__PURE__ */ new Set();
  for (const [alias, root] of Object.entries(vaults)) {
    if (!/^[\p{L}\p{M}\p{N}_-]+$/u.test(alias) || alias !== alias.toLowerCase() || alias === "obsidian" || typeof root !== "string" || !path.isAbsolute(root)) {
      throw new Error("Invalid vault alias or absolute path in " + file);
    }
    const key = process.platform === "win32" ? path.resolve(root).toLowerCase() : path.resolve(root);
    if (paths.has(key)) fail("duplicate vault path");
    paths.add(key);
  }
  if (defaultVault !== void 0 && (typeof defaultVault !== "string" || !Object.hasOwn(vaults, defaultVault))) fail("defaultVault");
  if (obsidianDir !== void 0 && (typeof obsidianDir !== "string" || !path.isAbsolute(obsidianDir))) fail("obsidianDir");
  const { styling, clippingLanguage, clippingLayout, clippingOutput, autoProfile } = workflows;
  if (styling !== void 0 && !["preserve", "rich"].includes(styling)) fail("styling");
  if (clippingLanguage !== void 0 && (typeof clippingLanguage !== "string" || !clippingLanguage.trim())) fail("clippingLanguage");
  if (clippingLayout !== void 0 && !["native", "summary"].includes(clippingLayout)) fail("clippingLayout");
  if (clippingOutput !== void 0 && !["copy", "replace"].includes(clippingOutput)) fail("clippingOutput");
  if (autoProfile !== void 0 && typeof autoProfile !== "boolean") fail("autoProfile");
  return { locale: locale2, vaults, defaultVault, obsidianDir, companionVaults, workflows: { styling, clippingLanguage, clippingLayout, clippingOutput, autoProfile } };
}

// src/i18n/messages.ts
function resolveLocale(preference, system = Intl.DateTimeFormat().resolvedOptions().locale) {
  const tag = preference && preference !== "auto" ? preference : system;
  return /^ru(?:[-_.]|$)/i.test(tag) ? "ru" : "en";
}

// src/core/i18n.ts
var locale = resolveLocale(process.env.OBSIDIAN_KIT_LOCALE || readSettings().locale);

// src/core/vaults.ts
import { existsSync as existsSync2, mkdirSync, readFileSync as readFileSync2 } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os2 from "node:os";
import path3 from "node:path";

// src/core/paths.ts
import path2 from "node:path";
import { appendFile, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";

// src/core/protocol.ts
var MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
var MAX_ASSET_BYTES = 8 * 1024 * 1024;
var MAX_RESPONSE_BYTES = 24 * 1024 * 1024;

// src/server/runtime.ts
var CONNECT_MS = 8e3;
function runtime() {
  const directory = path4.dirname(fileURLToPath(import.meta.url));
  let build = "dev";
  try {
    const manifest = JSON.parse(
      readFileSync3(path4.join(directory, "runtime.json"), "utf8")
    );
    if (manifest.build) build = manifest.build;
  } catch {
  }
  const runDir = path4.join(stateDir(), "run");
  mkdirSync2(runDir, { recursive: true, mode: 448 });
  const hash = createHash("sha256").update(`${build}:${runDir}:${locale}`).digest("hex").slice(0, 16);
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\obsidian-kit-${hash}` : path4.join(runDir, `worker-${hash}.sock`);
  return {
    build,
    directory,
    runDir,
    descriptor: path4.join(runDir, `worker-${hash}.json`),
    pipe
  };
}
function endpoint(config) {
  const parsed = JSON.parse(
    readFileSync3(config.descriptor, "utf8")
  );
  if (!parsed || typeof parsed.build !== "string" || typeof parsed.pid !== "number" || !/^[a-f0-9]{64}$/.test(parsed.token || "")) {
    throw new Error("Invalid worker endpoint descriptor");
  }
  return parsed;
}

// src/server/relay.ts
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function connectOnce(config, ep) {
  if (ep.build !== config.build || !isAlive(ep.pid)) return null;
  return await new Promise((resolve) => {
    const socket = net.connect(config.pipe);
    let settled = false;
    let buf = Buffer.alloc(0);
    const finish = (sock, leftover) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("error", onErr);
      socket.removeListener("close", onErr);
      if (sock) {
        if (leftover?.length) {
          socket.pause();
          socket.unshift(leftover);
          socket.resume();
        }
      } else if (!socket.destroyed) {
        socket.destroy();
      }
      resolve(sock);
    };
    const timer = setTimeout(() => finish(null), 2e3);
    const onErr = () => finish(null);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(10);
      if (nl < 0) {
        if (buf.length > 64) finish(null);
        return;
      }
      const line = buf.subarray(0, nl).toString("utf8");
      if (line !== "ready") {
        finish(null);
        return;
      }
      const leftover = buf.subarray(nl + 1);
      finish(socket, leftover);
    };
    socket.on("error", onErr);
    socket.on("close", onErr);
    socket.on("data", onData);
    socket.once("connect", () => {
      socket.write(JSON.stringify({ token: ep.token, cwd: process.cwd() }) + "\n");
    });
  });
}
function launchWorker(config) {
  const errFd = openSync(path5.join(config.runDir, "worker.log"), "a");
  try {
    const child = spawn(
      process.execPath,
      ["--no-warnings", path5.join(config.directory, "worker.mjs")],
      {
        detached: true,
        stdio: ["ignore", "ignore", errFd],
        env: process.env,
        windowsHide: true
      }
    );
    child.unref();
  } finally {
    closeSync(errFd);
  }
}
async function ensureWorker(config) {
  const deadline = Date.now() + CONNECT_MS;
  let launched = false;
  while (Date.now() < deadline) {
    try {
      const ep = endpoint(config);
      const sock = await connectOnce(config, ep);
      if (sock) return sock;
    } catch {
    }
    if (!launched) {
      launched = true;
      launchWorker(config);
    }
    await delay(100);
  }
  throw new Error("Timed out connecting to obsidian-kit MCP worker");
}
async function main() {
  const config = runtime();
  const socket = await ensureWorker(config);
  const shutdown = () => {
    if (!socket.destroyed) socket.destroy();
  };
  process.stdin.on("end", shutdown);
  process.stdin.on("close", shutdown);
  process.stdout.on("error", shutdown);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  socket.on("data", (chunk) => {
    if (!process.stdout.destroyed) process.stdout.write(chunk);
  });
  process.stdin.on("data", (chunk) => {
    if (!socket.destroyed) socket.write(chunk);
  });
  socket.on("close", () => {
    process.exit(0);
  });
  socket.on("error", () => {
    process.exit(1);
  });
  process.stdin.resume();
}
main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}
`);
  process.exit(1);
});
