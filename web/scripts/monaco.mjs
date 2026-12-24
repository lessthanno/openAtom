// Serve the pinned AMD distribution, workers and license from the same origin.
import { cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
const pkg = dirname(createRequire(import.meta.url).resolve("monaco-editor/package.json"));
const dest = new URL("../public/monaco/", import.meta.url);
mkdirSync(dest, { recursive: true });
cpSync(resolve(pkg, "min/vs"), new URL("vs/", dest), { recursive: true });
cpSync(resolve(pkg, "LICENSE"), new URL("LICENSE", dest));
cpSync(resolve(pkg, "ThirdPartyNotices.txt"), new URL("ThirdPartyNotices.txt", dest));
