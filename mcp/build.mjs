// mcp/server.ts → 한 파일 번들(+ web-ifc wasm) → Claude 데스크톱 확장(.mcpb)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const out = path.join(here, "build", "bundle");
fs.rmSync(path.join(here, "build"), { recursive: true, force: true });
fs.mkdirSync(path.join(out, "server"), { recursive: true });

await build({
  entryPoints: [path.join(here, "server.ts")],
  outfile: path.join(out, "server", "index.js"),
  bundle: true, platform: "node", target: "node20", format: "cjs", minify: false, sourcemap: false,
  logLevel: "warning",
});
fs.copyFileSync(path.join(root, "node_modules", "web-ifc", "web-ifc-node.wasm"), path.join(out, "server", "web-ifc-node.wasm"));
fs.copyFileSync(path.join(here, "manifest.json"), path.join(out, "manifest.json"));
fs.copyFileSync(path.join(here, "README.md"), path.join(out, "README.md"));
for (const f of ["icon.png"]) if (fs.existsSync(path.join(here, f))) fs.copyFileSync(path.join(here, f), path.join(out, f));

const cli = path.join(here, "node_modules", "@anthropic-ai", "mcpb", "dist", "cli", "cli.js");
execFileSync(process.execPath, [cli, "validate", path.join(out, "manifest.json")], { stdio: "inherit" });
execFileSync(process.execPath, [cli, "pack", out, path.join(here, "build", "buildlex.mcpb")], { stdio: "inherit" });
console.log("→", path.relative(root, path.join(here, "build", "buildlex.mcpb")));
