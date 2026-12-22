// Builds the app: bundles src/ into a single index.html in build/
// Usage: node build.mjs -> desktop version (STEP import bundled locally)
// node build.mjs --web -> web version (STEP import loaded from CDN)
import * as esbuild from 'esbuild';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const web = process.argv.includes('--web');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const out = path.resolve('build');
fs.mkdirSync(out, { recursive: true });

const res = await esbuild.build({
  entryPoints: ['src/app.js'],
  bundle: true,
  // The internal build number (package.json: internalVersion) is shown in the header of the web test build only
  define: { __SCHNITTWERK_VERSION__: JSON.stringify(pkg.version), __SCHNITTWERK_BUILD__: JSON.stringify(web ? String(pkg.internalVersion || '') : '') },
  format: 'esm',
  minify: !process.env.NOMIN,
  platform: 'browser',
  external: ['module', 'node:module', 'fs', 'path', 'url'],
  write: false,
  logLevel: 'warning',
});
const appJs = res.outputFiles[0].text;
if (appJs.toLowerCase().includes('</script')) throw new Error('Bundle enthält </script>, kann nicht eingebettet werden');

// Background import (Web Worker), embedded as text and started at runtime
const wres = await esbuild.build({
  entryPoints: ['src/worker.js'],
  bundle: true,
  format: 'iife',
  minify: !process.env.NOMIN,
  platform: 'browser',
  external: ['module', 'node:module', 'fs', 'path', 'url'],
  define: { 'import.meta.url': '"https://invalid.local/"' },
  write: false,
  logLevel: 'warning',
});
const workerJs = wres.outputFiles[0].text;
if (workerJs.toLowerCase().includes('</script')) throw new Error('Worker enthält </script>, kann nicht eingebettet werden');

const wasm = fs.readFileSync('node_modules/manifold-3d/manifold.wasm').toString('base64');
let html = fs.readFileSync('src/index.template.html', 'utf8');
let pre = '';
if (!web) {
  // STEP importer (OpenCascade) sits next to index.html
  const occtDir = path.join(out, 'occt');
  fs.mkdirSync(occtDir, { recursive: true });
  for (const f of ['occt-import-js.js', 'occt-import-js.wasm']) fs.copyFileSync(path.join('node_modules/occt-import-js/dist', f), path.join(occtDir, f));
  pre = "<script>window.SCHNITTWERK_OCCT_BASE='./occt/';</script>\n";
  html = '<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n' + html.replace('<svg width="0"', '</head><body>\n<svg width="0"') + '\n</body></html>';
}
// Fonts (OFL) are embedded as data URLs, so starting the app makes no request to a font service
const fontDir = 'src/fonts';
const fontsCss = fs.readFileSync(path.join(fontDir, 'fonts.css'), 'utf8').replace(/url\(\.\/([\w.-]+\.woff2)\)/g, (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(fontDir, f)).toString('base64')})`);
html = html.replace('{{FONTS_CSS}}', () => fontsCss);
// The web version has no document head of its own; declare the encoding before the large embedded data
if (web) html = '<meta charset="utf-8">\n' + html;
html = html.replace('{{WASM_B64}}', () => wasm).replace('{{WORKER_JS}}', () => workerJs).replace('{{APP_JS}}', () => appJs).replace('<script type="application/octet-stream"', () => pre + '<script type="application/octet-stream"');
// Content Security Policy: the page may run only its own embedded scripts (by hash) and WebAssembly, and may not
// connect anywhere. Nothing from a loaded file can load code or send data to the internet. The desktop app gets it
// always; the web version only with SCHNITTWERK_CSP=1 (used by the UI test), because a web host may add its own
// scripts. The web version additionally needs the STEP importer from the CDN.
const hashes = [];
for (const m of html.matchAll(/<script(?![^>]*type="(?:application\/octet-stream|text\/plain)")[^>]*>([\s\S]*?)<\/script>/g)) {
  hashes.push(`'sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
}
const cdn = web ? ' https://cdn.jsdelivr.net' : '';
const csp = [
  "default-src 'none'",
  // 'unsafe-eval': the geometry kernel (manifold-3d 3.x, Emscripten embind) generates its bindings with new Function
  // while loading. Injected script tags and inline event handlers stay blocked; the app never evaluates text from files.
  `script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' ${hashes.join(' ')}${cdn}`,
  'worker-src blob:',
  `connect-src 'self' data: blob:${cdn}`,
  "img-src 'self' data: blob:",
  'font-src data:',
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
html = html.replace('{{CSP}}', () => (!web || process.env.SCHNITTWERK_CSP === '1') ? `<meta http-equiv="Content-Security-Policy" content="${csp}">\n` : '');
const file = path.join(out, web ? 'schnittwerk-web.html' : 'index.html');
fs.writeFileSync(file, html);
console.log('Gebaut:', file, (fs.statSync(file).size / 1e6).toFixed(1), 'MB');
