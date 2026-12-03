import path from "node:path";
import net from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { rename, unlink, writeFile } from "node:fs/promises";
import { runtime, endpoint, idleMs } from "./runtime";
import { closeAllIndexes } from "../index/store";

const config = runtime();
const token = randomBytes(32).toString("hex");
const clients = new Set<net.Socket>();
let idle: ReturnType<typeof setTimeout> | undefined;
let closing = false;
let service: Promise<typeof import("./service")> | undefined;

async function stop() {
  if (closing) return;
  closing = true;
  if (idle) clearTimeout(idle);
  let owned = false;
  try {
    owned = endpoint(config).token === token;
  } catch {
    // Already removed.
  }
  if (owned) await unlink(config.descriptor).catch(() => {});
  for (const s of clients) s.destroy();
  closeAllIndexes();
  server.close();
}

function scheduleExit() {
  if (idle) clearTimeout(idle);
  if (!clients.size) {
    idle = setTimeout(() => void stop(), idleMs());
  }
}

process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());

const server = net.createServer((socket) => {
  if (closing || clients.size >= 64) {
    socket.destroy();
    return;
  }
  if (idle) clearTimeout(idle);
  clients.add(socket);
  let handle: { close(): Promise<void> } | undefined;
  const timer = setTimeout(() => socket.destroy(), 3000);
  let auth = Buffer.alloc(0);

  socket.on("error", () => {});
  socket.once("close", () => {
    clearTimeout(timer);
    clients.delete(socket);
    void handle?.close();
    scheduleExit();
  });

  const authenticate = (chunk: Buffer) => {
    auth = Buffer.concat([auth, chunk]);
    const newline = auth.indexOf(10);
    if (auth.length > 256 * 1024) {
      socket.destroy();
      return;
    }
    if (newline < 0) return;
    socket.pause();
    socket.removeListener("data", authenticate);
    clearTimeout(timer);
    let hello: { token?: unknown; cwd?: unknown } | null;
    try {
      hello = JSON.parse(auth.subarray(0, newline).toString("utf8"));
    } catch {
      socket.destroy();
      return;
    }
    const supplied = hello?.token;
    const cwd = hello?.cwd;
    if (
      typeof cwd !== "string" || !path.isAbsolute(cwd) ||
      typeof supplied !== "string" ||
      !/^[a-f0-9]{64}$/.test(supplied) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))
    ) {
      socket.destroy();
      return;
    }
    if (auth.length !== newline + 1) {
      socket.destroy();
      return;
    }
    service ||= import(new URL("./service.mjs", import.meta.url).href).catch((err) => {
      service = undefined;
      throw err;
    });
    void service
      .then(({ serveConnection }) => {
        if (socket.destroyed) return;
        handle = serveConnection(socket, cwd);
        socket.write("ready\n");
        socket.resume();
      })
      .catch((err) => {
        console.error("Failed to attach obsidian-kit connection:", err);
        socket.destroy();
      });
  };

  socket.on("data", authenticate);
});

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") {
    console.error("obsidian-kit worker failed:", error.code || error.message);
  }
  process.exitCode = error.code === "EADDRINUSE" ? 0 : 1;
});

async function start() {
  if (process.platform !== "win32") {
    let liveCurrent = false;
    try {
      const ep = endpoint(config);
      if (ep.build === config.build && ep.pid > 0) {
        process.kill(ep.pid, 0);
        liveCurrent = true;
      }
    } catch {
      liveCurrent = false;
    }
    if (!liveCurrent) {
      await unlink(config.pipe).catch(() => {});
    }
  }

  server.listen(config.pipe, async () => {
    const temporary = `${config.descriptor}.${process.pid}.tmp`;
    try {
      await writeFile(
        temporary,
        JSON.stringify({ build: config.build, pid: process.pid, token }),
        { mode: 0o600 },
      );
      await rename(temporary, config.descriptor);
      scheduleExit();
    } catch {
      await unlink(temporary).catch(() => {});
      void stop();
    }
  });
}

void start();
