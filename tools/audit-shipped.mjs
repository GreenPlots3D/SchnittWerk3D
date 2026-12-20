// Dependency audit that covers what the installer actually ships.
// The libraries bundled into the app (three, manifold-3d, ...) are devDependencies, because esbuild copies them into
// build/ and electron-builder must not add node_modules to the installer. `npm audit --omit=dev` would therefore
// skip them. This script audits the whole dependency tree and fails
// - on any known vulnerability, whatever its severity, in a package that ends up in the installer: every package
//   esbuild bundles from src/app.js and src/worker.js, the copied WebAssembly modules, and the Electron runtime;
// - on a high or critical vulnerability anywhere else (build and test tooling).
// Usage: node tools/audit-shipped.mjs
import { execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';

const pkgOf = (file) => {
  const m = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/g);
  return m ? m[m.length - 1].slice('node_modules/'.length) : null;
};

const shipped = new Set(['electron', 'manifold-3d', 'occt-import-js']);
for (const [entry, format] of [['src/app.js', 'esm'], ['src/worker.js', 'iife']]) {
  const res = await esbuild.build({ entryPoints: [entry], bundle: true, format, platform: 'browser', external: ['module', 'node:module', 'fs', 'path', 'url'], write: false, metafile: true, logLevel: 'error' });
  for (const file of Object.keys(res.metafile.inputs)) { const p = pkgOf(file); if (p) shipped.add(p); }
}
console.log(`Shipped packages: ${[...shipped].sort().join(', ')}`);

let out;
try { out = execFileSync('npm', ['audit', '--json'], { encoding: 'utf8', shell: process.platform === 'win32' }); } catch (e) { out = e.stdout; }
const report = JSON.parse(out);
if (report.error) throw new Error(`npm audit failed: ${report.error.summary || JSON.stringify(report.error)}`);
const vulns = Object.values(report.vulnerabilities || {});

const fail = [], note = [];
for (const v of vulns) {
  const line = `${v.name} (${v.severity})${v.isDirect ? ', direct' : ''}`;
  if (shipped.has(v.name)) fail.push(`${line}: shipped with the app`);
  else if (v.severity === 'high' || v.severity === 'critical') fail.push(`${line}: build/test tooling`);
  else note.push(line);
}
if (note.length) console.log(`Build/test tooling, below high (reported, not blocking):\n  ${note.join('\n  ')}`);
if (fail.length) { console.error(`Blocking vulnerabilities:\n  ${fail.join('\n  ')}`); process.exit(1); }
console.log('No vulnerability in shipped packages, none high or critical in tooling.');
