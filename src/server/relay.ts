import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  runtime,
  endpoint,
  CONNECT_MS,
  type RuntimeConfig,
  type WorkerEndpoint,
} from "./runtime";

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function connectOnce(
  config: RuntimeConfig,
  ep: WorkerEndpoint,
): Promise<net.Socket | null> {
  if (ep.build !== config.build || !isAlive(ep.pid)) return null;
  return await new Promise<net.Socket | null>((resolve) => {
    const socket = net.connect(config.pipe);
    let settled = false;
    let buf = Buffer.alloc(0);
    const finish = (sock: net.Socket | null, leftover?: Buffer) => {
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
    const timer = setTimeout(() => finish(null), 2000);
    const onErr = () => finish(null);
    const onData = (chunk: Buffer) => {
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

function launchWorker(config: RuntimeConfig): void {
  const errFd = openSync(path.join(config.runDir, "worker.log"), "a");
  try {
    const child = spawn(
      process.execPath,
      ["--no-warnings", path.join(config.directory, "worker.mjs")],
      {
        detached: true,
        stdio: ["ignore", "ignore", errFd],
        env: process.env,
        windowsHide: true,
      },
    );
    child.unref();
  } finally {
    closeSync(errFd);
  }
}

async function ensureWorker(config: RuntimeConfig): Promise<net.Socket> {
  const deadline = Date.now() + CONNECT_MS;
  let launched = false;
  while (Date.now() < deadline) {
    try {
      const ep = endpoint(config);
      const sock = await connectOnce(config, ep);
      if (sock) return sock;
    } catch {
      // Worker not started yet.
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
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
