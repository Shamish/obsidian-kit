import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "dist");
const obsidianDist = path.join(dist, "obsidian");

const nodeEsmBanner =
  "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);";

async function main() {
  await rm(dist, { recursive: true, force: true });
  await mkdir(obsidianDist, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(root, "src/core/vaults.ts")],
    outfile: path.join(obsidianDist, "vaults.mjs"),
    platform: "node", format: "esm", bundle: true,
  });

  // 1. Build lazy CodeMirror 6 editor bundle -> dist/editor.js.gz
  const editorOut = await esbuild.build({
    entryPoints: [path.join(root, "src", "viewer", "editor.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    minify: true,
    sourcemap: false,
  });
  const editorJs = editorOut.outputFiles[0].contents;
  const editorHash = createHash("sha256").update(editorJs).digest("hex");
  const editorUri = `ui://obsidian-kit/editor-${editorHash.slice(0, 16)}.js.gz`;
  await writeFile(path.join(dist, "editor.js.gz"), gzipSync(editorJs, { level: 9 }));

  // 2. Build viewer app bundle -> inline into dist/viewer.html
  const viewerOut = await esbuild.build({
    entryPoints: [path.join(root, "src", "viewer", "index.ts")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    minify: true,
    define: {
      OBSIDIAN_KIT_EDITOR_RESOURCE: JSON.stringify(editorUri),
      OBSIDIAN_KIT_EDITOR_HASH: JSON.stringify(editorHash),
    },
  });
  const viewerJs = viewerOut.outputFiles[0].text.replaceAll("</script>", "<\\/script>");
  const htmlTemplate = await readFile(
    path.join(root, "src", "viewer", "index.html"),
    "utf8",
  );
  const viewerHtml = htmlTemplate.replace(
    "<!-- APP_SCRIPT -->",
    () => `<script>${viewerJs}</script>`,
  );
  await writeFile(path.join(dist, "viewer.html"), viewerHtml, "utf8");

  // 3. Build MCP relay, worker, and service -> dist/*.mjs
  const logoSvg = await readFile(path.join(root, "assets", "logo.svg"), "utf8");
  await esbuild.build({
    entryPoints: [
      path.join(root, "src", "server", "relay.ts"),
      path.join(root, "src", "server", "worker.ts"),
      path.join(root, "src", "server", "service.ts"),
    ],
    outdir: dist,
    bundle: true,
    format: "esm",
    platform: "node",
    target: ["node22"],
    outExtension: { ".js": ".mjs" },
    external: ["node:*"],
    banner: { js: nodeEsmBanner },
    define: { OBSIDIAN_KIT_LOGO_SVG: JSON.stringify(logoSvg) },
  });

  // 4. Write runtime build descriptor AFTER HTML & server bundles so build hash captures all
  const [relayBytes, workerBytes, serviceBytes] = await Promise.all([
    readFile(path.join(dist, "relay.mjs")),
    readFile(path.join(dist, "worker.mjs")),
    readFile(path.join(dist, "service.mjs")),
  ]);
  const buildHash = createHash("sha256")
    .update(viewerHtml)
    .update(editorHash)
    .update(relayBytes)
    .update(workerBytes)
    .update(serviceBytes)
    .digest("hex")
    .slice(0, 20);
  await writeFile(
    path.join(dist, "runtime.json"),
    JSON.stringify({ build: buildHash, editorUri, editorHash }, null, 2),
    "utf8",
  );

  // 5. Build Obsidian companion plugin -> dist/obsidian/main.js + manifest.json
  await esbuild.build({
    entryPoints: [path.join(root, "src", "obsidian", "main.ts")],
    outfile: path.join(obsidianDist, "main.js"),
    bundle: true,
    format: "cjs",
    platform: "node",
    target: ["node20"],
    external: ["obsidian", "electron", "node:*"],
  });
  await copyFile(
    path.join(root, "obsidian-manifest.json"),
    path.join(obsidianDist, "manifest.json"),
  );

  console.log(
    `Built obsidian-kit (build=${buildHash}, editor=${(editorJs.byteLength / 1024).toFixed(1)} KiB raw)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
