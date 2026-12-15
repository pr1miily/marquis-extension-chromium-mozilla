// Builds the readable (unminified) copies of the third-party libraries Marquis ships in scripts/, from the pinned
// npm packages in package.json. The Chrome Web Store rejected the minified vendor files: math.min.js carried
// core-js polyfills (an IE "javascript:" iframe trick) and jsPDF a PDFObject script URL on cdnjs.
//   cd tools/vendor && npm ci && npm run build
// Writes:
//   scripts/math.js        math.js as the global `math` (create(all)), bundled from its ES modules: no core-js
//   scripts/jspdf.umd.js   jsPDF's UMD build without comments and without the cdnjs PDFObject default
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const version = name => JSON.parse(fs.readFileSync(path.join(HERE, 'node_modules', name, 'package.json'), 'utf8')).version;

const mathOut = path.join(ROOT, 'scripts/math.js');
await build({
    stdin: { contents: "import { create, all } from 'mathjs'; globalThis.math = create(all);", resolveDir: HERE },
    bundle: true, minify: false, format: 'iife', target: 'es2022', legalComments: 'eof', logLevel: 'warning', outfile: mathOut,
    banner: { js: `// math.js ${version('mathjs')} (Apache-2.0, https://github.com/josdejong/mathjs) and its dependencies, built by tools/vendor/build_vendor.mjs.` },
});

// output('pdfobjectnewwindow') loads PDFObject from cdnjs unless the caller passes options.pdfObjectUrl.
// Marquis never uses that output type; the default is removed so no remote script address is left in the file.
const CDN = 'var pdfObjectUrl = "https://cdnjs.cloudflare.com/ajax/libs/pdfobject/2.1.1/pdfobject.min.js";';
const src = fs.readFileSync(path.join(HERE, 'node_modules/jspdf/dist/jspdf.umd.js'), 'utf8');
if (src.split(CDN).length !== 2) throw new Error('jsPDF: the PDFObject default was not found exactly once');
const patched = src.replace(CDN, 'if (!options.pdfObjectUrl) throw new Error("pdfobjectnewwindow needs options.pdfObjectUrl (no remote default in Marquis)"); var pdfObjectUrl = options.pdfObjectUrl;');
const { code } = await transform(patched, { loader: 'js', legalComments: 'inline', target: 'es2015' }); // drops other comments and the source map line
const pdfOut = path.join(ROOT, 'scripts/jspdf.umd.js');
fs.writeFileSync(pdfOut, `// jsPDF ${version('jspdf')} (MIT, https://github.com/parallax/jsPDF), UMD build without comments and without the remote PDFObject default; made by tools/vendor/build_vendor.mjs.\n${code}`);

// Self-check: nothing that loads or builds code from outside the package.
// Allowed: GitHub project pages named *.js (decimal.js) and the source credit in jsPDF's md5 @license comment.
const BAD = /cdnjs|jsdelivr|unpkg|IE_PROTO|ActiveXObject|["']java["']\s*\+|javascript:|\beval\(|new Function\(|sourceMappingURL|https?:\/\/(?!github\.com\/|www\.myersdaily\.org\/joseph\/javascript\/md5\.js)[^\s"'`)]+\.m?js\b/;
for (const f of [mathOut, pdfOut]) {
    const text = fs.readFileSync(f, 'utf8');
    const hit = text.match(BAD);
    if (hit) throw new Error(`${path.relative(ROOT, f)} still contains "${hit[0]}"`);
    console.log(`${path.relative(ROOT, f)} ${text.length} bytes`);
}
