// Compares two copies of the project (for example the local working copy and a checkout of main) before a hand-over,
// so that no copy silently falls behind: lists files that exist on one side only, files whose content differs, and
// every difference in package.json that changes what is built or shipped (dependency versions, overrides, fuses,
// build settings). Lock files are compared by the resolved version of each package.
//
//   node tools/compare-source.mjs <copy A> <copy B> [--names A,B] [--ignore .github,vscode-vorlage]
//
// --ignore leaves out paths that are kept on one side only on purpose (prefixes, comma-separated).
//
// Exit code 0: the copies match, 1: differences found (listed), 2: wrong arguments.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const ni = args.indexOf('--names');
const names = ni >= 0 ? args.splice(ni, 2)[1].split(',') : ['A', 'B'];
const ii = args.indexOf('--ignore');
const ignore = ii >= 0 ? args.splice(ii, 2)[1].split(',').filter(Boolean) : [];
if (args.length !== 2) { console.error('usage: node tools/compare-source.mjs <copy A> <copy B> [--names A,B] [--ignore prefix,...]'); process.exit(2); }
const [rootA, rootB] = args.map((a) => path.resolve(a));

// Build output, local data and files that are private by design on one side
const SKIP_DIR = new Set(['node_modules', 'build', 'release', '.git', 'docs', 'ergebnisse', 'real', '.bench', 'screenshots']);
const SKIP_FILE = /^(UMSETZUNGSLISTE\.md|Schnittwerk-sofort-testen\.html|IN-ARBEIT\.txt|modelle\.json|real-modelle\.json|vergleichsstand\.json|.*\.(orig|log|stl|3mf|step|stp|obj|schnittwerk))$/i;

function walk(root, dir = '', out = new Map()) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (ignore.some((p) => rel === p || rel.startsWith(p + '/'))) continue;
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walk(root, rel, out); continue; }
    if (!e.isFile() || SKIP_FILE.test(e.name)) continue;
    // line endings do not count as a difference (Windows working copy against a Git checkout)
    const text = fs.readFileSync(path.join(root, rel));
    const norm = text.includes(0) ? text : Buffer.from(text.toString('utf8').replace(/\r\n/g, '\n'));
    out.set(rel, crypto.createHash('sha256').update(norm).digest('hex'));
  }
  return out;
}

const a = walk(rootA), b = walk(rootB);
const onlyA = [...a.keys()].filter((k) => !b.has(k)).sort();
const onlyB = [...b.keys()].filter((k) => !a.has(k)).sort();
const differ = [...a.keys()].filter((k) => b.has(k) && a.get(k) !== b.get(k)).sort();

// package.json: everything that changes the build, flattened to "key.path = value"
const flat = (o, pre = '', out = {}) => {
  for (const [k, v] of Object.entries(o || {})) {
    const key = pre ? `${pre}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, key, out); else out[key] = JSON.stringify(v);
  }
  return out;
};
const readJson = (root, f) => { try { return JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')); } catch { return null; } };
const pkgDiff = [];
const pa = readJson(rootA, 'package.json'), pb = readJson(rootB, 'package.json');
if (pa && pb) {
  const fa = flat(pa), fb = flat(pb);
  for (const k of [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort()) {
    if (fa[k] !== fb[k]) pkgDiff.push(`${k}: ${names[0]} ${fa[k] ?? '(missing)'} | ${names[1]} ${fb[k] ?? '(missing)'}`);
  }
}
// package-lock.json: resolved versions per package
const lockDiff = [];
const la = readJson(rootA, 'package-lock.json'), lb = readJson(rootB, 'package-lock.json');
if (la && lb) {
  const va = Object.fromEntries(Object.entries(la.packages || {}).map(([k, v]) => [k, v.version]));
  const vb = Object.fromEntries(Object.entries(lb.packages || {}).map(([k, v]) => [k, v.version]));
  for (const k of [...new Set([...Object.keys(va), ...Object.keys(vb)])].sort()) {
    if (k && va[k] !== vb[k]) lockDiff.push(`${k.replace(/^node_modules\//, '')}: ${names[0]} ${va[k] ?? '-'} | ${names[1]} ${vb[k] ?? '-'}`);
  }
} else if (la || lb) lockDiff.push(`package-lock.json only in ${la ? names[0] : names[1]}`);

const section = (title, list) => { if (list.length) { console.log(`\n${title} (${list.length})`); for (const x of list) console.log('  ' + x); } };
console.log(`Compared ${names[0]} (${a.size} files) with ${names[1]} (${b.size} files)`);
section(`Only in ${names[0]}`, onlyA);
section(`Only in ${names[1]}`, onlyB);
section('Different content', differ);
section('package.json', pkgDiff);
section('package-lock.json (resolved versions)', lockDiff.slice(0, 200));
const n = onlyA.length + onlyB.length + differ.length + pkgDiff.length + lockDiff.length;
console.log(n ? `\n${n} differences.` : '\nNo differences.');
process.exit(n ? 1 : 0);
