// Verifies that the Electron fuses in a built app match "electronFuses" in package.json, so a release can never
// ship with a fuse in another state than configured (for example one switched on for a test build).
// Usage: node tools/check-fuses.cjs <path to the app executable>
const fs = require('node:fs');
const path = require('node:path');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');

// Fuse states in the binary: ASCII '1' = on, '0' = off
const ON = 49, OFF = 48;

const exe = process.argv[2];
if (!exe || !fs.existsSync(exe)) { console.error(`App not found: ${exe}`); process.exit(1); }
const wanted = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).build.electronFuses;

getCurrentFuseWire(exe).then((wire) => {
  const bad = [];
  for (const [key, on] of Object.entries(wanted)) {
    const name = key[0].toUpperCase() + key.slice(1);
    const idx = FuseV1Options[name];
    if (idx === undefined) { bad.push(`${key}: unknown fuse`); continue; }
    const state = wire[idx] === ON ? true : wire[idx] === OFF ? false : null;
    console.log(`${name}: ${state === null ? 'not set' : state ? 'on' : 'off'}${state === on ? '' : ` (expected ${on ? 'on' : 'off'})`}`);
    if (state !== on) bad.push(name);
  }
  if (bad.length) { console.error(`Fuses not as configured: ${bad.join(', ')}`); process.exit(1); }
  console.log('All fuses as configured.');
}).catch((e) => { console.error(e); process.exit(1); });
