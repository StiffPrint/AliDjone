import { cpSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { isReleaseContentPath } from './release-content.mjs';
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
for (const path of [
  "server",
  "lib",
  "public",
  "scripts",
  "tests",
  "deploy",
  "package.json",
  "package-lock.json",
  "README.md",
])
  cpSync(path, `dist/${path}`, {
    recursive: true,
    filter: (source) =>
      isReleaseContentPath(source) && !lstatSync(source).isSymbolicLink(),
  });
console.log(
  "Standalone application built in dist/; no runtime npm dependencies.",
);
