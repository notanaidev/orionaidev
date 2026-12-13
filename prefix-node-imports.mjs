// Pages re-bundles public/_worker.js with an old default compatibility date that only knows Node built-ins as "node:x".
import { readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
const file = process.argv[2];
const names = new Set(builtinModules.filter(m => !m.startsWith("_")));
const out = readFileSync(file, "utf8").replace(/(from |import\()"([^"]+)"/g, (m, kw, name) =>
  !name.startsWith("node:") && (names.has(name) || names.has(name.split("/")[0])) ? `${kw}"node:${name}"` : m);
writeFileSync(file, out);
