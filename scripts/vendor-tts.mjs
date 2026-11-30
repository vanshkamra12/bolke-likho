// Copies the built-in Hindi voice (eSpeak NG, compiled to WebAssembly) from
// node_modules into public/tts/, so the app serves it from its own origin and
// it works offline. Runs before `vite` and `vite build` (see package.json).
//
// The npm package ships data for ~100 languages (24 MB). Only the files Hindi
// needs are kept (plus English, which eSpeak switches to for Latin-script words):
// each kept file is copied byte for byte, unmodified, into public/tts/hi-data.bin.
// src/lib/tts-builtin.ts puts them back at their original offsets when loading.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve("@echogarden/espeak-ng-emscripten/package.json"));
const out = join(root, "public", "tts");

const KEEP = ["phontab", "phonindex", "phondata", "intonations", "hi_dict", "lang/inc/hi", "en_dict", "lang/gmw/en"];
const PREFIX = "/usr/share/espeak-ng-data/";

const js = readFileSync(join(pkgDir, "espeak-ng.js"), "utf8");
const data = readFileSync(join(pkgDir, "espeak-ng.data"));
const files = [...js.matchAll(/filename:"([^"]+)",start:(\d+),end:(\d+)/g)].map((m) => ({
  name: m[1],
  start: Number(m[2]),
  end: Number(m[3]),
}));
const kept = files.filter((f) => KEEP.includes(f.name.slice(PREFIX.length)));
if (kept.length !== KEEP.length) {
  throw new Error(`eSpeak data: expected ${KEEP.length} files, found ${kept.map((f) => f.name).join(", ")}`);
}

mkdirSync(out, { recursive: true });
copyFileSync(join(pkgDir, "espeak-ng.js"), join(out, "espeak-ng.js"));
copyFileSync(join(pkgDir, "COPYING"), join(out, "COPYING"));
writeFileSync(join(out, "hi-data.bin"), Buffer.concat(kept.map((f) => data.subarray(f.start, f.end))));
writeFileSync(
  join(out, "hi-data.json"),
  JSON.stringify({ packageSize: data.length, files: kept.map(({ name, start, end }) => ({ name, start, end })) }),
);
const version = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version;
writeFileSync(
  join(out, "README.txt"),
  `Built-in Hindi voice: eSpeak NG (https://github.com/espeak-ng/espeak-ng), compiled to\n` +
    `WebAssembly by the Echogarden project, npm package @echogarden/espeak-ng-emscripten@${version}\n` +
    `(source: https://github.com/echogarden-project/espeak-ng-emscripten).\n` +
    `Licensed under the GNU General Public License v3; see COPYING.\n` +
    `espeak-ng.js is unmodified. hi-data.bin holds unmodified eSpeak NG data files\n` +
    `(listed in hi-data.json) taken from the package's espeak-ng.data.\n`,
);
const kb = (n) => `${Math.round(n / 1024)} KB`;
console.log(`vendor-tts: espeak-ng.js ${kb(js.length)}, hi-data.bin ${kb(kept.reduce((a, f) => a + f.end - f.start, 0))}`);
