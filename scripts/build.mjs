import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
await rm("dist", { recursive: true, force: true });
await mkdir("dist/ui", { recursive: true });
const node = { bundle: true, platform: "node", target: "node24", external: ["electron"], alias: { yaml: "./node_modules/yaml/browser/index.js" }, logLevel: "warning" };
await Promise.all([
  build({ ...node, entryPoints: ["src/app/main.ts"], outfile: "dist/app/main.cjs", format: "cjs" }),
  build({ ...node, entryPoints: ["src/app/preload.ts"], outfile: "dist/app/preload.cjs", format: "cjs" }),
  build({ ...node, entryPoints: ["src/cli.ts"], outfile: "dist/cli.mjs", format: "esm" }),
  build({ bundle: true, entryPoints: ["src/ui/app.ts"], outfile: "dist/ui/app.js", format: "iife", target: "chrome140", logLevel: "warning" }),
  cp("assets/voices", "dist/voices", { recursive: true }),
  cp("src/ui/index.html", "dist/ui/index.html"), cp("src/ui/style.css", "dist/ui/style.css"), cp("assets/icon.svg", "dist/ui/icon.svg"), cp("assets/icon.png", "dist/icon.png"),
]);
