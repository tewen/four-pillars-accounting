// SPDX-License-Identifier: AGPL-3.0-only
/* global console, process */
// Writes .vercel/output (Vercel Build Output API v3): the web app as static files and the API as one
// function. Run by `pnpm build:vercel` after the web build.
import { cp, mkdir, realpath, rm, writeFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const api = path.join(root, "apps/api");
const out = path.join(root, ".vercel/output");
const fn = path.join(out, "functions/api.func");
const { build } = createRequire(path.join(api, "package.json"))("esbuild");
const json = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + "\n");

await rm(out, { recursive: true, force: true });
await mkdir(fn, { recursive: true });
await cp(path.join(root, "apps/web/dist"), path.join(out, "static"), { recursive: true });

await build({
  entryPoints: [path.join(api, "src/vercel.ts")],
  outfile: path.join(fn, "index.js"),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  // argon2 is a native addon, copied below; pg-native is an optional dependency of pg we do not use.
  external: ["@node-rs/argon2", "pg-native"],
  logLevel: "warning",
});

// The addon and its binary for the platform doing the build (Vercel builds on Linux).
const argon2 = await realpath(path.join(api, "node_modules/@node-rs/argon2"));
const scope = path.dirname(argon2);
const packages = (await readdir(scope)).filter((p) => p.startsWith("argon2"));
if (packages.length < 2) throw new Error(`No @node-rs/argon2 binary installed for ${process.platform}-${process.arch}`);
for (const p of packages) {
  await cp(await realpath(path.join(scope, p)), path.join(fn, "node_modules/@node-rs", p), { recursive: true, dereference: true });
}

await json(path.join(fn, ".vc-config.json"), {
  runtime: "nodejs24.x",
  handler: "index.js",
  launcherType: "Nodejs",
  shouldAddHelpers: false,
  maxDuration: 60,
});
await json(path.join(out, "config.json"), {
  version: 3,
  routes: [
    { src: "^/api(?:/.*)?$", dest: "/api" },
    { src: "^/assets/.*$", headers: { "cache-control": "public, max-age=31536000, immutable" }, continue: true },
    { handle: "filesystem" },
    { src: "^/assets/.*$", status: 404 },
    { src: "^/.*$", dest: "/index.html" },
  ],
});
console.log(`Wrote ${path.relative(root, out)} (${packages.join(", ")})`);
