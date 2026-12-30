// Schnittwerk 3D - user interface smoke test
// Opens the built web version (build/schnittwerk-web.html) in a headless Chromium and uses every tool once on the
// built-in example figure: settings window, magic wand, brush, lasso, points, neck finder, plane, contour, painting, text, rotate
// and auto-orient, parts tool, fit test, connectors, plate view and 3MF export.
// Each step fails on a JavaScript error in the page or when the expected result (selection, new part, ...) is
// missing. Run after `npm run build:web` with `npm run test:ui` (needs Playwright with Chromium: `npm i --no-save playwright && npx playwright install chromium`).
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const DIR = path.dirname(fileURLToPath(import.meta.url));
const HTML = 'file://' + path.join(DIR, '..', 'build', 'schnittwerk-web.html');

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
// German locale: the steps below wait for German status texts; the English interface has its own step at the end
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'de-DE' });
await page.addInitScript(() => { window.__noExplodeAnim = true; }); // positions are read right after a click; one step turns the glide on
let pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
const results = [];

const api = (fn, arg) => page.evaluate(fn, arg);
const idle = async () => {
  await page.waitForTimeout(300);
  await page.waitForFunction(() => document.getElementById('status').dataset.kind !== 'busy' && !document.body.classList.contains('working') && !document.body.classList.contains('is-busy'), null, { timeout: 300000, polling: 100 });
};
const fresh = async () => {
  await page.goto(HTML);
  await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await page.click('#emptyDemo');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('Beispielfigur geladen'), null, { timeout: 60000 });
  await page.waitForTimeout(500);
};
const nParts = () => page.$$eval('#parts li.part:not(.dowel)', (l) => l.length);
const status = () => page.textContent('#status');
// Screen position of a point given relative to the bounding box of the selected part (0..1 per axis)
const at = async (fx, fy, fz) => {
  const b = await api(() => window.__schnittwerk.partBox());
  const q = [0, 1, 2].map((k) => b.min[k] + (b.max[k] - b.min[k]) * [fx, fy, fz][k]);
  return api((q) => window.__schnittwerk.toScreen(q), q);
};
// Screen point on the model surface at relative height fz: scans a horizontal line across the part and returns
// the middle of the longest run of hits (projected bounding-box points can miss thin or off-centre models).
const onModel = async (fz, fx = 0.5) => {
  const xs = [];
  for (let i = 0; i <= 60; i++) {
    const xy = await at(i / 60, 0.5, fz);
    xs.push({ xy, hit: await api(([x, y]) => window.__schnittwerk.hitAny(x, y), xy) });
  }
  let best = null, run = [];
  for (const s of [...xs, { hit: false }]) {
    if (s.hit) { run.push(s); continue; }
    if (run.length && (!best || run.length > best.length)) best = run;
    run = [];
  }
  if (!best) throw new Error(`Modell auf Höhe ${fz} nicht getroffen`);
  const a = best[0].xy, b = best[best.length - 1].xy;
  return [a[0] + (b[0] - a[0]) * fx, a[1] + (b[1] - a[1]) * fx];
};
const press = async (k) => { await page.keyboard.press(k); await page.waitForTimeout(400); await idle(); };
const click = async (xy, mods = []) => { for (const m of mods) await page.keyboard.down(m); await page.mouse.click(xy[0], xy[1]); for (const m of mods) await page.keyboard.up(m); await page.waitForTimeout(300); await idle(); };
const waitStatus = (re, timeout = 120000) => page.waitForFunction((s) => new RegExp(s).test(document.getElementById('status').textContent), re.source, { timeout });

// UI_ONLY=text runs only the steps whose name contains the text, several texts separated by | (after a failure: re-run just that step)
let sqBefore = null;
const near = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.5 + 1e-6 * Math.abs(b[i]));
async function step(name, fn) {
  if (process.env.UI_ONLY && !process.env.UI_ONLY.split('|').some((s) => name.includes(s))) return;
  pageErrors = [];
  const t0 = Date.now();
  let res = 'ok', note = '';
  try { note = (await fn()) || ''; } catch (e) { res = 'FEHLER'; note = e.message.split('\n')[0].slice(0, 160); }
  if (pageErrors.length) { res = 'FEHLER'; note = 'Seitenfehler: ' + pageErrors[0].slice(0, 140) + (note ? ' | ' + note : ''); }
  results.push([name, res, ((Date.now() - t0) / 1000).toFixed(1) + ' s', note]);
  console.log(`${res === 'ok' ? '  ' : '!!'} ${name.padEnd(34)} ${res.padEnd(7)} ${note}`);
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

// C-shaped bracket as binary STL: bottom flange x 0..40, bar x 0..4, top flange x 0..28 (z 36..40), extruded along y 0..60
function bracketStl(scale = 1) {
  const prof = [[0, 0], [40, 0], [40, 4], [4, 4], [4, 36], [28, 36], [28, 40], [0, 40]];
  const W = 60 * scale, area = prof.reduce((s, p, i) => { const q = prof[(i + 1) % prof.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
  const P = (area > 0 ? prof.slice() : prof.slice().reverse()).map((q) => [q[0] * scale, q[1] * scale]); // counter-clockwise in (x,z)
  const tris = [], tri = (a, b, c) => tris.push([a, b, c]);
  // ear clipping of the profile
  const idx = P.map((_, i) => i), cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p, a, b, c) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
  const caps = [];
  while (idx.length > 3) {
    let cut = false;
    for (let i = 0; i < idx.length && !cut; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
      if (cross(P[a], P[b], P[c]) <= 0) continue;
      if (idx.some((k) => k !== a && k !== b && k !== c && inside(P[k], P[a], P[b], P[c]))) continue;
      caps.push([a, b, c]); idx.splice(i, 1); cut = true;
    }
    if (!cut) throw new Error('ear clipping failed');
  }
  caps.push([idx[0], idx[1], idx[2]]);
  const V = (i, y) => [P[i][0], y, P[i][1]];
  // front cap (y = 0) faces -y, back cap (y = W) faces +y
  for (const [a, b, c] of caps) { tri(V(a, 0), V(c, 0), V(b, 0)); tri(V(a, W), V(b, W), V(c, W)); }
  for (let i = 0; i < P.length; i++) { const j = (i + 1) % P.length; tri(V(i, 0), V(j, 0), V(j, W)); tri(V(i, 0), V(j, W), V(i, W)); }
  const buf = Buffer.alloc(84 + tris.length * 50); buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, k) => { const o = 84 + k * 50 + 12; t.forEach((v, q) => v.forEach((x, w) => buf.writeFloatLE(x, o + q * 12 + w * 4))); });
  return buf;
}

function bumpySphereStl(n = 220) {
  // high-resolution bumpy ball, so loading keeps a reduced working mesh plus the full-resolution original
  const R = 120, V = [], tris = [];
  const P = (t, p) => { const r = R * (1 + 0.04 * Math.sin(7 * t) * Math.cos(9 * p) + 0.02 * Math.sin(23 * p + 3 * t)); return [r * Math.sin(t) * Math.cos(p), r * Math.sin(t) * Math.sin(p), R + r * Math.cos(t)]; };
  for (let i = 0; i < n; i++) for (let j = 0; j < 2 * n; j++) {
    const t0 = Math.PI * i / n, t1 = Math.PI * (i + 1) / n, p0 = Math.PI * j / n, p1 = Math.PI * (j + 1) / n;
    const a = P(t0, p0), b = P(t1, p0), c = P(t1, p1), d = P(t0, p1);
    if (i > 0) tris.push([a, b, d]); if (i < n - 1) tris.push([b, c, d]);
  }
  const buf = Buffer.alloc(84 + tris.length * 50); buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, k) => { const o = 84 + k * 50 + 12; t.forEach((v, q) => v.forEach((x, w) => buf.writeFloatLE(x, o + q * 12 + w * 4))); });
  return buf;
}

// The head of the example figure sits at about 85 % of its height, the neck at about 72 %
const HEAD = 0.86, NECK = 0.72;
// Triangles of the smaller part (the head after a head cut); the cut with a cut face along the line is the reference
// for the stub cut, whose prism must not add thousands of needle triangles
let lineHeadTri = 0;
const headTri = async () => { const p = await api(() => window.__schnittwerk.partInfo2); return p.reduce((a, b) => (b[1] < a[1] ? b : a))[2]; };

await step('Start ohne Modell', async () => {
  await page.goto(HTML);
  await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await page.waitForTimeout(800);
  expect((await nParts()) === 0, 'beim Start ist schon ein Modell geladen');
  expect(await page.isVisible('#emptyCard'), 'Startkarte fehlt');
  expect(!(await page.isVisible('#hintCard')), 'Werkzeughinweis ohne Modell sichtbar');
  expect((await status()).includes('Bereit'), 'Statuszeile zeigt nicht „Bereit“');
});
await step('Laden der Beispielfigur', async () => { await fresh(); expect((await nParts()) === 1, 'kein Teil geladen'); expect(!(await page.isVisible('#emptyCard')), 'Startkarte bleibt nach dem Laden sichtbar'); });

await step('Ganze Figur zeigen (Knopf)', async () => {
  await fresh();
  const box = await api(() => window.__schnittwerk.partBox());
  const c = [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2);
  await api(([c]) => window.__schnittwerk.view(c, [c[0] + 4, c[1] - 6, c[2] + 3]), [c]); await idle();
  const dirOf = (s) => { const d = s.pos.map((v, i) => v - s.target[i]), l = Math.hypot(...d); return { l, d: d.map((v) => v / l) }; };
  const a = dirOf(await api(() => window.__schnittwerk.camState()));
  const tool = await page.evaluate(() => document.body.className);
  await page.click('#zoomFit3d'); await idle();
  const b = dirOf(await api(() => window.__schnittwerk.camState()));
  expect(b.l > a.l * 5, 'Knopf zoomt nicht heraus: ' + a.l.toFixed(1) + ' -> ' + b.l.toFixed(1));
  expect(a.d.every((v, i) => Math.abs(v - b.d[i]) < 1e-3), 'Blickrichtung hat sich geändert');
  expect((await page.evaluate(() => document.body.className)) === tool, 'Werkzeug hat sich geändert');
  await api(([c]) => window.__schnittwerk.view(c, [c[0] + 4, c[1] - 6, c[2] + 3]), [c]); await idle();
  await page.keyboard.press('Home'); await page.waitForTimeout(300); await idle();
  const h = dirOf(await api(() => window.__schnittwerk.camState()));
  expect(Math.abs(h.l - b.l) < 1, 'Pos1 zeigt nicht die ganze Figur');
});
await step('Zauberstab: Kopf wählen und schneiden', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  const st = await api(() => window.__schnittwerk.selStats);
  expect(st && st.sel > 0, 'nichts ausgewählt');
  await page.click('#regionCut'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  lineHeadTri = await headTri();
  return `Auswahl ${st.sel} Dreiecke`;
});

await step('Zauberstab: ebene Schnittfläche mit Tiefe', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
  await page.click('[data-cutkind="plane"]');
  expect(!(await page.isVisible('#cutStubFine')), 'Feinheiten ohne Stummel sichtbar');
  await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
  await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
  expect(await page.isVisible('#cutDepth'), 'Feld Tiefe nicht sichtbar');
  expect(await page.isVisible('#cutStubFine'), 'Feinheiten mit Stummel nicht sichtbar');
  expect(!(await page.$('#cutSeeThrough')), 'Ausschnitt-Kästchen noch da');
  const desc = await page.$eval('#capList', (e) => e.textContent);
  expect(/Stummel 3(,0)? mm unter der Linie/.test(desc), 'Beschreibung ohne „eben“: ' + desc.slice(-120));
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  const st0 = await page.$eval('#status', (e) => e.textContent);
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2 (${st0.slice(0, 120)})`);
  const nt = await headTri();
  if (lineHeadTri) expect(nt < lineHeadTri * 1.25, `Stummel-Teil hat ${nt} Dreiecke, beim Schnitt entlang der Linie ${lineHeadTri}`);
  const st = await page.$eval('#status', (e) => e.textContent);
  await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  return st.includes('Stummel') ? 'Stummel + Aufnahme' : 'Hinweis fehlt: ' + st.slice(0, 60);
});

await step('Stummel: Rechteck, Griffe ziehen, nur der Stummel wird neu berechnet', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
  await page.click('[data-cutkind="plane"]');
  await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
  await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
  await page.$eval('#cutStubFine', (d) => { d.open = true; }); await page.waitForTimeout(300);
  await page.selectOption('#cutShape', 'rect');
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  expect(await page.isVisible('#cutRectRow'), 'Felder für das Rechteck nicht sichtbar');
  const hs = await api(() => window.__schnittwerk.stubHandles);
  expect(['move', 'w', 'h', 'rot'].every((k) => hs.some((h) => h.kind === k)), 'Griffe fehlen: ' + JSON.stringify(hs.map((h) => h.kind)));
  const w = hs.find((h) => h.kind === 'w');
  await page.mouse.move(w.x, w.y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(w.x + 4 * i, w.y);
  const mid = await page.$eval('#status', (e) => e.className + ' ' + e.textContent);
  expect(!/berechnet/.test(mid), 'beim Ziehen wird schon gerechnet: ' + mid.slice(0, 80));
  await page.mouse.up();
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const rw = Number(await page.$eval('#cutRectW', (e) => e.value));
  expect(rw > 0, 'Breite nicht übernommen');
  const desc = await page.$eval('#capList', (e) => e.textContent);
  expect(/Rechteck/.test(desc), 'Beschreibung ohne Rechteck: ' + desc.slice(-120));
  // moved too far: it stops, and the field shows where it really is (not the 100 mm asked for), so a drag back
  // starts from there and the stub follows at once
  await page.fill('#cutRectW', '6'); await page.press('#cutRectW', 'Tab'); await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  await page.fill('#cutRectH', '4'); await page.press('#cutRectH', 'Tab'); await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const mB = (await api(() => window.__schnittwerk.stubHandles)).find((h) => h.kind === 'move');
  await page.fill('#cutShiftV', '100'); await page.press('#cutShiftV', 'Tab');
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const sv = Number(await page.$eval('#cutShiftV', (e) => e.value));
  expect(sv < 100, 'Versatzfeld zeigt den gewünschten statt des wirklichen Werts: ' + sv + ' | ' + (await page.$eval('#capList', (e) => e.textContent)).slice(-160) + ' | ' + JSON.stringify(await api(() => window.__schnittwerk.stubHandles)));
  const m0 = (await api(() => window.__schnittwerk.stubHandles)).find((h) => h.kind === 'move');
  await page.mouse.move(m0.x, m0.y); await page.mouse.down();
  // back towards where it started, half the way
  for (let i = 1; i <= 8; i++) await page.mouse.move(m0.x + ((mB.x - m0.x) * i) / 16, m0.y + ((mB.y - m0.y) * i) / 16);
  await page.mouse.up();
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const m1 = (await api(() => window.__schnittwerk.stubHandles)).find((h) => h.kind === 'move');
  const dB = Math.hypot(mB.x - m0.x, mB.y - m0.y), d1 = Math.hypot(m1.x - m0.x, m1.y - m0.y);
  expect(dB > 20 && Math.abs(d1 - dB / 2) < 0.25 * dB, `nach dem Zurückziehen nicht gefolgt: ${d1.toFixed(0)} statt ${(dB / 2).toFixed(0)} px`);
  // too large for its place: stays a whole rectangle, made smaller, and says so
  await page.fill('#cutRectW', '150'); await page.press('#cutRectW', 'Tab');
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const big = await page.$eval('#capList', (e) => e.textContent);
  expect(/verkleinert/.test(big), 'zu großes Rechteck ohne „verkleinert“: ' + big.slice(-120));
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  // the cut makes the rectangle the preview showed: same size (and place, which the cut takes from the preview)
  const pv = (big.match(/Rechteck ([\d,]+) × ([\d,]+) mm/) || []).slice(1).join('×');
  const cutMsg = await page.$eval('#status', (e) => e.textContent), ct = (cutMsg.match(/verkleinert auf ([\d,]+) × ([\d,]+) mm/) || []).slice(1).join('×');
  expect(pv && pv === ct, `Rechteck Vorschau ${pv} mm, Schnitt ${ct || '?'} mm: ` + cutMsg.slice(0, 160));
  await page.$eval('#cutShape', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  await page.$eval('#cutStubFine', (d) => { d.open = false; }); await page.$eval('#cutRectW', (e) => { e.value = '0'; }); await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  return `Breite ${rw} mm per Griff`;
});

await step('Stummel: rund als Kreis oder Oval, Maße und Griffe wie beim Rechteck', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
  await page.click('[data-cutkind="plane"]');
  await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
  await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
  await page.$eval('#cutStubFine', (d) => { d.open = true; }); await page.waitForTimeout(300);
  await page.selectOption('#cutShape', 'round');
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  expect(await page.isVisible('#cutRectRow'), 'Felder Breite/Höhe beim runden Stummel nicht sichtbar');
  expect(!(await page.isVisible('#cutSize')), '„Größe (%)“ steht neben Breite/Höhe');
  const c0 = await page.$eval('#capList', (e) => e.textContent);
  expect(/Kreis Ø/.test(c0), 'automatisch kein Kreis: ' + c0.slice(-120));
  const hs = await api(() => window.__schnittwerk.stubHandles);
  expect(['move', 'w', 'h', 'rot'].every((k) => hs.some((h) => h.kind === k)), 'Griffe fehlen: ' + JSON.stringify(hs.map((h) => h.kind)));
  // a handle drag makes it an oval
  const w = hs.find((h) => h.kind === 'h');
  await page.mouse.move(w.x, w.y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(w.x + 2 * i, w.y - 2 * i);
  await page.mouse.up();
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const c1 = await page.$eval('#capList', (e) => e.textContent);
  expect(/Oval|Kreis Ø/.test(c1), 'nach Griff ohne Maß: ' + c1.slice(-120));
  // fields: an oval of 6 × 4 mm, cut as previewed
  await page.fill('#cutRectW', '6'); await page.press('#cutRectW', 'Tab'); await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  await page.fill('#cutRectH', '4'); await page.press('#cutRectH', 'Tab'); await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const c2 = await page.$eval('#capList', (e) => e.textContent);
  expect(/Oval 6,0 × 4,0 mm|Oval [\d,]+ × [\d,]+ mm, verkleinert/.test(c2), 'Oval 6 × 4 fehlt: ' + c2.slice(-120));
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  const msg = await page.$eval('#status', (e) => e.textContent);
  expect(/Geschnitten/.test(msg) && !/drehen/.test(msg), 'Schnitt-Meldung: ' + msg.slice(0, 160));
  await page.$eval('#cutShape', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  await page.$eval('#cutStubFine', (d) => { d.open = false; }); await page.$eval('#cutRectW', (e) => { e.value = '0'; }); await page.$eval('#cutRectH', (e) => { e.value = '0'; });
  await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  return c0.match(/Kreis Ø [\d,]+ mm/)[0] + ', dann Oval 6 × 4';
});

await step('Stummel folgt Feldern sofort, schnelle Änderungen werden zusammengefasst', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
  await page.click('[data-cutkind="plane"]');
  await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
  await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
  await page.$eval('#cutStubFine', (d) => { d.open = true; }); await page.waitForTimeout(300);
  await page.selectOption('#cutShape', 'rect');
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  // typed, not yet confirmed: the shown stub already has the new width, nothing is being worked out
  await page.fill('#cutRectW', '9'); await page.fill('#cutRectH', '7');
  const f0 = await api(() => window.__schnittwerk.stubFollow), s0 = await status();
  expect(f0 && f0.w === 9 && f0.h === 7 && f0.follows, 'Stummel folgt dem Feld nicht: ' + JSON.stringify(f0));
  expect(!/berechnet/.test(s0), 'beim Eintippen wird schon gerechnet: ' + s0);
  await page.press('#cutRectH', 'Tab'); await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const f1 = await api(() => window.__schnittwerk.stubFollow);
  expect(f1 && f1.baseW === 9 && f1.baseH === 7 && !f1.follows, 'genauer Stummel nicht übernommen: ' + JSON.stringify(f1));
  // a quick series of changes: the newest wins, and not every value is worked out one after the other
  const j0 = await api(() => window.__restubJobs || 0);
  // (in one go: on the small example figure a single stub is worked out faster than a person can type)
  await page.$eval('#cutRectW', (e) => { for (const w of ['6', '7', '8', '10', '11']) { e.value = w; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); } });
  await page.waitForTimeout(300); await waitStatus(/Stummel angepasst/); await idle();
  const f2 = await api(() => window.__schnittwerk.stubFollow), jobs = (await api(() => window.__restubJobs || 0)) - j0;
  expect(f2 && f2.baseW === 11 && !f2.follows, 'letzter Wert nicht übernommen: ' + JSON.stringify(f2));
  expect(jobs <= 2, `${jobs} Stummel-Berechnungen für 5 schnelle Änderungen`);
  await page.$eval('#cutShape', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  await page.$eval('#cutStubFine', (d) => { d.open = false; }); await page.$eval('#cutRectW', (e) => { e.value = '0'; }); await page.$eval('#cutRectH', (e) => { e.value = '0'; }); await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  return `${jobs} Berechnungen für 5 Änderungen`;
});

// The selection a cut was made from comes back with Ctrl+Z without being worked out again, and it must be the same
// as working it out anew: after several cuts, redo and a change of size
await step('Strg+Z nach Schnitt: Auswahl sofort zurück und gleich wie neu berechnet', async () => {
  const sig = () => api(() => window.__schnittwerk.regionSig());
  const same = async (what) => {
    const a = await sig(); await api(() => window.__schnittwerk.regionRecompute()); await page.waitForTimeout(300); await idle();
    const b = await sig();
    expect(a.n === b.n && a.caps === b.caps && a.loop === b.loop && a.part === b.part, `${what}: gezeigt ${JSON.stringify(a)}, neu ${JSON.stringify(b)}`);
    return a;
  };
  const undo = async () => { const p0 = (await sig()).plans; await press('Control+z'); return (await sig()).plans - p0; };
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
  const s1 = await sig();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === 2, `Teile nach Schnitt 1: ${await nParts()}`);
  // a second cut on the big rest
  await click(await onModel(0.35)); await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  const s2 = await sig();
  expect(s2.n > 0, 'zweite Auswahl leer');
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === 3, `Teile nach Schnitt 2: ${await nParts()}`);
  let n = await undo();
  expect(n === 0, `Schnitt 2 zurück: Auswahl ${n}-mal neu berechnet`);
  const u2 = await same('nach Strg+Z von Schnitt 2'); expect(u2.n === s2.n, `Auswahl 2: ${u2.n} statt ${s2.n}`);
  await press('Control+y'); expect((await nParts()) === 3, `Teile nach Strg+Y: ${await nParts()}`);
  n = await undo();
  expect(n === 0, `nach Strg+Y wieder zurück: Auswahl ${n}-mal neu berechnet`);
  await same('nach Strg+Y und Strg+Z');
  // further back: Schnitt 1 (its selection is worked out again, only the newest cut keeps one)
  for (let i = 0; i < 6 && (await nParts()) > 1; i++) await press('Control+z');
  expect((await nParts()) === 1, `Teile nach Zurück bis vor Schnitt 1: ${await nParts()}`);
  const u1 = await same('vor Schnitt 1'); expect(u1.n === s1.n || u1.n === 0, `Auswahl 1: ${u1.n} statt ${s1.n}`);
  // change of size with a selection shown (after a cut: a step of its own), then back
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await press('Control+y'); expect((await nParts()) === 2, `Teile nach Strg+Y von Schnitt 1: ${await nParts()}`);
  await click(await onModel(0.35)); await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  const s3 = await sig();
  const hOf = async () => { const b = await api(() => window.__schnittwerk.partBox()); return b.max[2] - b.min[2]; }, h0 = await hOf();
  await page.fill('#targetH', String(Math.round(Number(await page.$eval('#targetH', (e) => e.value)) * 1.5))); await page.click('#applyHeight'); await page.waitForTimeout(300); await idle();
  expect(Math.abs((await hOf()) - h0 * 1.5) < 2, 'Größe nicht geändert: ' + (await status()));
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  n = await undo();
  expect(Math.abs((await hOf()) - h0) < 0.5, `Größe nicht zurück: ${(await hOf()).toFixed(1)} statt ${h0.toFixed(1)}`);
  expect(n === 0, `Größe zurück: Auswahl ${n}-mal neu berechnet`);
  const u3 = await same('nach Größe ändern und Strg+Z'); expect(u3.n === s3.n, `Auswahl nach Größe zurück: ${u3.n} statt ${s3.n}`);
  return `Auswahl 2: ${s2.n} Dreiecke, ohne Neuberechnung zurück`;
});

await step('Glasige Ansicht endet nach dem Schnitt, Zauberstab greift sofort', async () => {
  // after a straight cut with the stub settings open, every way out of "Edit cut" restores the normal view
  const out = [];
  for (const way of ['done', 'escape', 'tool', 'undo']) {
    await fresh(); await press('w');
    await click(await onModel(HEAD));
    await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
    await page.click('[data-cutkind="plane"]');
    await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
    await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
    await page.$eval('#cutStubFine', (d) => { d.open = true; d.dispatchEvent(new Event('toggle')); }); await page.waitForTimeout(300);
    await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
    const g0 = await api(() => window.__schnittwerk.ghosted);
    expect(g0.some(Boolean), way + ': nach dem Schnitt keine glasige Ansicht unter „Schnitt bearbeiten“');
    if (way === 'done') await page.click('#recutDone');
    else if (way === 'escape') { await page.mouse.move(700, 450); await page.keyboard.press('Escape'); }
    else if (way === 'tool') await press('d');
    else { await page.keyboard.press('Control+z'); }
    await page.waitForTimeout(500); await idle();
    const g1 = await api(() => window.__schnittwerk.ghosted);
    // undo goes back to before the cut: selection and stub preview are back, and with them the glass view
    const back = way === 'undo' && !(await page.isHidden('#regionStep2')) && (await page.$eval('#cutStubFine', (d) => d.open));
    expect(back || !g1.some(Boolean), way + ': Figur bleibt glasig ' + JSON.stringify(g1));
    if (way === 'undo') {
      await page.$eval('#cutStubFine', (d) => { d.open = false; d.dispatchEvent(new Event('toggle')); }); await page.waitForTimeout(500);
      const g2 = await api(() => window.__schnittwerk.ghosted);
      expect(!g2.some(Boolean), 'undo: nach Zuklappen der Feinheiten noch glasig ' + JSON.stringify(g2));
    }
    if (way !== 'undo') {
      await press('w');
      const n0 = await nParts();
      await click(await onModel(HEAD));
      await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 30000 }).catch(() => {});
      expect(!(await page.isHidden('#regionStep2')), way + ': Zauberstab greift nicht');
      expect((await nParts()) === n0, way + ': Teile ' + n0 + ' -> ' + (await nParts()));
    }
    out.push(way);
  }
  return out.join(', ') + ': normal';
});

await step('Glasige Ansicht mit eingefärbten Teilen', async () => {
  // coloured faces are separate meshes above the part: they must turn glassy with it and come back unchanged
  for (const way of ['done', 'escape', 'tool']) {
    await fresh(); await press('f'); await page.click('[data-ptool=wand]'); await idle();
    await click(await onModel(HEAD));
    await page.click('#paintApply'); await page.waitForTimeout(800); await idle();
    expect((await api(() => window.__schnittwerk.paintedParts)) === 1, way + ': nichts eingefärbt');
    const c0 = await api(() => window.__schnittwerk.paintGlass);
    expect(c0.length === 1 && c0[0].n > 0 && c0[0].glassy === 0, way + ': Farbe vor dem Schnitt ' + JSON.stringify(c0));
    await press('w'); await click(await onModel(HEAD));
    await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
    await page.click('[data-cutkind="plane"]');
    await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
    await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
    await page.$eval('#cutStubFine', (d) => { d.open = true; d.dispatchEvent(new Event('toggle')); }); await page.waitForTimeout(500);
    const g1 = await api(() => window.__schnittwerk.paintGlass);
    expect(g1.length === 1 && g1[0].glassy === g1[0].n, way + ': Farbe nicht glasig beim Einstellen ' + JSON.stringify(g1));
    expect(JSON.stringify(g1[0].colors) === JSON.stringify(c0[0].colors), way + ': Farben verändert ' + JSON.stringify([g1[0].colors, c0[0].colors]));
    await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
    const g2 = await api(() => window.__schnittwerk.paintGlass);
    expect(g2.length > 0 && g2.some((x) => x.glassy > 0), way + ': Farbe nicht glasig unter „Schnitt bearbeiten“ ' + JSON.stringify(g2));
    if (way === 'done') await page.click('#recutDone');
    else if (way === 'escape') { await page.mouse.move(700, 450); await page.keyboard.press('Escape'); }
    else await press('d');
    await page.waitForTimeout(500); await idle();
    const g3 = await api(() => window.__schnittwerk.paintGlass);
    expect(g3.length > 0 && g3.every((x) => x.glassy === 0 && x.glassColors.length === 0), way + ': Farbe bleibt glasig ' + JSON.stringify(g3));
    expect(g3.some((x) => JSON.stringify(x.colors) === JSON.stringify(c0[0].colors)), way + ': Farben nach dem Zurückschalten verändert ' + JSON.stringify([g3, c0]));
  }
  return 'Farbe glasig und danach wieder farbig (Fertig, Esc, Werkzeugwechsel)';
});
await step('Schnitt nachträglich bearbeiten', async () => {
  // after a cut the cut kind and stub stay editable: a change re-cuts both parts in place, "Done" fixes the cut
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
  await page.click('[data-cutkind="plane"]');
  await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
  await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === 2, `Teile nach dem Schnitt: ${await nParts()}`);
  expect(await page.isVisible('#recutBar') && await page.isVisible('#recutDone'), 'Karte „Schnitt bearbeiten“ nicht sichtbar');
  expect(!(await page.isVisible('#regionCut')), '„Schnitt ausführen“ in der Bearbeiten-Karte sichtbar');
  const histLen = await api(() => document.getElementById('undo').title);
  const before = await api(() => window.__schnittwerk.partInfo2);
  const pullBefore = (await api(() => window.__schnittwerk.parts)).map((p) => [p.pull, p.shown]);
  // rotating the view must not fix the cut
  const c = await at(0.5, 0.5, 0.5); await page.mouse.move(c[0], c[1]); await page.mouse.down({ button: 'right' }); await page.mouse.move(c[0] + 80, c[1] + 20, { steps: 5 }); await page.mouse.up({ button: 'right' }); await idle();
  expect(await page.isVisible('#recutBar'), 'Drehen der Ansicht hat den Schnitt festgeschrieben');
  await page.fill('#cutDepth', '6'); await page.press('#cutDepth', 'Tab');
  await waitStatus(/Schnitt angepasst|Fehler|keine Trennlinie/); await idle();
  const after = await api(() => window.__schnittwerk.partInfo2);
  expect(after.length === 2, `Teile nach dem Ändern: ${after.length}`);
  // the re-cut pieces keep the exploded position of the old ones
  const pullAfter = (await api(() => window.__schnittwerk.parts)).map((p) => [p.pull, p.shown]);
  expect(JSON.stringify(pullAfter.map((x) => x[0])) === JSON.stringify(pullBefore.map((x) => x[0])) && pullBefore.some((x) => x[0] > 0), `Explosionsstellung nicht übernommen: ${JSON.stringify(pullBefore)} -> ${JSON.stringify(pullAfter)}`);
  expect(after.map((p) => p[0]).join() === before.map((p) => p[0]).join(), `Namen geändert: ${before.map((p) => p[0])} -> ${after.map((p) => p[0])}`);
  const vb = before.map((p) => p[1]).sort((a, b) => a - b), va = after.map((p) => p[1]).sort((a, b) => a - b);
  expect(va[0] > vb[0], `längerer Stummel macht das kleine Teil nicht größer: ${vb[0]} -> ${va[0]} mm³`);
  expect(Math.abs(va[0] + va[1] - vb[0] - vb[1]) < 0.02 * (vb[0] + vb[1]), `Gesamtvolumen weicht ab: ${vb} -> ${va}`);
  expect(await api(() => document.getElementById('undo').title) === histLen, 'Ändern hat einen eigenen Rückgängig-Schritt angelegt');
  // switch the kind to insert while still open
  await page.click('[data-cutkind="insert"]');
  await waitStatus(/Schnitt angepasst|Fehler|keine Trennlinie/); await idle();
  const ins = await api(() => window.__schnittwerk.partInfo2);
  expect(ins.length >= 2 && ins.map((p) => p[1]).join() !== after.map((p) => p[1]).join(), 'Wechsel auf Einsatz hat nicht neu geschnitten');
  await page.click('#recutDone'); await idle();
  expect(!(await page.isVisible('#recutBar')), 'Karte nach „Fertig“ noch sichtbar');
  // one undo step brings back the uncut figure
  await press('Control+z');
  expect((await nParts()) === 1, `Rückgängig nach dem Bearbeiten: ${await nParts()} Teile statt 1`);
  await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  return `Stummel 3 -> 6 mm: kleines Teil ${vb[0]} -> ${va[0]} mm³, Einsatz ok`;
});

await step('Stummel: Schnitt um ein schon geschnittenes Teil lässt dessen Aufnahme frei', async () => {
  // A small piece with a stub is cut first, then a larger piece around it: the pocket of the first stub must stay
  // open in both new parts, so no two parts overlap
  const pathCut = async (pts, depth, open = false) => {
    await press('d');
    for (const xy of [...pts, pts[0]]) await click(xy);
    await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
    await page.click('[data-cutkind="plane"]');
    await page.fill('#cutDepth', String(depth)); await page.press('#cutDepth', 'Tab'); await page.waitForTimeout(400); await idle();
    await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
    if (open) return;
    if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await idle(); }
    await api(() => { const e = document.getElementById('explode'); e.value = 0; e.dispatchEvent(new Event('input')); window.__schnittwerk.pulls.forEach((v, i) => window.__schnittwerk.setPull(i, 0)); }); await page.waitForTimeout(400);
  };
  const ring = async (fz0, fz1, fx0, fx1) => [await onModel(fz0, fx0), await onModel(fz0, fx1), await onModel(fz1, fx1), await onModel(fz1, fx0)];
  await fresh();
  await pathCut(await ring(0.42, 0.5, 0.44, 0.56), 2);
  expect((await nParts()) === 2, `erster Schnitt: ${await nParts()} Teile (${(await status()).slice(0, 100)})`);
  const o1 = await api(() => window.__schnittwerk.overlapMax());
  await page.click('#parts li.part:nth-child(1)'); await idle();
  await pathCut(await ring(0.36, 0.56, 0.34, 0.66), 3, true);
  expect((await nParts()) === 3, `zweiter Schnitt: ${await nParts()} Teile (${(await status()).slice(0, 100)})`);
  const o2 = await api(() => window.__schnittwerk.overlapMax());
  expect(o2.v < 0.05, `Teile ${o2.i + 1} und ${o2.j + 1} überschneiden sich um ${o2.v} mm³ an einem Stück (die Aufnahme des ersten Stummels ist zugefüllt)`);
  // no paper-thin fins of the old pocket wall on any part (left over they cover hundreds of mm²; where a cut face meets
  // the surface at a flat angle a few mm² count as thin anyway), and the new part slides out along its handle direction
  const thin2 = []; for (let i = 0; i < 3; i++) thin2.push(+(await api((i) => window.__schnittwerk.thinArea(i), i)).toFixed(3));
  expect(thin2.every((a) => a < 25), `hauchdünne Reste an den Teilen (mm²): ${thin2.join(', ')}`);
  await page.waitForFunction(() => window.__schnittwerk.pullDirs.some((d) => d), null, { timeout: 30000, polling: 100 }).catch(() => {});
  // the rest is the largest part, the new outer piece the second largest
  const vols2 = (await api(() => window.__schnittwerk.partInfo2)).map((p) => p[1]), order2 = vols2.map((v, i) => i).sort((a, b) => vols2[b] - vols2[a]);
  const rest2 = order2[0], sel2 = order2[1], dir2 = (await api(() => window.__schnittwerk.pullDirs))[sel2];
  expect(dir2, 'keine Griffrichtung für das neue Teil');
  expect(await api(([i, j, d]) => window.__schnittwerk.slideFree(i, j, d), [sel2, rest2, dir2]), `das neue Teil läuft entlang seiner Griffrichtung ${dir2} in den Rest`);
  // the first piece comes out through the hole of the new one: nothing of the new piece or the rest stands in the hole
  const small2 = order2[2], dirS = (await api(() => window.__schnittwerk.pullDirs))[small2];
  expect(dirS, 'keine Griffrichtung für das erste Teil');
  for (const j of [sel2, rest2]) expect(await api(([i, j, d]) => window.__schnittwerk.slideFree(i, j, d), [small2, j, dirS]), `das erste Teil stößt beim Herausziehen entlang ${dirS} an Teil ${j + 1} (Rest im Loch)`);
  // the same under "Edit cut": a longer stub cuts both pieces again
  expect(await page.isVisible('#recutDone'), 'Karte „Schnitt bearbeiten“ nicht offen');
  await page.fill('#cutDepth', '4'); await page.press('#cutDepth', 'Tab');
  await waitStatus(/Schnitt angepasst|Fehler|keine Trennlinie/); await idle();
  expect((await nParts()) === 3, `nach „Schnitt bearbeiten“: ${await nParts()} Teile (${(await status()).slice(0, 100)})`);
  const o3 = await api(() => window.__schnittwerk.overlapMax());
  expect(o3.v < 0.1, `nach „Schnitt bearbeiten“: Teile ${o3.i + 1} und ${o3.j + 1} überschneiden sich um ${o3.v} mm³ an einem Stück`);
  await page.click('#recutDone'); await idle();
  // the small piece deleted before the second cut: its pocket in the rest stays a pocket
  await fresh();
  await pathCut(await ring(0.42, 0.5, 0.44, 0.56), 2);
  const v5 = (await api(() => window.__schnittwerk.partInfo2)).map((p) => p[1]), small5 = v5.indexOf(Math.min(...v5));
  await page.click(`#parts li.part:nth-child(${small5 + 1}) button.delpart`); await page.waitForTimeout(600); await idle();
  expect((await nParts()) === 1, `nach dem Löschen: ${await nParts()} Teile`);
  await page.click('#parts li.part:nth-child(1)'); await idle();
  const before5 = (await api(() => window.__schnittwerk.partInfo2))[0][1];
  await pathCut(await ring(0.36, 0.56, 0.34, 0.66), 3);
  expect((await nParts()) === 2, `nach dem Löschen geschnitten: ${await nParts()} Teile`);
  const o5 = await api(() => window.__schnittwerk.overlapMax());
  expect(o5.v < 0.05, `kleines Teil gelöscht: Teile ${o5.i + 1} und ${o5.j + 1} überschneiden sich um ${o5.v} mm³ an einem Stück`);
  // with the pocket filled the two pieces would hold more material than the part they were cut from
  const after5 = (await api(() => window.__schnittwerk.partInfo2)).reduce((s, p) => s + p[1], 0);
  expect(after5 <= before5 + 1, `kleines Teil gelöscht: die Aufnahme ist zugefüllt (${before5} mm³ vor dem Schnitt, ${after5} mm³ danach)`);
  // the other order: the larger piece first, then a small one out of it (a click on another part only picks that part)
  await fresh();
  await pathCut(await ring(0.36, 0.56, 0.34, 0.66), 3);
  await page.keyboard.press('Escape'); await idle();
  await pathCut(await ring(0.44, 0.48, 0.47, 0.53), 1.5);
  expect((await nParts()) === 3, `andere Reihenfolge: ${await nParts()} Teile (${(await status()).slice(0, 100)})`);
  const o4 = await api(() => window.__schnittwerk.overlapMax());
  expect(o4.v < 0.05, `andere Reihenfolge: Teile ${o4.i + 1} und ${o4.j + 1} überschneiden sich um ${o4.v} mm³ an einem Stück`);
  return `dünne Reste ${thin2.join('/')} mm²; größte Überschneidung an einem Stück: nach Schnitt 1 ${o1.v} mm³, nach Schnitt 2 ${o2.v} mm³, nach „Schnitt bearbeiten“ ${o3.v} mm³, andere Reihenfolge ${o4.v} mm³, kleines Teil gelöscht ${o5.v} mm³ (Volumen ${before5} -> ${after5} mm³)`;
});

await step('Zauberstab: nur Schnittart, Einsatz schneiden', async () => {
  // the cut menu offers only the cut kind; connectors live in the connector tool
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  expect(await api(() => document.getElementById('connBox').hidden), 'Verbinder-Kasten im Schnittmenü sichtbar');
  expect((await page.$$('[data-cutkind]')).length === 3, 'nicht genau drei Schnittarten');
  expect(!(await page.$('#capList select')), 'Auswahl je Trennlinie bei nur einer Linie');
  await page.click('[data-cutkind="insert"]'); await page.waitForTimeout(300); await idle();
  expect(await page.isVisible('#insDepth') && !(await page.isVisible('#cutDepth')), 'Einsatz-Felder nicht sichtbar');
  const desc = await page.$eval('#capList', (e) => e.textContent);
  expect(/Einsatz 2(,0)? mm tief/.test(desc), 'Beschreibung ohne Einsatz: ' + desc.slice(-120));
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  const st = await page.$eval('#status', (e) => e.textContent);
  expect((await nParts()) >= 2, `Teile: ${await nParts()} (${st.slice(0, 120)})`);
  expect(await api(() => document.querySelector('[data-tool="wand"]').getAttribute('aria-pressed') === 'true'), 'Werkzeug hat nach dem Schnitt gewechselt');
  expect(/Taste V/.test(st), 'Hinweis auf Verbinder fehlt: ' + st.slice(0, 120));
  await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  return st.slice(0, 80);
});

await step('Verbinder: Schnittfläche zum Einsatz trotz Spiel', async () => {
  // an insert sits in its pocket with clearance; the connector tool must still find the face between them
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('[data-cutkind="insert"]'); await page.waitForTimeout(300); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  await api(() => { const v = window.__schnittwerk.partVols; document.querySelectorAll('#parts li.part .pname')[v.indexOf(Math.min(...v))].click(); });
  await idle(); await press('v'); await page.waitForTimeout(1000); await idle();
  const j = await api(() => window.__schnittwerk.joint);
  await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  expect(j.b >= 0 && j.area > 100, `Schnittfläche ${j.area} mm²: ${j.info.slice(0, 80)}`);
  return `Fläche ${j.area} mm²`;
});

// Block with a recessed round dish (crease at the rim) and a small raised crescent in it, as binary STL
function dishStl(n = 120) {
  const L = 40, h = (x, y) => { const r = Math.hypot(x, y); let z = 20; if (r < 10) z -= 1.5 + 0.6 * (1 - (r / 10) ** 2); if (r < 10 && Math.hypot(x - 3, y) < 5 && Math.hypot(x - 1, y) > 4.2) z += 0.8; return z; };
  const P = (i, j, top) => { const x = -L / 2 + (L * i) / n, y = -L / 2 + (L * j) / n; return [x, y, top ? h(x, y) : 0]; };
  const tris = [], quad = (a, b, c, d) => { tris.push([a, b, c], [a, c, d]); };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { quad(P(i, j, 1), P(i + 1, j, 1), P(i + 1, j + 1, 1), P(i, j + 1, 1)); quad(P(i, j, 0), P(i, j + 1, 0), P(i + 1, j + 1, 0), P(i + 1, j, 0)); }
  for (let k = 0; k < n; k++) for (const [a, b] of [[[k, 0], [k + 1, 0]], [[n, k], [n, k + 1]], [[k + 1, n], [k, n]], [[0, k + 1], [0, k]]]) quad(P(...a, 0), P(...b, 0), P(...b, 1), P(...a, 1));
  const buf = Buffer.alloc(84 + tris.length * 50); buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => { let o = 84 + i * 50 + 12; for (const v of t) for (const c of v) { buf.writeFloatLE(c, o); o += 4; } });
  return buf;
}

for (const kind of ['line', 'insert']) await step(`Vertiefte Auswahl (${kind === 'line' ? 'Folgt der Linie' : 'Einsatz'}): kein Deckel, Teil nicht umgestülpt`, async () => {
  // a selection below its separation line (a recessed eye) used to give an inside-out part and a lid on the rest
  await fresh();
  await page.setInputFiles('#file', { name: 'mulde.stl', mimeType: 'model/stl', buffer: dishStl() });
  await waitStatus(/mulde\.stl geladen/); await idle();
  const v0 = (await api(() => window.__schnittwerk.partInfo2))[0][1];
  await api(() => window.__schnittwerk.view([0, 0, 18], [0, -45, 65])); await page.waitForTimeout(300);
  await press('w');
  await click(await api((q) => window.__schnittwerk.toScreen(q), [-6, 0, 18.2]));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  if (kind === 'insert') { await page.click('[data-cutkind="insert"]'); await page.waitForTimeout(300); await idle(); }
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  const st = await status(), vols = (await api(() => window.__schnittwerk.partInfo2)).map((p) => p[1]);
  if (kind === 'insert') await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  expect(vols.length === 2, `Teile: ${vols.length} (${st.slice(0, 100)})`);
  expect(Math.min(...vols) > 50, `Teil umgestülpt oder leer: ${vols.join(' / ')} mm³`);
  expect(vols[0] + vols[1] <= v0 + 2, `Rest hat einen Deckel: ${vols.join(' + ')} > ${v0} mm³`);
  if (kind === 'line') expect(/vertieft/.test(st), 'Hinweis auf vertiefte Auswahl fehlt: ' + st.slice(0, 120));
  return vols.join(' + ') + ` von ${v0} mm³`;
});

await step('Schnittart: Reiter vollständig sichtbar, alte Werte fallen auf „Folgt der Linie“ zurück', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  const kinds = await page.$$eval('[data-cutkind]', (bs) => bs.map((b) => b.dataset.cutkind));
  expect(JSON.stringify(kinds) === '["line","plane","insert"]', 'Schnittarten: ' + kinds.join(', '));
  const clipped = await page.$$eval('[data-cutkind]', (bs) => bs.filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > b.parentElement.getBoundingClientRect().right + 1).map((b) => b.textContent));
  expect(!clipped.length, 'abgeschnitten: ' + clipped.join(', '));
  await page.$eval('#cutFace', (e) => { e.value = 'shell'; e.dispatchEvent(new Event('change')); });
  const v = await page.$eval('#cutFace', (e) => e.value);
  expect(v === 'line', 'unbekannte Schnittart blieb stehen: ' + v);
  return kinds.join(', ');
});

await step('Pinsel: über den Kopf malen', async () => {
  await fresh(); await press('b');
  const a = await onModel(HEAD, 0.25), b = await onModel(HEAD, 0.75);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(b[0], b[1], { steps: 12 }); await page.mouse.up();
  await page.waitForTimeout(500); await idle();
  const st = await api(() => window.__schnittwerk.selStats);
  expect(st && st.sel > 0, 'nichts gemalt');
  return `Auswahl ${st.sel} Dreiecke`;
});

// a cut with a stub leaves a piece of the selection that no stub holds on the rest: separately selected areas each
// get their own stub and must all come out, with the brush and with the magic wand
await step('Stummel: getrennt ausgewählte Bereiche kommen alle heraus (Pinsel, Zauberstab)', async () => {
  const out = [];
  const cutAll = async (label, select, stub) => {
    await fresh(); await select();
    await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
    await page.click('[data-cutkind="plane"]'); await page.waitForTimeout(300);
    await page.fill('#cutDepth', '2'); await page.press('#cutDepth', 'Tab');
    await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
    if (!stub) { await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); }); await page.waitForTimeout(400); await idle(); }
    const lines = await page.$$eval('#capList li', (l) => l.length);
    await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
    const n = await nParts(), info = await api(() => window.__schnittwerk.partInfo2);
    const rest = info.reduce((m, p, i) => (p[1] > info[m][1] ? i : m), 0);
    let bodies = 0;
    for (let i = 0; i < n; i++) if (i !== rest) bodies += (await api((i) => window.__schnittwerk.compVols(i), i)).filter((c) => c.v > 0.5).length;
    if (stub) await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
    out.push(`${label} ${stub ? 'mit' : 'ohne'} Stummel: ${lines} Linien, ${bodies} Stücke`);
    return { lines, bodies };
  };
  const brush = async () => {
    await press('b');
    for (const [fz, f0, f1] of [[HEAD, 0.15, 0.3], [HEAD, 0.7, 0.85]]) {
      const a = await onModel(fz, f0), b = await onModel(fz, f1);
      await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(b[0], b[1], { steps: 6 }); await page.mouse.up();
      await page.waitForTimeout(500); await idle();
    }
  };
  const wand = async () => {
    await press('w');
    await click(await onModel(HEAD)); await page.waitForTimeout(500); await idle();
    const f = await onModel(0.05); await page.keyboard.down('Shift'); await click(f); await page.keyboard.up('Shift'); await page.waitForTimeout(500); await idle();
  };
  for (const [label, sel] of [['Pinsel', brush], ['Zauberstab', wand]]) {
    const w = await cutAll(label, sel, true), wo = await cutAll(label, sel, false);
    // one area can be bounded by more than one line, so the pieces are compared with the same cut without stub
    expect(wo.bodies >= 2, `${label}: ohne Stummel nur ${wo.bodies} Stück, die Auswahl hat keine getrennten Bereiche`);
    expect(w.bodies >= wo.bodies, `${label}: mit Stummel ${w.bodies} Stücke ausgeschnitten, ohne Stummel ${wo.bodies}`);
  }
  return out.join('; ');
});

// The stub must be seen, not only reported in the card: with every kind of selection (brush edge, wand) the straight
// cut with a stub shows the stub body solid in the glass view while the stub settings are open, and a rectangle
// stub its handles
await step('Stummel: Vorschau zeigt den Stummel und die Glasansicht (Pinsel und Zauberstab), Griffe, Schnitt mit Stummel', async () => {
  const out = [];
  for (const [label, key, sel] of [['Pinsel', 'b', async () => { const a = await onModel(HEAD, 0.15), b = await onModel(HEAD, 0.3); await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(b[0], b[1], { steps: 6 }); await page.mouse.up(); }], ['Zauberstab', 'w', async () => { await click(await onModel(HEAD)); }]]) {
    await fresh(); await press(key); await sel(); await page.waitForTimeout(500); await idle();
    await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
    await page.click('[data-cutkind="plane"]'); await page.waitForTimeout(300);
    await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab'); await page.waitForTimeout(600); await idle();
    await page.evaluate(() => { const d = document.getElementById('cutStubFine'); if (d && !d.open) { d.open = true; d.dispatchEvent(new Event('toggle')); } }); await page.waitForTimeout(1200); await idle();
    const card = (await page.textContent('#capList')).trim();
    expect(/Stummel .* unter der Linie/.test(card) && !/zu klein/.test(card), `${label}: Karte meldet keinen Stummel: ${card.slice(0, 120)}`);
    const sp = await api(() => window.__schnittwerk.stubPreview);
    expect(sp.bodies >= 1 && sp.tris > 0, `${label}: Karte meldet den Stummel, in der Ansicht ist keiner gezeichnet (${JSON.stringify(sp)})`);
    expect(sp.solid >= 1, `${label}: Stummel nicht als fester Körper gezeichnet (Glasansicht aus) ${JSON.stringify(sp)}`);
    expect((await api(() => window.__schnittwerk.ghosted)).some(Boolean), `${label}: Modell nicht glasig bei offenen Stummel-Feinheiten`);
    await page.$eval('#cutShape', (e) => { e.value = 'rect'; e.dispatchEvent(new Event('change', { bubbles: true })); }); await page.waitForTimeout(1200); await idle();
    await page.waitForFunction(() => window.__schnittwerk.stubHandles.length > 0, null, { timeout: 20000 }).catch(() => {});
    const hs = await api(() => window.__schnittwerk.stubHandles);
    expect(hs.length > 0, `${label}: Rechteck-Stummel ohne Griffe`);
    await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
    const info = await api(() => window.__schnittwerk.partInfo2);
    expect(info.length >= 2, `${label}: Schnitt ergab ${info.length} Teile`);
    const st = (await page.textContent('#status')).trim();
    expect(!/Stummel .*(zu klein|nicht)/i.test(st), `${label}: Schnitt ohne Stummel: ${st.slice(0, 120)}`);
    out.push(`${label}: Körper ${sp.bodies}, Griffe ${hs.length}`);
  }
  return out.join('; ');
});

await step('Lasso: Punkte um den Kopf, schließen', async () => {
  await fresh(); await press('l');
  for (const [fz, fx] of [[0.8, 0.1], [0.8, 0.9], [0.94, 0.9], [0.94, 0.1]]) await click(await onModel(fz, fx));
  await page.keyboard.press('Enter'); await page.waitForTimeout(800); await idle();
  const st = await api(() => window.__schnittwerk.selStats);
  expect(st && st.sel > 0, 'Lasso ergibt keine Auswahl');
  return `Auswahl ${st.sel} Dreiecke`;
});

await step('Pfad: gerade Linien, Punkt zwischen zwei Punkten einfügen, schneiden', async () => {
  await fresh(); await press('d');
  const a = await onModel(0.9, 0.15), b = await onModel(0.9, 0.85), c = await onModel(0.8, 0.5);
  for (const xy of [a, b, c]) await click(xy);
  expect((await api(() => window.__schnittwerk.lassoPts)).length === 3, 'drei Punkte erwartet');
  // a click on the line between the first two points inserts the new point there, not at the end
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const hitMid = await api(([x, y]) => window.__schnittwerk.hitAny(x, y), mid);
  if (hitMid) {
    await click(mid);
    const pts = await api(() => window.__schnittwerk.lassoPts);
    expect(pts.length === 4, `Punkte nach Einfügen: ${pts.length}`);
    const scr = await Promise.all(pts.map((q) => api((q) => window.__schnittwerk.toScreen(q), q)));
    expect(Math.hypot(scr[1][0] - mid[0], scr[1][1] - mid[1]) < 20, 'eingefügter Punkt steht nicht an zweiter Stelle');
  }
  await click(a); // close on the first point
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  // the separation line lies on the straight strokes between the points, not on a zigzag along triangle edges
  const dev = await api(() => window.__schnittwerk.pathDev);
  expect(dev && dev.n > 10, 'keine Linie am Pfad gefunden');
  expect(dev.max < 0.1 * dev.refLen, `Linie weicht vom Pfad ab: max ${dev.max.toFixed(3)} mm, Median ${dev.med.toFixed(4)} mm (Kantenlänge ${dev.refLen.toFixed(2)} mm)`);
  const n0 = await nParts();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === n0 + 1, 'Schnitt entlang des Pfads hat kein Teil abgetrennt: ' + (await status()).slice(0, 120));
  return (hitMid ? 'eingefügt an Stelle 2, geschnitten' : 'geschnitten (Mitte nicht auf dem Modell)') + `, Abweichung max ${dev.max.toFixed(4)} / Median ${dev.med.toFixed(4)} mm (${dev.n} Punkte)`;
});

await step('Pfad: Durchblick, verdeckten Punkt durch das Glas greifen und verschieben', async () => {
  // A bracket whose upper flange hides the part of the lower flange where the third point lies
  await page.goto(HTML);
  await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await page.setInputFiles('#file', { name: 'bracket.stl', mimeType: 'model/stl', buffer: bracketStl() });
  await waitStatus(/bracket\.stl geladen/, 60000); await idle();
  await press('d');
  const look = (eye) => api(([eye]) => window.__schnittwerk.view([0, 0, 4], eye), [eye]);
  const scr = (q) => api((q) => window.__schnittwerk.toScreen(q), q);
  const pts = () => api(() => window.__schnittwerk.lassoPts);
  const P1 = [14, -20, 4], P2 = [14, 20, 4], P3 = [-4, 0, 4];
  await look([2, -4, 150]);
  expect(!(await page.isVisible('#pathGlass')) === false, 'Schalter „Durchblick“ fehlt im Pfad-Werkzeug');
  await click(await scr(P1)); await click(await scr(P2));
  // without the see-through view the click lands on the upper flange (z = 40), the lower layer is out of reach
  await click(await scr(P3));
  const z0 = (await pts())[2][2];
  expect(z0 > 30, `ohne Durchblick sollte der Punkt auf dem oberen Flansch landen, z = ${z0.toFixed(1)}`);
  await page.click('#lassoUndo'); await idle();
  expect((await pts()).length === 2, 'Letzter Punkt nimmt den Punkt nicht zurück');
  // switch on with the key X: all parts glassy, the box ticked
  await press('x');
  expect(await api(() => window.__schnittwerk.pathGlass), 'Durchblick nicht an nach Taste X');
  expect(await page.isChecked('#pathGlass'), 'Schalter nicht angehakt');
  expect((await api(() => window.__schnittwerk.ghosted)).every(Boolean), 'Teil nicht glasig');
  await click(await scr(P3));
  let p = await pts();
  expect(p.length === 3 && Math.abs(p[2][2] - 4) < 0.05 && Math.hypot(p[2][0] - P3[0], p[2][1] - P3[1]) < 0.6, `Punkt durch das Glas nicht auf der unteren Fläche: ${JSON.stringify(p[2])}`);
  // dragging the hidden point moves it along the lower surface, not onto the flange in front of it
  const from = await scr(P3), to = await scr([-9, 12, 4]);
  await page.mouse.move(from[0], from[1]); await page.mouse.down();
  for (let k = 1; k <= 8; k++) { await page.mouse.move(from[0] + (to[0] - from[0]) * k / 8, from[1] + (to[1] - from[1]) * k / 8); await page.waitForTimeout(60); }
  await page.mouse.up(); await page.waitForTimeout(500); await idle();
  p = await pts();
  expect(p.length === 3 && Math.abs(p[2][2] - 4) < 0.05, `Ziehen: Punkt sprang auf eine andere Fläche: ${JSON.stringify(p[2])}`);
  expect(Math.hypot(p[2][0] + 9, p[2][1] - 12) < 0.8, `Ziehen: Punkt folgt der Maus nicht: ${JSON.stringify(p[2])}`);
  // from below the points face away: they cannot be grabbed (a drag turns the view instead)
  await look([2, -4, -150]); await page.waitForTimeout(300);
  const before = JSON.stringify(await pts()), a = await scr(P1);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(a[0] + 40, a[1] + 10, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(400); await idle();
  expect(JSON.stringify(await pts()) === before, 'abgewandter Punkt wurde gegriffen und verschoben');
  // switching off (key) and leaving the tool both bring the solid model back
  await look([2, -4, 150]);
  await press('x');
  expect(!(await api(() => window.__schnittwerk.pathGlass)) && (await api(() => window.__schnittwerk.ghosted)).every((g) => !g), 'Durchblick geht nicht aus');
  await press('x'); await press('w');
  expect((await api(() => window.__schnittwerk.ghosted)).every((g) => !g), 'Glas bleibt nach Werkzeugwechsel');
  await press('d');
  expect((await api(() => window.__schnittwerk.ghosted)).every(Boolean), 'Durchblick kommt im Pfad-Werkzeug nicht zurück');
  return `Punkt unter dem Flansch bei z = 4 (ohne Durchblick z = ${z0.toFixed(0)}), Ziehen bleibt auf der Fläche`;
});

await step('Kamera: Nah- und Fernebene folgen dem Zoom, kleines und großes Modell', async () => {
  const out = [];
  for (const [scale, label] of [[0.5, '20 mm'], [25, '1000 mm']]) {
    await page.goto(HTML);
    await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
    await page.setInputFiles('#file', { name: 'bracket.stl', mimeType: 'model/stl', buffer: bracketStl(scale) });
    await waitStatus(/bracket\.stl geladen/, 60000); await idle();
    const h = 40 * scale;
    // close to the top face of the upper flange (z = h), then far away
    for (const [name, dist] of [['nah', h * 0.01], ['mittel', h * 0.2], ['fern', h * 8]]) {
      await api(([h, d]) => window.__schnittwerk.view([0, 0, h], [0, -d * 0.2, h + d]), [h, dist]);
      await page.waitForTimeout(500);
      const c = await api(() => window.__schnittwerk.clipping), a = await api(() => window.__schnittwerk.centerAlpha);
      expect(c.near < dist * 0.5, `${label} ${name}: near ${c.near.toFixed(3)} zu groß für Abstand ${dist.toFixed(2)}`);
      expect(c.far > dist + h * 2, `${label} ${name}: far ${c.far.toFixed(0)} zu klein`);
      expect(c.far / c.near < 3e5, `${label} ${name}: Tiefenbereich ${(c.far / c.near).toExponential(1)} zu groß, Flimmern`);
      expect(a > 200, `${label} ${name}: Modell in der Bildmitte abgeschnitten (alpha ${a})`);
      out.push(`${label} ${name}: near ${c.near.toFixed(3)}`);
    }
  }
  return out.join(', ');
});

await step('Zauberstab: In Pfad umwandeln, Punkt ziehen, zurück, schneiden', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  expect(!(await page.isDisabled('#wpConvert')), 'Knopf „In Pfad umwandeln“ bleibt aus');
  const sel0 = (await api(() => window.__schnittwerk.wandPathActive)).sel;
  await page.click('#wpConvert'); await waitStatus(/umgewandelt|nicht/); await idle();
  expect(/Vorlage: Prüfe die Linie/.test(await status()), 'kein Hinweis, dass die Umwandlung eine Vorlage ist: ' + (await status()).slice(0, 160));
  const paths = await api(() => window.__schnittwerk.wandPaths);
  expect(paths.length >= 1, 'kein Pfad: ' + (await status()).slice(0, 120));
  expect(await page.isVisible('#wpPathBox'), 'Glättungsregler fehlt');
  let a = await api(() => window.__schnittwerk.wandPathActive);
  expect(a.tool === 'path' && a.anchors.length >= 3 && a.anchors.length <= 240 && a.pts.every((q) => q.a), `Werkzeug ${a.tool}, ${a.anchors.length} Punkte, ${a.pts.length - a.anchors.length} versteckt`);
  expect((await api(() => window.__schnittwerk.pathPreview)).exact, 'blaue Fläche folgt nicht genau dem Pfad');
  // drag one anchor a little: it becomes a point set by hand
  const p0 = await api((q) => window.__schnittwerk.toScreen(q), a.anchors[0]);
  await page.mouse.move(p0[0], p0[1]); await page.mouse.down(); await page.mouse.move(p0[0] + 6, p0[1] + 4, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(400); await idle();
  const hand = (await api(() => window.__schnittwerk.wandPaths)).reduce((n, o) => n + o.hand, 0);
  expect((await api(() => window.__schnittwerk.pathPreview)).exact, 'nach dem Ziehen folgt die blaue Fläche nicht mehr genau dem Pfad');
  expect(hand >= 1, 'gezogener Punkt nicht als von Hand gesetzt markiert');
  // back to the selection asks first, a second click goes back
  await page.click('#wpBack'); await page.waitForTimeout(300);
  expect((await page.textContent('#wpBack')).includes('Wirklich'), 'keine Rückfrage vor „Zurück zur Auswahl“');
  await page.click('#wpBack'); await page.waitForTimeout(400); await idle();
  a = await api(() => window.__schnittwerk.wandPathActive);
  expect(a.tool === 'wand' && !a.wandPath && a.sel === sel0, `zurück: Werkzeug ${a.tool}, Auswahl ${a.sel} statt ${sel0}`);
  await press('Control+z');
  expect((await api(() => window.__schnittwerk.wandPaths)).length === paths.length, 'Strg+Z holt die Pfade nicht zurück');
  const n0 = await nParts();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === n0 + 1, 'Schnitt am umgewandelten Pfad hat kein Teil abgetrennt: ' + (await status()).slice(0, 120));
  return `${paths.length} Pfad(e), ${paths.reduce((n, o) => n + o.anchors, 0)} Punkte, Auswahl ${sel0} Dreiecke, geschnitten`;
});

// A path made from a magic wand selection is a path like any other: the same points set by hand give the same line
// and the same cut
await step('Pfad: nach kurzer Pause liegen blaue Fläche und Linie auf dem Original', async () => {
  // a ball with a reduced working mesh and the full-resolution original: the quick preview sits on the working mesh and
  // misses the original by the bumps; once the edits pause, the worker lays area and line onto the original
  await page.goto(HTML); await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await api(() => { const f = document.getElementById('maxTri'); f.value = '40000'; f.dispatchEvent(new Event('change')); });
  await page.setInputFiles('#file', { name: 'ball.stl', mimeType: 'model/stl', buffer: bumpySphereStl() }); await waitStatus(/ball\.stl geladen/, 240000); await idle();
  await press('d');
  const a = await onModel(0.8, 0.2), b = await onModel(0.8, 0.8), c = await onModel(0.55, 0.5);
  for (const xy of [a, b, c]) await click(xy);
  await click(a);
  await page.waitForFunction(() => window.__schnittwerk.pathPreview.exact, null, { timeout: 120000, polling: 30 });
  // measured at once, before the exact result is there (the pause is 0.6 s)
  const quick = await api(() => (window.__schnittwerk.pathPreview.hi ? null : window.__schnittwerk.pathOff));
  await page.waitForFunction(() => window.__schnittwerk.pathPreview.hi, null, { timeout: 120000, polling: 100 }); await idle();
  const exact = await api(() => window.__schnittwerk.pathOff);
  await api(() => { const f = document.getElementById('maxTri'); f.value = '400000'; f.dispatchEvent(new Event('change')); });
  expect(quick && Math.max(quick.lineMax, quick.blueMax) > 0.02, 'Messung nicht empfindlich: die schnelle Vorschau liegt schon auf dem Original ' + JSON.stringify(quick));
  expect(exact && exact.hi && exact.lineMax < 0.01 && exact.blueMax < 0.01, 'nach dem Austausch liegen Fläche und Linie nicht auf dem Original: ' + JSON.stringify(exact));
  return `Linie ${quick.lineMax.toFixed(3)} → ${exact.lineMax.toFixed(5)} mm, Fläche ${quick.blueMax.toFixed(3)} → ${exact.blueMax.toFixed(5)} mm vom Original`;
});

await step('Pfad aus Umwandlung = Pfad von Hand: gleiche Punkte, gleiche Linie, gleicher Schnitt', async () => {
  const run = async (convert, pts) => {
    await fresh();
    if (convert) { await press('w'); await click(await onModel(HEAD)); await page.click('#wpConvert'); await waitStatus(/umgewandelt|nicht/); await idle(); }
    else { await press('d'); for (const p of pts) await api((p) => window.__schnittwerk.lassoAdd(p), p); await api(() => window.__schnittwerk.lassoClose()); await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle(); }
    const a = await api(() => window.__schnittwerk.wandPathActive), line = ((await api(() => window.__schnittwerk.pathLines)) || [])[0];
    expect(line && line.length > 3, (convert ? 'Umwandlung' : 'von Hand') + ': keine genaue Linie in der Vorschau');
    const n0 = await nParts();
    await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
    expect((await nParts()) === n0 + 1, (convert ? 'Umwandlung' : 'von Hand') + ': kein Teil abgetrennt');
    const vols = (await api(() => window.__schnittwerk.parts)).map((p) => p.hiVol ?? p.vol).sort((x, y) => x - y);
    return { pts: a.pts, line, vol: vols[0] };
  };
  const A = await run(true);
  expect(A.pts.every((q) => q.a), `${A.pts.filter((q) => !q.a).length} versteckte Punkte im umgewandelten Pfad`);
  const B = await run(false, A.pts.map((q) => q.p));
  // farthest distance of a point of one line from the other line
  const seg = (p, a, b) => { const ab = [0, 1, 2].map((k) => b[k] - a[k]), ap = [0, 1, 2].map((k) => p[k] - a[k]), l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2, t = l2 > 0 ? Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / l2)) : 0; return Math.hypot(ap[0] - t * ab[0], ap[1] - t * ab[1], ap[2] - t * ab[2]); };
  const far = (P, Q) => Math.max(...P.map((p) => Math.min(...Q.map((q, i) => seg(p, q, Q[(i + 1) % Q.length])))));
  const d = Math.max(far(A.line, B.line), far(B.line, A.line)), dv = Math.abs(A.vol - B.vol) / Math.max(A.vol, B.vol);
  expect(d < 0.05, `Linien weichen bis ${d.toFixed(3)} mm voneinander ab`);
  expect(dv < 0.002, `abgetrennte Teile ${A.vol.toFixed(1)} / ${B.vol.toFixed(1)} mm³`);
  return `${A.pts.length} Punkte, Linien bis ${d.toFixed(3)} mm, Teile ${A.vol.toFixed(1)} / ${B.vol.toFixed(1)} mm³`;
});

// A single point must never spoil the whole line: random inserts, drags and deletes on a converted path, after
// each one the coloured area still ends exactly at the line
await step('Zauberstab-Pfad: 30 zufällige Änderungen, Vorschau bleibt genau', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.click('#wpConvert'); await waitStatus(/umgewandelt|nicht/); await idle();
  // Close view of the converted line, so neighbouring points are far enough apart on screen to move them
  { const A = (await api(() => window.__schnittwerk.wandPathActive)).anchors, c = [0, 1, 2].map((j) => A.reduce((t, q) => t + q[j], 0) / A.length);
    const r = Math.max(...A.map((q) => Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2])));
    await api(([c, r]) => window.__schnittwerk.view(c, [c[0], c[1] - 3.2 * r, c[2] + 1.6 * r]), [c, r]); await idle(); }
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const scr = (q) => api((q) => window.__schnittwerk.toScreen(q), q);
  const canvas = await page.$eval('#viewport canvas', (c) => { const r = c.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
  const inView = (s) => s[0] > canvas[0] + 20 && s[0] < canvas[2] - 20 && s[1] > canvas[1] + 20 && s[1] < canvas[3] - 60;
  // Only points the user can see and reach: on screen and not hidden behind the model
  const seen = async (q, s) => { if (!inView(s)) return false; const h = await api(([x, y]) => window.__schnittwerk.hitPoint(x, y), s); return !!h && Math.hypot(h.p[0] - q[0], h.p[1] - q[1], h.p[2] - q[2]) < 1; };
  const kinds = { insert: 0, drag: 0, delete: 0 }, bad = [];
  let step = 0;
  for (let tries = 0; step < 30 && tries < 300; tries++) {
    const a = await api(() => window.__schnittwerk.wandPathActive), r = rnd();
    let kind, s;
    if (r < 0.55) {
      const k = Math.floor(rnd() * a.pts.length), s0 = await scr(a.pts[k].p), s1 = await scr(a.pts[(k + 1) % a.pts.length].p);
      s = [(s0[0] + s1[0]) / 2, (s0[1] + s1[1]) / 2]; if (!inView(s) || Math.hypot(s1[0] - s0[0], s1[1] - s0[1]) < 24) continue;
      if (!(await seen(a.pts[k].p, s0)) || !(await seen(a.pts[(k + 1) % a.pts.length].p, s1))) continue;
      kind = 'insert'; await page.mouse.click(s[0] + (rnd() - 0.5) * 6, s[1] + (rnd() - 0.5) * 6);
    } else if (r < 0.9) {
      // Keep each drag well below the distance to the neighbouring points, so the line cannot cross itself.
      const k = Math.floor(rnd() * a.anchors.length), n = a.anchors.length;
      s = await scr(a.anchors[k]); if (!(await seen(a.anchors[k], s))) continue;
      const sp = await scr(a.anchors[(k + n - 1) % n]), sn = await scr(a.anchors[(k + 1) % n]);
      const room = Math.min(Math.hypot(sp[0] - s[0], sp[1] - s[1]), Math.hypot(sn[0] - s[0], sn[1] - s[1])) / 3;
      if (room < 6) continue;
      const ang = rnd() * 2 * Math.PI, len = Math.min(25, room) * (0.4 + 0.6 * rnd());
      const dx = Math.cos(ang) * len, dy = Math.sin(ang) * len;
      kind = 'drag'; await page.mouse.move(s[0], s[1]); await page.mouse.down(); await page.mouse.move(s[0] + dx / 2, s[1] + dy / 2, { steps: 3 }); await page.mouse.move(s[0] + dx, s[1] + dy, { steps: 3 }); await page.mouse.up();
    } else {
      if (a.anchors.length <= 10) continue;
      const k = Math.floor(rnd() * a.anchors.length);
      s = await scr(a.anchors[k]); if (!(await seen(a.anchors[k], s))) continue;
      kind = 'delete'; await page.keyboard.down('Alt'); await page.mouse.click(s[0], s[1]); await page.keyboard.up('Alt');
    }
    await page.waitForTimeout(250); await idle();
    step++; kinds[kind]++;
    if (!(await api(() => window.__schnittwerk.pathPreview)).exact) bad.push(`${step}:${kind}`);
  }
  expect(step >= 30 && kinds.insert && kinds.drag && kinds.delete, `nur ${step} Änderungen möglich (${kinds.insert} eingefügt, ${kinds.drag} gezogen, ${kinds.delete} gelöscht)`);
  expect(!bad.length, `blaue Fläche nicht mehr genau an der Linie nach Schritt ${bad.join(', ')}`);
  const n0 = await nParts();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === n0 + 1, 'Schnitt nach den Änderungen hat kein Teil abgetrennt: ' + (await status()).slice(0, 120));
  return `${kinds.insert} eingefügt, ${kinds.drag} gezogen, ${kinds.delete} gelöscht, immer genau, geschnitten`;
});

for (const kind of ['line', 'plane', 'insert']) await step(`Pfad mit ${kind === 'plane' ? 'Gerade und Stummel' : kind === 'insert' ? 'Einsatz' : 'Linie'} schneiden`, async () => {
  await fresh(); await press('d');
  const pts = [await onModel(0.9, 0.15), await onModel(0.9, 0.85), await onModel(0.8, 0.5)];
  for (const xy of pts) await click(xy);
  await click(pts[0]);
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click(`[data-cutkind="${kind}"]`); await page.waitForTimeout(300); await idle();
  if (kind === 'plane') { await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab'); await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle(); }
  const desc = await page.$eval('#capList', (e) => e.textContent);
  const n0 = await nParts();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  const st = await status();
  expect((await nParts()) >= n0 + 1, `kein Teil abgetrennt: ${st.slice(0, 160)}`);
  if (kind === 'plane') expect(/Stummel/.test(st) && !/Stummel zu klein|kein Stummel/i.test(st), `Stummel fehlt: ${st.slice(0, 200)} | ${desc.slice(-160)}`);
  const vols = (await api(() => window.__schnittwerk.parts)).map((p) => Math.round(p.hiVol ?? p.vol)).sort((x, y) => x - y);
  await page.$eval('#cutFace', (e) => { e.value = 'line'; e.dispatchEvent(new Event('change')); });
  return vols.join(' / ') + ' mm³ | ' + desc.slice(-100);
});

await step('Punkte: grüner Punkt auf den Kopf', async () => {
  await fresh(); await press('p');
  await click(await onModel(HEAD)); await page.waitForTimeout(1000); await idle();
  expect(!(await page.isDisabled('#regionCut')), 'keine Schnittlinie gefunden');
});

await step('Engstelle: Hals anklicken, Vorschlag schneiden', async () => {
  await fresh(); await press('n');
  await click(await onModel(NECK)); await page.waitForTimeout(1000); await idle();
  const n = await page.$$eval('#sugList button.sug', (l) => l.length);
  expect(n > 0, 'keine Vorschläge');
  await page.click('#applySug'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  return `${n} Vorschläge`;
});

await step('Ebene: gerader Schnitt', async () => {
  await fresh(); await press('e');
  expect(await api(() => document.getElementById('connBox').hidden), 'Verbinder-Kasten bei der Ebene sichtbar');
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  expect(await api(() => document.querySelector('[data-tool="plane"]').getAttribute('aria-pressed') === 'true'), 'nach dem Schnitt ins Verbinder-Werkzeug gesprungen');
  expect(!(await page.$('#parts li.dowel')), 'Dübel beim Schnitt erzeugt');
});

await step('Druckplatte: alle Teile optimal hinlegen', async () => {
  await press('r'); await page.click('#layAll'); await page.waitForTimeout(800); await idle();
  const s = await page.textContent('#status');
  expect(/optimal hingelegt|besten Lage/.test(s), 'keine Meldung: ' + s.slice(0, 80));
  const R = await api(() => window.__schnittwerk.plateRects);
  expect(R.every((r) => Math.abs(r.min[2]) < 0.2), 'nicht alle Teile liegen auf der Platte');
  // one undo step restores the previous poses (the following steps use the parts where they were cut)
  if (/optimal hingelegt/.test(s)) { await page.evaluate(() => document.getElementById('undo').click()); await idle(); expect(/Optimal hinlegen/.test(await page.textContent('#status')), 'Rückgängig fehlt'); }
  return s.slice(0, 70);
});

await step('Verbinder: Naht finden und übernehmen', async () => {
  // continues from the plane cut: select the smaller part, place connectors, apply
  await api(() => { const v = window.__schnittwerk.partVols; document.querySelectorAll('#parts li.part .pname')[v.indexOf(Math.min(...v))].click(); });
  await idle(); await press('v');
  await page.waitForFunction(() => window.__schnittwerk.jointCropReady, null, { timeout: 120000 }); await idle();
  await api(() => { const e = document.getElementById('connMode'); e.value = 'dowel'; e.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(1500); await idle();
  const j = await api(() => window.__schnittwerk.joint);
  expect(j.b >= 0 && j.area > 0, 'keine Schnittfläche gefunden');
  expect(j.pins.length > 0, 'keine Verbinder gesetzt');
  await page.click('#jointApply'); await page.waitForTimeout(500); await idle();
  return `${j.pins.length} Dübel, Fläche ${j.area} mm²`;
});

await step('Verbinder: Ziehen nur auf sichtbarer Fläche', async () => {
  // seen from behind, the cut face lies behind the part: dragging or clicking there must not put a connector
  // behind the surface of the part
  await fresh(); await press('e');
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  await api(() => { const v = window.__schnittwerk.partVols; document.querySelectorAll('#parts li.part .pname')[v.indexOf(Math.min(...v))].click(); });
  await idle(); await press('v');
  await page.waitForFunction(() => window.__schnittwerk.jointCropReady, null, { timeout: 120000 }); await idle();
  await page.waitForFunction(() => window.__schnittwerk.joint.pins.length > 0, null, { timeout: 120000 }); await idle();
  const p0 = (await api(() => window.__schnittwerk.joint)).pins[0].p;
  await api(() => window.__schnittwerk.jointViewThrough()); await page.waitForTimeout(300);
  const s = await api(() => window.__schnittwerk.jointPinScreen(0));
  await page.mouse.move(s[0], s[1]); await page.mouse.down();
  for (let t = 1; t <= 10; t++) await page.mouse.move(s[0] + 4 * t, s[1] + 3 * t);
  await page.mouse.up(); await page.waitForTimeout(300); await idle();
  const j = await api(() => window.__schnittwerk.joint);
  expect(j.pins.length === 1 && j.pins[0].p.every((x, k) => Math.abs(x - p0[k]) < 0.01), `Verbinder hinter das Teil gezogen: ${JSON.stringify(p0)} -> ${JSON.stringify(j.pins[0] && j.pins[0].p)}`);
  await click([s[0] + 60, s[1] + 30]);
  expect((await api(() => window.__schnittwerk.joint)).pins.length === 1, 'Klick durch das Teil hat einen Verbinder gesetzt');
  return 'bleibt sichtbar';
});

await step('Verbinder: Schraube mit Mutter', async () => {
  await fresh(); await press('e');
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  await api(() => { const v = window.__schnittwerk.partVols; document.querySelectorAll('#parts li.part .pname')[v.indexOf(Math.max(...v))].click(); });
  await idle(); await press('v');
  await page.waitForFunction(() => window.__schnittwerk.jointCropReady, null, { timeout: 120000 }); await idle();
  await api(() => { const e = document.getElementById('connMode'); e.value = 'screw'; e.dispatchEvent(new Event('change')); });
  await page.waitForTimeout(1500); await idle();
  expect(await api(() => !document.getElementById('connScrewRow').hidden && document.getElementById('connDiaRow').hidden), 'Gewinde-Auswahl nicht sichtbar');
  const j = await api(() => window.__schnittwerk.joint);
  expect(j.pins.length > 0, 'keine Schraube gesetzt');
  // the head bore is measured on the whole parts before applying
  await page.waitForFunction(() => /Kopf in /.test(document.getElementById('jointStat').textContent), null, { timeout: 120000 });
  const pre = await api(() => document.getElementById('jointStat').textContent);
  await page.click('#jointApply'); await waitStatus(/Du brauchst|Achtung/); await idle();
  const st = await api(() => document.getElementById('status').textContent);
  expect(/Du brauchst/.test(st), st.slice(0, 140));
  return (pre.match(/Kopf in [^.]*\./) || [''])[0] + ' ' + st.slice(0, 90);
});

await step('Verbinder: Vierkant-Zapfen', async () => {
  await fresh(); await press('e');
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  await api(() => { const v = window.__schnittwerk.partVols; document.querySelectorAll('#parts li.part .pname')[v.indexOf(Math.max(...v))].click(); });
  await idle(); await press('v');
  await page.waitForFunction(() => window.__schnittwerk.jointCropReady, null, { timeout: 120000 }); await idle();
  await api(() => { const e = document.getElementById('connMode'); e.value = 'square'; e.dispatchEvent(new Event('change')); });
  expect(await api(() => !document.getElementById('connRectRow').hidden && !document.getElementById('connRectARow').hidden && document.getElementById('connDiaRow').hidden), 'Felder Länge/Breite/Winkel nicht sichtbar');
  await api(() => { for (const [id, v] of [['connRectL', 8], ['connRectW', 4], ['connRectA', 5], ['connLen', 5]]) { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change')); } });
  await page.waitForTimeout(1500); await idle();
  await page.waitForFunction(() => !/suche|Prüfe/.test(document.getElementById('jointStat').textContent), null, { timeout: 120000 });
  const j = await api(() => window.__schnittwerk.joint);
  expect(j.pins.length > 0, 'kein Vierkant-Zapfen gesetzt');
  const pre = await api(() => document.getElementById('jointStat').textContent);
  expect(/Tasche 8,40? × 4,40? mm/.test(pre), pre.slice(0, 140));
  // turn the first pin by 90 degrees, then set it straight again
  await api(() => window.__schnittwerk.jointSelect(0));
  expect(await api(() => !document.getElementById('jointRotRow').hidden), 'Drehregler nicht sichtbar');
  await api(() => { const e = document.getElementById('jointRot'); e.value = 90; e.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(800);
  await page.waitForFunction(() => !/Prüfe/.test(document.getElementById('jointStat').textContent), null, { timeout: 120000 });
  expect((await api(() => window.__schnittwerk.joint)).pins[0].rot === 90, 'Drehung nicht übernommen');
  await page.click('#jointStraight'); await page.waitForTimeout(300);
  expect((await api(() => window.__schnittwerk.joint)).pins[0].rot === 0, 'Gerade setzen ohne Wirkung');
  const v0 = await api(() => window.__schnittwerk.partVols.reduce((a, b) => a + b, 0));
  sqBefore = await api(() => window.__schnittwerk.partVols);
  await page.click('#jointApply'); await waitStatus(/Vierkant-Zapfen an|Achtung/); await idle();
  const st = await api(() => document.getElementById('status').textContent);
  expect(/Vierkant-Zapfen an/.test(st) && !/passt nicht sauber/.test(st), st.slice(0, 160));
  const v1 = await api(() => window.__schnittwerk.partVols.reduce((a, b) => a + b, 0));
  // pocket minus pin: the clearance and the extra depth, a little material in total is removed
  expect(v1 < v0, `Volumen ${v0} -> ${v1}`);
  return `${j.pins.length} Stück, ${pre.slice(0, 70)} | ${st.slice(0, 70)}`;
});

await step('Verbinder: eingebaute bearbeiten und entfernen', async () => {
  // continues from the previous step: the rectangular pins are built in and listed under "built-in connectors"
  expect(sqBefore, 'vorheriger Schritt fehlt');
  const built = await api(() => window.__schnittwerk.jointBuilt);
  expect(built.length === 1 && built[0].mode === 'square', JSON.stringify(built));
  const vBuilt = await api(() => window.__schnittwerk.partVols);
  // edit: connectors come out (volumes as before applying), the pins are loaded with their settings
  await page.click('#jointBuiltList button[data-built="edit"]'); await waitStatus(/zum Ändern geladen|Fehler/); await idle();
  const vEdit = await api(() => window.__schnittwerk.partVols);
  expect(near(vEdit, sqBefore), `Volumen nach Herausnehmen ${vEdit} statt ${sqBefore}`);
  const j = await api(() => window.__schnittwerk.joint);
  expect(j.pins.length === built[0].count && (await api(() => document.getElementById('connMode').value)) === 'square', `geladen: ${j.pins.length} Pins`);
  expect((await api(() => window.__schnittwerk.jointBuilt)).length === 0, 'Liste nach Herausnehmen nicht leer');
  // tilt the first one and build it in again
  await api(() => window.__schnittwerk.jointSelect(0));
  await api(() => { const e = document.getElementById('jointTilt'); e.value = 8; e.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(800);
  await page.waitForFunction(() => !/Prüfe/.test(document.getElementById('jointStat').textContent), null, { timeout: 120000 });
  await page.click('#jointApply'); await waitStatus(/Vierkant-Zapfen an|Achtung/); await idle();
  const b2 = await api(() => window.__schnittwerk.jointBuilt);
  expect(b2.length === 1, 'nach erneutem Einbau nicht in der Liste');
  // remove: back to the plain cut faces
  await page.click('#jointBuiltList button[data-built="remove"]'); await waitStatus(/herausgenommen|Fehler/); await idle();
  const vRem = await api(() => window.__schnittwerk.partVols);
  expect(near(vRem, sqBefore), `Volumen nach Entfernen ${vRem} statt ${sqBefore}`);
  // undo brings the connectors back
  await page.keyboard.press('Control+z'); await page.waitForTimeout(800); await idle();
  const vUndo = await api(() => window.__schnittwerk.partVols);
  const bu = await api(() => window.__schnittwerk.jointBuilt), ju = await api(() => window.__schnittwerk.joint);
  expect(!near(vUndo, sqBefore) && bu.length === 1, `Rückgängig: ${vUndo} vs ${sqBefore} vs eingebaut ${vBuilt}, Liste ${bu.length}, a=${ju.a} b=${ju.b}, ${await api(() => document.getElementById('status').textContent)}`);
  return `eingebaut ${vBuilt.map((v) => v.toFixed(1))}, herausgenommen ${vRem.map((v) => v.toFixed(2))}, vorher ${sqBefore.map((v) => v.toFixed(2))}`;
});

await step('Verbinder: eingebauten anklicken und mit Entf entfernen', async () => {
  // continues from the previous step: after undo the rectangular pins are built in again
  const b0 = await api(() => window.__schnittwerk.jointBuilt);
  expect(b0.length === 1, 'vorheriger Schritt fehlt');
  const n0 = b0[0].count, vB = await api(() => window.__schnittwerk.partVols);
  const pinsBefore = (await api(() => window.__schnittwerk.joint)).pins.length;
  const [x, y] = await api(() => window.__schnittwerk.builtPinScreen(0));
  await page.mouse.click(x, y); await page.waitForTimeout(300);
  const st = await api(() => document.getElementById('status').textContent);
  expect(/eingebaut\) ausgewählt/.test(st), 'Klick auf den Ring wählt nicht aus: ' + st.slice(0, 120));
  expect((await api(() => window.__schnittwerk.joint)).pins.length === pinsBefore, 'Klick auf den Ring hat einen neuen Verbinder gesetzt');
  await page.keyboard.press('Delete'); await waitStatus(/herausgenommen|Vierkant-Zapfen an|Fehler/); await idle();
  const b1 = await api(() => window.__schnittwerk.jointBuilt), v1 = await api(() => window.__schnittwerk.partVols);
  if (n0 === 1) expect(b1.length === 0 && near(v1, sqBefore), `Entf: Liste ${b1.length}, Volumen ${v1} statt ${sqBefore}`);
  else expect(b1.length === 1 && b1[0].count === n0 - 1 && !near(v1, vB), `Entf: ${JSON.stringify(b1)}, Volumen ${v1}`);
  // one undo step brings it back
  await page.keyboard.press('Control+z'); await page.waitForTimeout(800); await idle();
  const b2 = await api(() => window.__schnittwerk.jointBuilt), v2 = await api(() => window.__schnittwerk.partVols);
  expect(b2.length === 1 && b2[0].count === n0 && near(v2, vB), `Rückgängig: ${JSON.stringify(b2)}, ${v2} statt ${vB}`);
  // a group of two: Del takes out only the clicked one, the other is built in again
  await page.click('#jointBuiltList button[data-built="edit"]'); await waitStatus(/zum Ändern geladen|Fehler/); await idle();
  const [ex, ey] = await api(() => window.__schnittwerk.jointEdgeScreen(0.5, 0.55));
  await page.mouse.click(ex, ey); await page.waitForTimeout(800);
  await page.waitForFunction(() => !/Prüfe/.test(document.getElementById('jointStat').textContent), null, { timeout: 120000 });
  const n2 = (await api(() => window.__schnittwerk.joint)).pins.length;
  expect(n2 === n0 + 1, `zweiter Verbinder nicht gesetzt: ${n2}`);
  await page.click('#jointApply'); await waitStatus(/Vierkant-Zapfen an|Achtung/); await idle();
  const g = await api(() => window.__schnittwerk.jointBuilt);
  expect(g.length === 1 && g[0].count === n2, `Gruppe: ${JSON.stringify(g)}`);
  const [gx, gy] = await api(() => window.__schnittwerk.builtPinScreen(1));
  await page.mouse.click(gx, gy); await page.waitForTimeout(300);
  await page.keyboard.press('Delete'); await waitStatus(/herausgenommen, die anderen|Fehler|Achtung/); await idle();
  const g1 = await api(() => window.__schnittwerk.jointBuilt);
  expect(g1.length === 1 && g1[0].count === n2 - 1, `nach Entf: ${JSON.stringify(g1)}, ${await api(() => document.getElementById('status').textContent)}`);
  expect((await api(() => window.__schnittwerk.joint)).pins.length === 0, 'Verbinder bleiben als ungebaut stehen');
  return `${n0} eingebaut -> ${n0 - 1}, Rückgängig ok; Gruppe ${n2} -> ${n2 - 1}`;
});

await step('Verbinder: Steckprüfung läuft mit', async () => {
  // neck cut, head part: the slide-in check runs by itself after the suggestion; when only an oblique direction
  // is free, the tilt button sets all pins onto it
  await fresh(); await press('n');
  await click(await onModel(NECK)); await page.waitForTimeout(1000); await idle();
  await page.click('#applySug'); await waitStatus(/Geschnitten/); await idle();
  await api(() => { const v = window.__schnittwerk.partVols; document.querySelectorAll('#parts li.part .pname')[v.indexOf(Math.min(...v))].click(); });
  await idle(); await press('v');
  await page.waitForFunction(() => window.__schnittwerk.jointCropReady, null, { timeout: 120000 }); await idle();
  await api(() => { const e = document.getElementById('connMode'); e.value = 'square'; e.dispatchEvent(new Event('change')); });
  for (const [id, v] of [['connRectL', 6], ['connRectW', 4], ['connLen', 4]]) await api(([id, v]) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change')); }, [id, v]);
  await page.waitForFunction(() => /Passt:|Klemmt/.test(document.getElementById('jointSlideInfo').textContent), null, { timeout: 180000, polling: 200 }); await idle();
  const info = await api(() => document.getElementById('jointSlideInfo').textContent);
  const btn = await api(() => !document.getElementById('jointSlideTilt').hidden);
  let note = info.slice(0, 80);
  if (btn) {
    await page.click('#jointSlideTilt'); await page.waitForTimeout(300);
    const pins = (await api(() => window.__schnittwerk.joint)).pins;
    expect(pins.length && pins.every((q) => q.tilt > 0), 'Kippen ohne Wirkung');
    await page.click('#jointSlide'); await page.waitForFunction(() => /Passt:|Klemmt/.test(document.getElementById('jointSlideInfo').textContent), null, { timeout: 180000 }); await idle();
    const again = await api(() => document.getElementById('jointSlideInfo').textContent);
    expect(/Passt:/.test(again), 'nach dem Kippen: ' + again.slice(0, 120));
    note += ` | gekippt ${pins[0].tilt}°, danach: ${again.slice(0, 40)}`;
  }
  return note;
});

await step('Verbinder: automatisch reparieren', async () => {
  // continues from the previous step (neck cut, rectangular pins). The pins are tilted by hand and built in.
  // A real jam needs an undercut the sample figure does not have, so the first two slide-in checks report one
  // (free only along the face normal); the repair must take the pins out, tilt them onto that direction, build
  // them in again, and the third, real check must pass.
  const n0 = (await api(() => window.__schnittwerk.joint)).pins.length;
  expect(n0 > 0, 'keine Verbinder aus dem vorigen Schritt');
  for (let i = 0; i < n0; i++) { await api((i) => window.__schnittwerk.jointSelect(i), i); await api(() => { const e = document.getElementById('jointTilt'); e.value = 20; e.dispatchEvent(new Event('input')); }); }
  await page.waitForTimeout(800);
  await page.waitForFunction(() => !/Prüfe/.test(document.getElementById('jointStat').textContent), null, { timeout: 120000 });
  await page.click('#jointApply'); await waitStatus(/Vierkant-Zapfen an|Achtung/); await idle();
  if (/nochmals klicken/.test(await api(() => document.getElementById('status').textContent))) { await page.click('#jointApply'); await waitStatus(/Vierkant-Zapfen an/); await idle(); }
  const b0 = await api(() => window.__schnittwerk.jointBuilt);
  expect(b0.length === 1 && b0[0].tilts.every((t) => t === 20), 'eingebaut: ' + JSON.stringify(b0));
  await api(() => {
    const n = window.__schnittwerk.joint.n; let fake = 2;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (msg, tr) {
      if (msg && msg.job === 'slideCheck' && fake > 0) {
        fake--; const s = Math.sign(msg.dir[0] * n[0] + msg.dir[1] * n[1] + msg.dir[2] * n[2]) || 1;
        setTimeout(() => this.onmessage({ data: { type: 'done', straight: { free: 4, vol: 1, hit: null }, best: { tilt: 20, az: 0, dir: n.map((x) => x * s), free: Infinity }, tried: 9, L: 50, ms: 5 } }), 50);
        return;
      }
      return post.call(this, msg, tr);
    };
  });
  await page.click('#jointBuiltList button[data-built="repair"]');
  await waitStatus(/Nichts zu reparieren|passt jetzt|weiterhin|geht hier nicht|Fehler/); await idle();
  const st = await api(() => document.getElementById('status').textContent);
  expect(/gekippt und neu eingebaut.*passt jetzt gerade/.test(st), st.slice(0, 220));
  const b1 = await api(() => window.__schnittwerk.jointBuilt);
  expect(b1.length === 1 && b1[0].tilts.every((t) => t === 0), 'nach Reparatur: ' + JSON.stringify(b1));
  return st.slice(0, 120);
});

await step('Verbinder: bleiben im Projekt änderbar', async () => {
  // continues from the previous step: save the project (autosave path), open it again, remove the connectors
  const ja = (await api(() => window.__schnittwerk.joint)).a, v0 = await api(() => window.__schnittwerk.partVols);
  expect(await api(() => window.__schnittwerk.autosaveNow(true)), 'Zwischenspeichern fehlgeschlagen');
  await api(() => window.__schnittwerk.autosaveLoad()); await waitStatus(/geöffnet/); await idle();
  expect(near(await api(() => window.__schnittwerk.partVols), v0), 'Volumen nach dem Öffnen anders');
  await api((i) => document.querySelectorAll('#parts li.part .pname')[i].click(), ja); await idle(); await press('v');
  await page.waitForTimeout(1500); await idle();
  const b = await api(() => window.__schnittwerk.jointBuilt);
  expect(b.length === 1, 'nach dem Öffnen nicht mehr in der Liste: ' + JSON.stringify(b) + JSON.stringify(await api(() => window.__schnittwerk.joint)).slice(0, 300));
  await page.click('#jointBuiltList button[data-built="remove"]'); await waitStatus(/herausgenommen|Fehler/); await idle();
  const v1 = await api(() => window.__schnittwerk.partVols);
  expect(!near(v1, v0), 'Entfernen ohne Wirkung');
  return `vorher ${v0.map((v) => v.toFixed(1))}, nach Entfernen ${v1.map((v) => v.toFixed(1))}`;
});

// Signed distance of p from the line a-b (drawing plane, mm)
const sdLine = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy); return ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L; };
// The contour steps below draw in the front view (the tool starts in the free view that follows the 3D camera)
const frontView = async () => { await page.selectOption('#view', 'front'); await page.waitForTimeout(800); await idle(); };
const clickMm = async (q) => {
  const px = await api((q) => window.__schnittwerk.contourPx(q), q);
  const r = await api(() => { const e = document.getElementById('draw').getBoundingClientRect(); return [e.x, e.y]; });
  await click([r[0] + px[0], r[1] + px[1]]);
};

await step('Kontur: Umriss, Linie, Schnitt genau auf der Linie', async () => {
  await fresh(); await press('k'); await frontView();
  const ink = await api(() => { const c = document.getElementById('draw'), x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < x.length; i += 4) if (x[i] > 0) n++; return n; });
  expect(ink > 1000, 'Zeichenfläche leer');
  // shoulder to hip on the side with the staff; the upper extension runs through the head
  const A = [20, 140], B = [30, 60];
  await clickMm(A); await clickMm(B);
  const st = await api(() => window.__schnittwerk.contourState);
  expect(st.pts.length === 2 && st.pts.every((q, i) => Math.hypot(q[0] - [A, B][i][0], q[1] - [A, B][i][1]) < 0.01), `Klick landet bei ${JSON.stringify(st.pts)} statt ${JSON.stringify([A, B])}`);
  expect(await api(() => window.__schnittwerk.contourExtHit), 'keine Warnung, obwohl die Verlängerung durch den Kopf läuft');
  await page.waitForFunction(() => window.__schnittwerk.contourPreviewUV.length > 0, null, { timeout: 30000 });
  const d = (await api(() => window.__schnittwerk.contourPreviewUV)).map((q) => sdLine(q, A, B));
  expect(d.filter((x) => Math.abs(x) < 0.05).length >= 4 && (Math.max(...d) < 0.05 || Math.min(...d) > -0.05), `Vorschau liegt nicht auf der Linie (${Math.min(...d).toFixed(2)} … ${Math.max(...d).toFixed(2)})`);
  expect(!(await page.isDisabled('#cutBtn')), 'Schnitt nicht möglich');
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  const gap = Number(await page.inputValue('#gap')) / 2;
  for (let i = 0; i < 2; i++) {
    const e = (await api((i) => window.__schnittwerk.partUV(i, 3), i)).map((q) => sdLine(q, A, B));
    const lo = Math.min(...e), hi = Math.max(...e);
    expect(lo > gap - 0.05 || hi < -gap + 0.05, `Teil ${i + 1} liegt auf beiden Seiten der Linie (${lo.toFixed(2)} … ${hi.toFixed(2)})`);
  }
});

await step('Kontur: geschlossen per Klick auf den ersten Punkt', async () => {
  await fresh(); await press('k'); await frontView();
  const R = [[26, 8], [60, 8], [60, 150], [26, 150]];
  for (const q of [...R, R[0]]) await clickMm(q);
  const st = await api(() => window.__schnittwerk.contourState);
  expect(st.closed && st.pts.length === 4, `nicht geschlossen (${st.pts.length} Punkte, geschlossen: ${st.closed})`);
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  // the smaller part must lie inside the drawn rectangle
  const v = await api(() => window.__schnittwerk.partVols), k = v.indexOf(Math.min(...v));
  const P = await api((i) => window.__schnittwerk.partUV(i, 3), k);
  const out = P.filter((q) => q[0] < 26 - 0.05 || q[0] > 60 + 0.05 || q[1] < 8 - 0.05 || q[1] > 150 + 0.05).length;
  expect(out === 0, `${out} Punkte des herausgelösten Teils liegen außerhalb der Kontur`);
  return `herausgelöst ${v[k]} mm³`;
});

await step('Kontur: geschlossen mit begrenzter Schnitttiefe, Zoom', async () => {
  await fresh(); await press('k'); await frontView();
  // zoom with the wheel: the point under the pointer stays in place
  const r = await api(() => { const e = document.getElementById('draw').getBoundingClientRect(); return [e.x, e.y]; });
  const q0 = [40, 80], p0 = await api((q) => window.__schnittwerk.contourPx(q), q0);
  await page.mouse.move(r[0] + p0[0], r[1] + p0[1]); await page.mouse.wheel(0, -300); await page.waitForTimeout(400);
  const p1 = await api((q) => window.__schnittwerk.contourPx(q), q0), zoom = await page.textContent('#zoomVal');
  expect(parseInt(zoom, 10) > 100, `kein Zoom (${zoom})`);
  expect(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 3, `Punkt unter der Maus verrutscht (${(p1[0] - p0[0]).toFixed(1)}, ${(p1[1] - p0[1]).toFixed(1)} px)`);
  await page.click('#zoomFit');
  expect(await page.isDisabled('#depthOn'), 'Schnitttiefe bei offener Linie wählbar');
  const R = [[26, 8], [60, 8], [60, 150], [26, 150]];
  for (const q of [...R, R[0]]) await clickMm(q);
  await page.check('#depthOn'); await page.fill('#depthLen', '5'); await page.dispatchEvent('#depthLen', 'change');
  await page.fill('#depthOff', '1'); await page.dispatchEvent('#depthOff', 'change');
  await page.waitForFunction(() => { const d = window.__schnittwerk.contourDepth; return d && d.front != null; }, null, { timeout: 30000 });
  const d = await api(() => window.__schnittwerk.contourDepth);
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  const v = await api(() => window.__schnittwerk.partVols), k = v.indexOf(Math.min(...v));
  const [lo, hi] = await api((i) => window.__schnittwerk.partW(i), k);
  const gap = Number(await page.inputValue('#gap')) / 2;
  expect(hi <= d.front - 1 - gap + 0.05 && lo >= d.front - 6 + gap - 0.05, `Stück reicht von ${lo.toFixed(2)} bis ${hi.toFixed(2)}, erwartet ${(d.front - 6).toFixed(2)} … ${(d.front - 1).toFixed(2)}`);
  return `Tiefe ${(hi - lo).toFixed(2)} mm, ${v[k]} mm³`;
});

await step('Kontur: Zeichnung folgt der 3D-Ansicht, erster Punkt hält sie fest', async () => {
  await fresh(); await press('k'); await page.waitForTimeout(800);
  const st0 = await api(() => window.__schnittwerk.contourState);
  expect(st0.sel === 'free' && st0.following, `startet nicht frei (${st0.sel}, folgt: ${st0.following})`);
  expect((await page.inputValue('#snap')) === '0', 'Raster ist nicht aus');
  // the drawing direction equals the camera direction
  const camW = () => api(() => window.__schnittwerk.cameraBack());
  const vw = (st) => st.view.w, ang = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180 / Math.PI;
  expect(ang(vw(st0), await camW()) < 0.5, 'Zeichnung zeigt nicht aus der Richtung der 3D-Ansicht');
  // orbit the 3D view: the drawing follows
  const vp = await api(() => { const e = document.getElementById('viewport').getBoundingClientRect(); return [e.x + e.width / 2, e.y + e.height / 2]; });
  // the 3D view glides on after releasing the mouse: wait until it rests
  const settle = async () => { let a = await camW(); for (let i = 0; i < 40; i++) { await page.waitForTimeout(250); const b = await camW(); if (ang(a, b) < 0.01) return; a = b; } };
  const drag = async (dx, dy) => { await page.mouse.move(vp[0], vp[1]); await page.mouse.down(); for (let i = 1; i <= 8; i++) await page.mouse.move(vp[0] + (dx * i) / 8, vp[1] + (dy * i) / 8); await page.mouse.up(); await settle(); await page.waitForTimeout(400); };
  await drag(160, -60);
  // drawing direction and camera read in one go, so a camera still gliding cannot make them differ
  const both = await api(() => ({ st: window.__schnittwerk.contourState, cam: window.__schnittwerk.cameraBack() }));
  const st1 = both.st;
  expect(ang(vw(st1), vw(st0)) > 10, `Zeichnung ist nicht mitgedreht (${ang(vw(st1), vw(st0)).toFixed(1)}°)`);
  expect(ang(vw(st1), both.cam) < 0.5, `Zeichnung hinkt der 3D-Ansicht hinterher (${ang(vw(st1), both.cam).toFixed(2)}°)`);
  // the drawing is redrawn on the next frame: wait for it rather than reading it at once
  const inked = await page.waitForFunction(() => { const c = document.getElementById('draw'), x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < x.length; i += 4) if (x[i] > 0) n++; return n > 1000; }, null, { timeout: 10000 }).then(() => true, () => false);
  expect(inked, 'Zeichenfläche leer');
  // the first point fixes the direction; turning the 3D view afterwards leaves the drawing alone
  const r = await api(() => { const e = document.getElementById('draw').getBoundingClientRect(); return [e.x + e.width / 2, e.y + e.height / 2]; });
  await click(r); await click([r[0] + 40, r[1] + 30]);
  const st2 = await api(() => window.__schnittwerk.contourState);
  expect(!st2.following && st2.pts.length === 2, `nicht festgehalten (folgt: ${st2.following}, ${st2.pts.length} Punkte)`);
  expect((await page.getAttribute('#viewLock', 'aria-pressed')) === 'true', 'Schloss zeigt nicht „fest“');
  await drag(-120, 40);
  const st3 = await api(() => window.__schnittwerk.contourState);
  expect(JSON.stringify(st3.view) === JSON.stringify(st2.view) && st3.pts.length === 2, 'feste Ansicht hat sich mitgedreht');
  // releasing the lock puts the contour aside, it can be brought back with its direction
  await page.click('#viewLock'); await page.waitForTimeout(500);
  const st4 = await api(() => window.__schnittwerk.contourState);
  expect(st4.following && st4.pts.length === 0 && st4.restore, `Lösen: folgt ${st4.following}, ${st4.pts.length} Punkte, zurückholen ${st4.restore}`);
  expect(ang(vw(st4), await camW()) < 0.5, 'nach dem Lösen nicht wieder in Richtung der 3D-Ansicht');
  await page.click('#contourRestore'); await settle(); await page.waitForTimeout(400);
  const st5 = await api(() => window.__schnittwerk.contourState);
  // the frame comes back as stored: compared exactly (an angle from acos of a unit dot product is not exactly 0)
  expect(!st5.following && JSON.stringify(st5.pts) === JSON.stringify(st2.pts) && JSON.stringify(st5.view) === JSON.stringify(st2.view), `Kontur nicht mit ihrer Blickrichtung zurück (folgt: ${st5.following}, Punkte gleich: ${JSON.stringify(st5.pts) === JSON.stringify(st2.pts)}, Abweichung ${ang(vw(st5), vw(st2)).toExponential(1)}°)`);
  expect(ang(await camW(), vw(st2)) < 1, '3D-Ansicht nicht auf die Blickrichtung der Kontur gedreht');
  // raster: points snap, Alt skips it
  await page.selectOption('#snap', '5'); await page.waitForTimeout(300);
  await click([r[0] + 13, r[1] - 47]);
  let q = (await api(() => window.__schnittwerk.contourState)).pts.at(-1);
  expect(q.every((v) => Math.abs(v / 5 - Math.round(v / 5)) < 1e-6), 'Punkt nicht auf dem Raster: ' + JSON.stringify(q));
  await click([r[0] + 17, r[1] - 61], ['Alt']);
  q = (await api(() => window.__schnittwerk.contourState)).pts.at(-1);
  expect(!q.every((v) => Math.abs(v / 5 - Math.round(v / 5)) < 1e-6), 'Alt setzt das Raster nicht aus: ' + JSON.stringify(q));
  // a closed contour in the turned view cuts the part
  await page.selectOption('#snap', '0');
  await page.click('#clearPts');
  const R = [[-40, -60], [40, -60], [40, 60], [-40, 60]];
  const pc = await api(() => { const e = document.getElementById('draw').getBoundingClientRect(); return [e.x + e.width / 2, e.y + e.height / 2]; });
  for (const d of [...R, R[0]]) await click([pc[0] + d[0], pc[1] + d[1]]);
  await page.click('#cutBtn'); await waitStatus(/Geschnitten|Fehler|teilt/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2 (${(await status()).slice(0, 100)})`);
  expect((await api(() => window.__schnittwerk.contourState)).following, 'nach dem Schnitt folgt die Zeichnung nicht wieder der 3D-Ansicht');
  return 'folgt, hält fest, zurückholen, Raster/Alt, Schnitt in gedrehter Ansicht';
});

await step('Kontur: freie Ansicht zeigt ein hoch liegendes Teil aus jeder Richtung', async () => {
  // the head as its own part lies far above the origin: seen from below, the shaded drawing used to vanish
  await fresh(); await press('k'); await frontView();
  const R = [[-35, 135], [35, 135], [35, 195], [-35, 195]];
  for (const q of [...R, R[0]]) await clickMm(q);
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  const v = await api(() => window.__schnittwerk.partVols), k = v.indexOf(Math.min(...v));
  await api((i) => document.querySelectorAll('#parts li.part .pname')[i].click(), k); await idle();
  await page.selectOption('#view', 'free'); await page.waitForTimeout(500);
  const out = [];
  for (const [name, d] of [['vorn', [0, -1, 0]], ['seitlich', [1, 0, 0]], ['schräg oben', [0, -1, 1]], ['oben', [0, 0.001, 1]], ['schräg unten', [0, -1, -1]], ['unten', [0, 0.001, -1]]]) {
    await api((d) => window.__schnittwerk.cameraDir(d), d); await page.waitForTimeout(1500);
    const c = await api(() => window.__schnittwerk.contourShadeCover);
    out.push(`${name} ${(c * 100).toFixed(1)} %`);
    expect(c > 0.005, `von ${name} kein schattiertes Teil in der Zeichnung (${(c * 100).toFixed(2)} %)`);
  }
  return out.join(', ');
});

await step('Kontur: Puzzle-Profil greift ineinander', async () => {
  await fresh(); await press('k'); await frontView();
  const A = [5, 90], B = [60, 90];
  await clickMm(A); await clickMm(B);
  await api(() => { document.querySelector('#makeDovetail').closest('details').open = true; const e = document.getElementById('dtKind'); e.value = 'puzzle'; e.dispatchEvent(new Event('change')); });
  await page.fill('#dtTeeth', '2'); await page.fill('#dtDepth', '12');
  await page.click('#makeDovetail');
  const st = await api(() => window.__schnittwerk.contourState);
  expect(st.pts.length > 40, `Profil hat nur ${st.pts.length} Punkte`);
  await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, `Teile: ${await nParts()} statt 2`);
  // the part with the knobs reaches across the line on both sides, the other one only on its own side
  const span = [];
  for (let i = 0; i < 2; i++) { const e = (await api((i) => window.__schnittwerk.partUV(i, 3), i)).map((q) => sdLine(q, A, B)); span.push([Math.min(...e), Math.max(...e)]); }
  const across = span.filter(([lo, hi]) => lo < -4 && hi > 4).length;
  expect(across === 1, `Nasen nicht erkennbar (${JSON.stringify(span.map((x) => x.map((v) => +v.toFixed(1))))})`);
  return `${st.pts.length} Profilpunkte`;
});

await step('Einfärben: Kopf wählen und färben', async () => {
  await fresh(); await press('f'); await page.click('[data-ptool=wand]'); await idle();
  await click(await onModel(HEAD));
  await page.click('#paintApply'); await page.waitForTimeout(800); await idle();
  expect((await api(() => window.__schnittwerk.paintedParts)) === 1, 'nichts eingefärbt');
});

await step('Einfärben: Auswahl per Klick aufs Filament färben', async () => {
  await fresh(); await press('f'); await page.click('[data-ptool=wand]'); await idle();
  await click(await onModel(HEAD));
  await page.click('#paletteList .pal:nth-child(3) .palsw'); await page.waitForTimeout(800); await idle();
  expect((await api(() => window.__schnittwerk.paintedParts)) === 1, 'Klick aufs Filament hat nicht eingefärbt');
  const st = await page.textContent('#status');
  expect(/Filament 3/.test(st), 'falsches Filament: ' + st.slice(0, 80));
});

await step('Einfärben: 16 Filamente, im 3MF und im Projekt', async () => {
  await fresh(); await press('f'); await page.click('[data-ptool=wand]'); await idle();
  for (let i = 0; i < 20 && !(await page.$eval('#palAdd', (b) => b.classList.contains('off'))); i++) await page.click('#palAdd');
  const rows = () => page.$$eval('#paletteList .pal', (l) => l.length);
  expect((await rows()) === 16, `Filamente: ${await rows()} statt 16`);
  expect(await page.isVisible('#palAdd'), '„+ Farbe“ bei 16 Filamenten nicht mehr sichtbar');
  await click(await onModel(HEAD));
  await page.click('#paletteList .pal:nth-child(16) .palsw'); await page.waitForTimeout(800); await idle();
  expect(/Filament 16/.test(await status()), 'falsches Filament: ' + (await status()).slice(0, 80));
  await page.click('#palAdd'); expect((await rows()) === 16 && /Mehr als 16/.test(await status()), 'Klick auf „+ Farbe“ bei 16: ' + (await status()).slice(0, 80));
  // the last filament is in use: removing it is refused with a reason instead of a silently greyed-out button
  await page.click('#palDel'); expect((await rows()) === 16 && /nicht entfernen/.test(await status()), 'Klick auf „− Farbe“ bei benutztem Filament: ' + (await status()).slice(0, 80));
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('[data-menu=saveMenu]').then(() => page.click('#export3mf'))]);
  const fs = await import('node:fs'); const { unzipSync } = await import('three/examples/jsm/libs/fflate.module.js');
  const model = new TextDecoder().decode(unzipSync(new Uint8Array(fs.readFileSync(await dl.path())))['3D/3dmodel.model']);
  expect(model.includes('paint_color="DC"'), 'Filament 16 fehlt im 3MF');
  expect(await api(() => window.__schnittwerk.autosaveNow(true)), 'Zwischenspeichern fehlgeschlagen');
  await api(() => localStorage.removeItem('schnittwerk.palette'));
  await api(() => window.__schnittwerk.autosaveLoad()); await waitStatus(/geöffnet/); await idle();
  expect((await rows()) === 16, `nach dem Öffnen ${await rows()} Filamente`);
  expect((await api(() => window.__schnittwerk.paintedParts)) === 1, 'Farbe nach dem Öffnen weg');
  await press('f');
  await page.click('#paletteList .pal:nth-child(1) .palsw'); await page.waitForTimeout(800); await idle();
  // with no faces selected, colour the whole part with filament 1 so filament 16 is free again
  await page.click('#paintPart'); await page.waitForTimeout(800); await idle();
  await page.click('#palDel'); expect((await rows()) === 15, `„− Farbe“ nach dem Umfärben: ${await rows()} Filamente, ` + (await status()).slice(0, 80));
  await api(() => localStorage.removeItem('schnittwerk.palette'));
  return '16 Filamente, Filament 16 im 3MF und nach dem Öffnen';
});

await step('Einfärben: eigene Auswahl, genau ein Werkzeug markiert', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  const cutLab = await api(() => window.__schnittwerk.regOps.length);
  expect(cutLab > 0, 'Schnitt-Auswahl leer');
  await press('f');
  const marked = async () => page.$$eval('.rail [data-tool][aria-pressed=true]', (l) => l.map((b) => b.dataset.tool));
  expect(JSON.stringify(await marked()) === '["paint"]', 'Leiste markiert: ' + JSON.stringify(await marked()));
  expect((await api(() => window.__schnittwerk.regOps.length)) === 0, 'Schnitt-Auswahl ins Einfärben übernommen');
  await page.click('[data-ptool=brush]'); await idle();
  expect(JSON.stringify(await marked()) === '["paint"]', 'Leiste nach Pinsel: ' + JSON.stringify(await marked()));
  await page.fill('#brushSize', '20'); await page.dispatchEvent('#brushSize', 'input'); await api(() => document.activeElement.blur());
  await press('w');
  expect(JSON.stringify(await marked()) === '["wand"]', 'Leiste nach W: ' + JSON.stringify(await marked()));
  expect((await api(() => window.__schnittwerk.regOps.length)) === cutLab, 'Schnitt-Auswahl nicht zurück');
  expect((await page.inputValue('#brushSize')) !== '20', 'Pinselgröße nicht getrennt');
  expect(!!(await api(() => window.__schnittwerk.selCenter())), 'Schnitt-Auswahl nach Zurückwechseln nicht sichtbar');
  await press('f');
  expect((await page.inputValue('#brushSize')) === '20', 'Pinselgröße beim Einfärben nicht gemerkt');
  expect(await page.isVisible('[data-ptool=brush][aria-pressed=true]'), 'Einfärben-Werkzeug nicht gemerkt');
  return 'Schnitt-Auswahl bleibt erhalten, Pinselgröße und Werkzeug getrennt';
});

await step('Text: aufs Modell setzen und anwenden', async () => {
  await fresh(); await press('g');
  await page.fill('#textStr', 'AB');
  await click(await onModel(0.45)); await page.waitForTimeout(800); await idle();
  expect(!(await page.isDisabled('#textApply')), 'Text nicht platziert');
  const v0 = (await api(() => window.__schnittwerk.partVols))[0];
  await page.click('#textApply'); await page.waitForTimeout(1000); await idle();
  const v1 = (await api(() => window.__schnittwerk.partVols))[0];
  expect(Math.abs(v1 - v0) > 1, 'Volumen unverändert');
  return `Volumen ${v0} → ${v1} mm³`;
});

await step('Drehen: automatisch ausrichten, übernehmen', async () => {
  await fresh(); await press('r');
  await page.click('#xfAuto'); await page.waitForTimeout(1000); await idle();
  expect((await api(() => window.__schnittwerk.xf)).pending, 'keine Lage gefunden');
  await page.click('#xfApply'); await waitStatus(/gedreht/); await idle();
  const b = await api(() => window.__schnittwerk.partBox());
  return `neue Höhe ${(b.max[2] - b.min[2]).toFixed(0)} mm`;
});

await step('Drehen: Fläche anklicken mit Markierung', async () => {
  await press('r'); await page.click('#xfFace');
  // the part lies however the previous step put it down: probe a few points of its bounding box
  let xy = null;
  for (const f of [[0.5, 0, 0.5], [0.5, 0.5, 1], [0.5, 1, 0.5], [0, 0.5, 0.5], [1, 0.5, 0.5], [0.3, 0.3, 0.9]]) {
    const q = await at(...f); await page.mouse.move(q[0], q[1]); await page.waitForTimeout(400);
    if ((await api(() => window.__schnittwerk.xf)).markTri > 0) { xy = q; break; }
  }
  expect(xy, 'keine Markierung unter der Maus');
  await click(xy);
  expect((await api(() => window.__schnittwerk.xf)).pending, 'Klick dreht nicht');
  await page.click('#xfReset');
});

await step('Werkzeugwechsel räumt Dreh-Anfasser weg', async () => {
  await press('r'); expect((await api(() => window.__schnittwerk.xf)).gizmo, 'Anfasser fehlt im Drehen-Werkzeug');
  await press('w'); expect(!(await api(() => window.__schnittwerk.xf)).gizmo, 'Anfasser bleibt sichtbar');
});

await step('Passungs-Test: Teile sichtbar', async () => {
  await fresh(); await press('v');
  await page.click('#fitTestBtn'); await page.waitForTimeout(800); await idle();
  const n = await nParts(), vis = await api(() => window.__schnittwerk.visibleParts);
  expect(n > 1 && vis === n, `${vis} von ${n} Teilen sichtbar`);
  return `${n} Teile`;
});

await step('Plattenansicht: keine Überlappung', async () => {
  await page.selectOption('#explodeMode', 'plate'); await page.waitForTimeout(600); await idle();
  const R = await api(() => window.__schnittwerk.plateRects), L = await api(() => window.__schnittwerk.plateLay);
  let bad = 0;
  for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) {
    const a = R[i], c = R[j], d = Math.max(c.min[0] - a.max[0], a.min[0] - c.max[0], c.min[1] - a.max[1], a.min[1] - c.max[1]);
    if (d < L.gap - 0.6) bad++;
  }
  expect(bad === 0, `${bad} Paare zu nah`);
  expect(R.every((r) => Math.abs(r.min[2]) < 0.2), 'nicht alle Teile liegen auf der Platte');
  return `${L.plates} Platte(n)`;
});

await step('Teile-Werkzeug: wählen, verschieben, löschen', async () => {
  await press('h');
  const n0 = await nParts();
  await page.keyboard.press('Control+a'); await page.waitForTimeout(300);
  expect((await page.textContent('#handInfo')).startsWith(`${n0} Teile`), 'Strg+A wählt nicht alle');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await page.keyboard.press('Delete'); await page.waitForTimeout(600); await idle();
  expect((await nParts()) === n0 - 1, 'Entf löscht nicht');
  await page.keyboard.press('Control+z'); await page.waitForTimeout(800); await idle();
  expect((await nParts()) === n0, 'Strg+Z holt nicht zurück');
});

await step('Explosion: Teile zurück an ihren Platz, einzeln und alle', async () => {
  await press('w');
  await page.selectOption('#explodeMode', 'center'); await page.waitForTimeout(300);
  await api(() => { const e = document.getElementById('explode'); e.value = 10; e.dispatchEvent(new Event('input')); }); await page.waitForTimeout(1500);
  await api(() => { const e = document.getElementById('explode'); e.value = 10; e.dispatchEvent(new Event('input')); }); await page.waitForTimeout(300);
  const n = await nParts(); expect(n >= 2, 'zu wenige Teile');
  const before = await api(() => window.__schnittwerk.meshPos);
  expect(await page.isDisabled('#placesReset'), '„Alle zurück“ aktiv, obwohl nichts verschoben ist');
  const drag = async (i, dx, dy) => {
    const xy = await api((i) => window.__schnittwerk.partScreen(i), i);
    await page.keyboard.down('Control'); await page.mouse.move(xy[0], xy[1]); await page.mouse.down();
    await page.mouse.move(xy[0] + dx, xy[1] + dy, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Control'); await page.waitForTimeout(200);
  };
  await drag(0, 40, -30); await drag(1, -40, 30);
  const moved = (await api(() => window.__schnittwerk.meshPos)).filter((q, i) => q && before[i] && q.some((v, k) => Math.abs(v - before[i][k]) > 0.5)).length;
  expect(moved === 2, `${moved} Teile verschoben statt 2`);
  expect(!(await page.isDisabled('#placesReset')), '„Alle zurück“ fehlt nach dem Verschieben');
  const backs = () => page.$$eval('#parts .resetpart', (l) => l.filter((b) => !b.hidden).length);
  expect((await backs()) === 2, `Zurück-Pfeile in der Teileliste: ${await backs()}`);
  await page.click('#parts li.part:nth-child(1) .resetpart'); await page.waitForTimeout(200);
  expect((await backs()) === 1, 'einzelnes Teil nicht zurückgesetzt');
  expect(/Teil zurück/.test(await page.textContent('#placesReset')), 'Knopf zählt nicht mit');
  await page.click('#placesReset'); await page.waitForTimeout(200);
  const same = (a, b) => a.every((q, i) => !q || q.every((v, k) => Math.abs(v - b[i][k]) < 0.05));
  expect(same(await api(() => window.__schnittwerk.meshPos), before), 'Teile nicht an ihrem Platz');
  expect(await page.isDisabled('#placesReset'), '„Alle zurück“ bleibt aktiv');
  await page.keyboard.press('Control+z'); await page.waitForTimeout(400);
  expect((await backs()) === 1, 'Strg+Z holt die Verschiebung nicht zurück');
  await page.keyboard.press('Control+z'); await page.waitForTimeout(400);
  expect((await backs()) === 2, 'zweites Strg+Z holt das einzelne Teil nicht zurück');
  await page.keyboard.press('Control+y'); await page.keyboard.press('Control+y'); await page.waitForTimeout(400);
  expect(same(await api(() => window.__schnittwerk.meshPos), before), 'Strg+Y setzt nicht wieder zurück');
  // exploding away from the centre still takes every part off its cut face
  const ec = await api(() => window.__schnittwerk.explodeCheck());
  expect(!ec.n || ec.min >= 0.65, `Teil gleitet an seiner Schnittfläche entlang (Anteil ${ec.min})`);
  await page.selectOption('#explodeMode', 'axis'); await page.waitForTimeout(300);
  return `${n} Teile, Schnittflächen-Anteil min ${ec.min} (${ec.n})`;
});

await step('Explosion: nach dem Schnitt nur das neue Teil, Pfeil, Zusammen/Auseinander', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) >= 2, 'kein Schnitt');
  expect((await page.$eval('#explodeMode', (e) => e.value)) === 'axis', 'Standardrichtung ist nicht „Entlang der Achse“');
  expect(Number(await page.$eval('#explode', (e) => e.value)) === 0, 'der Regler wurde nach dem Schnitt bewegt');
  const pulls = await api(() => window.__schnittwerk.pulls);
  expect(pulls.filter((v) => v > 0).length === pulls.length - 1, 'nicht genau das größte Teil bleibt stehen: ' + pulls.join(','));
  // keep the arrow inside the view for the drag
  const first = pulls.findIndex((v) => v > 0); await api((i) => window.__schnittwerk.setPull(i, 8), first); await page.waitForTimeout(500);
  let ar = await api(() => window.__schnittwerk.arrows);
  expect(ar.length >= 1, 'kein Pfeil am neuen Teil');
  // dragging along the arrow pulls the part further out, dragging back ends at the assembled place
  const a = ar[0], c = await api((i) => window.__schnittwerk.partScreen(i), a.i);
  const dx = a.dx, dy = a.dy; // direction of the arrow on screen
  const drag = async (from, d) => { await page.mouse.move(from[0], from[1]); await page.mouse.down(); await page.mouse.move(from[0] + dx * d, from[1] + dy * d, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(300); };
  await drag([a.x, a.y], 60);
  ar = await api(() => window.__schnittwerk.arrows);
  const b = ar.find((q) => q.i === a.i);
  expect(b && b.pull > a.pull + 1, `Pfeil zieht das Teil nicht weiter heraus (${a.pull} -> ${b && b.pull})`);
  await drag([b.x, b.y], -600);
  const z = (await api(() => window.__schnittwerk.pulls))[a.i];
  expect(z === 0, 'Zurückziehen endet nicht am Platz: ' + z);
  // together / apart
  const pos0 = await api(() => window.__schnittwerk.meshPos);
  await api((i) => { window.__schnittwerk.setPull(i, 12); }, a.i); await page.waitForTimeout(300);
  expect(!(await page.isDisabled('#explodeToggle')), 'Knopf Zusammen fehlt');
  await page.click('#explodeToggle'); await page.waitForTimeout(300);
  const tog = await api(() => window.__schnittwerk.meshPos);
  expect(tog.every((q) => q.every((v) => Math.abs(v) < 0.05)), 'Zusammen setzt nicht alles an den Platz');
  expect((await api(() => window.__schnittwerk.arrows)).length <= 1, 'In der Zusammen-Ansicht hat mehr als das gewählte Teil einen Pfeil');
  await page.click('#explodeToggle'); await page.waitForTimeout(300);
  const back = await api(() => window.__schnittwerk.meshPos);
  expect(back.some((q) => q.some((v) => Math.abs(v) > 1)), 'Auseinander stellt die Teile nicht wieder her');
  return `Teil ${a.i} bis ${b.pull.toFixed(1)} mm gezogen`;
});

await step('Explosion: Regler greifen, Leiste bleibt stehen', async () => {
  // Pulling the slider the first time must not move the bar: the buttons next to it keep their place (greyed out)
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  const first = (await api(() => window.__schnittwerk.pulls)).findIndex((v) => v > 0);
  await api((i) => window.__schnittwerk.setPull(i, 0), first); await page.waitForTimeout(400);
  // "Apart" stays usable at slider 0 (it pulls the parts apart); only "all back" has nothing to do
  expect(!(await page.isDisabled('#explodeToggle')) && await page.isDisabled('#placesReset'), 'Auseinander ausgegraut oder „Alle zurück“ aktiv, obwohl nichts auseinander ist');
  const rect = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return [r.left, r.width]; });
  const bar = () => page.$eval('.viewtools', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.width]; });
  const b0 = await bar(), [sl, sw] = await rect('#explode');
  const y = await page.$eval('#explode', (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; });
  await page.mouse.move(sl + 8, y); await page.mouse.down();
  await page.mouse.move(sl + sw * 0.6, y, { steps: 8 });
  const v = Number(await page.$eval('#explode', (e) => e.value)), mx = Number(await page.$eval('#explode', (e) => e.max));
  await page.mouse.up();
  const b1 = await bar();
  expect(Math.abs(b1[0] - b0[0]) < 1 && Math.abs(b1[1] - b0[1]) < 1, `Leiste verschiebt sich beim Ziehen: ${b0} -> ${b1}`);
  expect(v > 0 && v <= mx * 0.7, `Regler springt: ${v} von ${mx}`);
  expect(!(await page.isDisabled('#explodeToggle')), 'Zusammen bleibt ausgegraut, obwohl auseinander gezogen');
  return `Regler ${v} von ${mx} mm, Leiste unverändert`;
});

await step('Explosion: Griff immer da und bis in den Sitz zurück, alle Richtungen', async () => {
  // The handle of the selected part exists at distance 0 and after clicking next to it, and every part can be pushed
  // back to its seat and pulled out again, whatever the slider for all parts shows and in every direction mode
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  const pulls0 = await api(() => window.__schnittwerk.pulls), first = pulls0.findIndex((v) => v > 0);
  expect(first >= 0, 'kein neues Teil nach dem Schnitt');
  const slider = async (v) => { await page.$eval('#explode', (e, v) => { e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }, v); await page.waitForTimeout(350); };
  const pos = async (i) => Math.hypot(...(await api(() => window.__schnittwerk.meshPos))[i]);
  const arrowOf = async (i) => (await api(() => window.__schnittwerk.arrows)).find((q) => q.i === i);
  const drag = async (a, d) => { await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(a.x + a.dx * d, a.y + a.dy * d, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(300); };
  // select the new part again from the list
  await page.click(`#parts li.part:nth-child(${first + 1}) .pname`); await page.waitForTimeout(300);
  // distance 0, everything pushed back: the selected part still has its handle
  await slider(0); for (let i = 0; i < pulls0.length; i++) await api((i) => window.__schnittwerk.setPull(i, 0), i); await page.waitForTimeout(400);
  let a = await arrowOf(first);
  expect(a, 'bei Abstand 0 fehlt der Griff am gewählten Teil');
  await drag(a, 50); a = await arrowOf(first);
  expect(a && a.pull > 1, 'bei Abstand 0 lässt sich das Teil nicht herausziehen');
  await drag(a, -600); a = await arrowOf(first);
  expect(a && a.pull === 0 && (await pos(first)) < 0.2, 'Teil kommt bei Abstand 0 nicht in den Sitz zurück');
  // "Done" of the editable cut keeps the handle of the part that was just dragged
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(500); await idle(); }
  expect(await arrowOf(first), 'nach „Fertig“ verschwindet der Griff');
  // a click next to the handle must not take it away
  await page.mouse.click(620, 420); await page.waitForTimeout(300);
  expect(await arrowOf(first), 'Klick neben den Griff lässt ihn verschwinden');
  // every direction mode: with the slider at 10 the part goes all the way back to its seat and out again
  const res = [];
  for (const m of ['axis', 'center']) {
    await page.selectOption('#explodeMode', m); await page.waitForTimeout(500); await idle();
    await slider(10); for (let i = 0; i < pulls0.length; i++) await api((i) => window.__schnittwerk.setPull(i, 0), i); await page.waitForTimeout(400);
    const withArrow = (await api(() => window.__schnittwerk.arrows));
    if (!withArrow.length) { res.push(m + ': kein Griff'); expect(false, `Modus ${m}: kein Griff`); continue; }
    const i = withArrow[0].i; a = await arrowOf(i);
    const p0 = await pos(i); await drag(a, 80); a = await arrowOf(i); const p1 = await pos(i);
    expect(p1 > p0 + 0.5, `Modus ${m}: Teil lässt sich nicht weiter herausziehen (${p0} -> ${p1})`);
    await drag(a, -900); const p2 = await pos(i);
    expect(p2 < 0.3, `Modus ${m}: Teil geht nicht bis in den Sitz zurück (${p2} mm vom Platz)`);
    a = await arrowOf(i); await drag(a, 60);
    expect((await pos(i)) > 0.5, `Modus ${m}: aus dem Sitz lässt es sich nicht wieder ziehen`);
    res.push(`${m} ok`);
  }
  // several parts, then together / apart
  await page.selectOption('#explodeMode', 'axis'); await page.waitForTimeout(400);
  await slider(6); const all = await api(() => window.__schnittwerk.arrows);
  await page.click('#explodeToggle'); await page.waitForTimeout(300);
  expect((await api(() => window.__schnittwerk.arrows)).length <= 1, 'In der Zusammen-Ansicht hat mehr als das gewählte Teil einen Griff');
  await page.click('#explodeToggle'); await page.waitForTimeout(300);
  expect((await api(() => window.__schnittwerk.arrows)).length >= 1, 'nach Auseinander fehlt der Griff');
  return res.join(', ') + `; ${all.length} Griffe`;
});

await step('Explosion: Griff hat Vorrang vor dem Modell dahinter, in jedem Werkzeug', async () => {
  // A click on the handle must hit the handle even when the model stands behind it: no selection change, no hand drag
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  const first = (await api(() => window.__schnittwerk.pulls)).findIndex((v) => v > 0);
  const arrowOf = async () => (await api(() => window.__schnittwerk.arrows)).find((q) => q.i === first);
  const selName = () => page.$eval('#parts li.sel .pn', (e) => e.textContent).catch(() => '');
  const res = [];
  for (const tool of ['h', 'w', 'e']) {
    await press(tool); await page.waitForTimeout(300);
    await page.click(`#parts li.part:nth-child(${first + 1}) .pname`); await page.waitForTimeout(300);
    let found = null, name0 = '';
    for (const rot of [[0, 0], [100, 200], [-100, 200], [0, 150], [150, 100], [-150, 100], [200, -50], [0, 250]]) {
      await page.mouse.move(600, 760); await page.mouse.down(); await page.mouse.move(600 + rot[0] / 2, 760 - Math.abs(rot[1]) / 3 * Math.sign(rot[1] || 1), { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(300);
      const a = await arrowOf(); if (!a) continue;
      const hx = a.x + a.dx * 32, hy = a.y + a.dy * 32;
      if (hx < 560 || hy < 120 || hx > 1250 || hy > 800) continue;
      if (!(await page.evaluate(([x, y]) => document.elementFromPoint(x, y) === document.querySelector('#viewport canvas'), [hx, hy]))) continue; // covered by a panel
      if (await api(([x, y]) => window.__schnittwerk.hitAny(x, y), [hx, hy])) { found = { a, hx, hy }; break; }
    }
    expect(found, `Werkzeug ${tool}: keine Ansicht gefunden, in der das Modell hinter dem Griff steht`);
    const { a, hx, hy } = found, off0 = JSON.stringify(await api(() => window.__schnittwerk.meshPos)); name0 = await selName(); // dragging the view over the model may have changed the selection
    // plain click without dragging: nothing changes
    await page.mouse.click(hx, hy); await page.waitForTimeout(300);
    expect((await selName()) === name0, `Werkzeug ${tool}: Klick auf den Griff wechselt die Auswahl`);
    expect(JSON.stringify(await api(() => window.__schnittwerk.meshPos)) === off0, `Werkzeug ${tool}: Klick auf den Griff verschiebt etwas`);
    // drag moves the part along the handle, not the model behind it (a pull of 30 mm is the cut's own, so compare after dragging out)
    await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx + a.dx * 40, hy + a.dy * 40, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(300);
    const b = await arrowOf();
    expect(b && Math.abs(b.pull - a.pull) > 1, `Werkzeug ${tool}: Ziehen am Griff bewegt das Teil nicht (${a.pull} -> ${b && b.pull})`);
    expect((await selName()) === name0, `Werkzeug ${tool}: Ziehen am Griff wechselt die Auswahl`);
    res.push(tool + ' ok');
  }
  return res.join(', ');
});

await step('Explosion: mit Stummel genau entlang der Steckrichtung, auch schräg', async () => {
  // A part with a stub leaves along the stub axis, tilted or not, without snapping to a main axis: pulling it out
  // along the explosion direction must not run into the wall of its socket
  const res = [];
  for (const cfg of [{ cutTiltF: 0 }, { cutTiltF: 40 }, { cutTiltF: -30 }, { cutTiltS: -45 }]) {
    await fresh(); await press('w');
    await click(await onModel(HEAD));
    await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
    await page.click('[data-cutkind="plane"]');
    await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
    await page.$eval('#cutStubFine', (d) => { d.hidden = false; d.open = true; });
    for (const [id, v] of Object.entries(cfg)) { await page.fill('#' + id, String(v)); await page.press('#' + id, 'Tab'); await page.waitForTimeout(300); }
    await page.waitForTimeout(500); await waitStatus(/Ausgewählt|angepasst/); await idle();
    await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
    expect((await nParts()) === 2, `Teile nach dem Schnitt: ${await nParts()}`);
    // The directions follow the cut faces, which the worker finds in the background after the cut: wait for them
    // within the project's limit for background work instead of reading them at once
    await page.waitForFunction(() => window.__schnittwerk.pullDirs.some((d) => d), null, { timeout: 30000, polling: 100 }).catch(() => {});
    const dirs = await api(() => window.__schnittwerk.pullDirs), i = dirs.findIndex((d) => d), d = dirs[i];
    expect(d, 'keine Richtung für das neue Teil (auch nach 30 s nicht)');
    const free = await api(([i, j, d]) => window.__schnittwerk.slideFree(i, j, d), [i, 1 - i, d]);
    expect(free, `${JSON.stringify(cfg)}: das Teil läuft beim Herausziehen entlang ${d.join(', ')} in die Wand`);
    res.push(`${Object.entries(cfg)[0].join(' ')}° ok`);
  }
  return res.join(', ');
});

await step('Explosion: neuer Schnitt nach „Zusammen“ bewegt nur das neue Teil', async () => {
  // Shown assembled stays assembled: a further cut must neither bring back old pulls nor the slider value nor shift the figure
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  const n1 = await nParts();
  await page.$eval('#explode', (e) => { e.value = '20'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(400);
  await page.click('#explodeToggle'); await page.waitForTimeout(400);
  expect((await page.textContent('#explodeToggle')).trim() === 'Auseinander', 'Zusammen wurde nicht eingeschaltet');
  await click(await onModel(0.55));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  const n2 = await nParts();
  expect(n2 > n1, `zweiter Schnitt hat keine neuen Teile (${n1} -> ${n2})`);
  const pulls = await api(() => window.__schnittwerk.pulls), shown = (await api(() => window.__schnittwerk.parts)).map((p) => p.shown);
  expect(pulls.filter((v) => v > 0).length === n2 - n1, `alte Eigenwege sind zurück: ${pulls.join(', ')}`);
  expect(Number(await page.$eval('#explode', (e) => e.value)) === 0, 'der Regler steht nicht mehr auf 0');
  shown.forEach((s, i) => { if (!(pulls[i] > 0)) expect(s && Math.hypot(...s) < 0.05, `Teil ${i} ist verschoben, obwohl es nicht neu ist: ${s}`); });
  return `${n1} -> ${n2} Teile, ${n2 - n1} neu bewegt, alle anderen an ihrem Platz`;
});

await step('Explosion: Griff zieht ein Teil entlang seiner eigenen Richtung, angehängte Teile gehen mit', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  await click(await onModel(0.55));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  await api(() => { for (let i = 0; i < window.__schnittwerk.pulls.length; i++) window.__schnittwerk.setPull(i, 0); });
  await page.$eval('#explode', (e) => { e.value = '20'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(500);
  const dirs = await api(() => window.__schnittwerk.pullDirs), n = dirs.length;
  let checked = 0, carried = 0;
  for (let i = 0; i < n; i++) {
    if (!dirs[i]) continue;
    const before = await api(() => window.__schnittwerk.meshPos);
    await api((i) => window.__schnittwerk.setPull(i, 10), i); await page.waitForTimeout(250);
    const after = await api(() => window.__schnittwerk.meshPos);
    const want = dirs[i].map((v) => v * 10), mv = (j) => after[j].map((v, k) => v - before[j][k]);
    const own = mv(i);
    expect(own.every((v, k) => Math.abs(v - want[k]) < 0.25), `Teil ${i} läuft nicht entlang seiner eigenen Richtung: ${own} statt ${want.map((v) => v.toFixed(1))}`);
    for (let j = 0; j < n; j++) if (j !== i) { const d = mv(j); if (Math.hypot(...d) > 0.1) { expect(d.every((v, k) => Math.abs(v - want[k]) < 0.25), `Teil ${j} bewegt sich anders als Teil ${i}, an dem es hängt: ${d}`); carried++; } }
    await api((i) => window.__schnittwerk.setPull(i, 0), i); await page.waitForTimeout(150);
    checked++;
  }
  expect(checked >= 1, 'kein Teil mit Griffrichtung');
  return `${n} Teile, ${checked} Griffe geprüft, ${carried} mitgenommene Teile`;
});

await step('Auswahl: Pfeil bei jedem Anwahlweg, auch bei „Zusammen“; Ziehen von dort bewegt nur das Teil mit seinen angehängten', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  await click(await onModel(0.55));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  await api(() => { for (let i = 0; i < window.__schnittwerk.pulls.length; i++) window.__schnittwerk.setPull(i, 0); });
  await page.$eval('#explode', (e) => { e.value = '0'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(400);
  await page.click('#partLabels'); await page.waitForTimeout(500);
  const dirs = await api(() => window.__schnittwerk.pullDirs), n = dirs.length;
  const withDir = dirs.map((d, i) => (d ? i : -1)).filter((i) => i >= 0);
  expect(withDir.length >= 1, 'kein Teil mit Richtung');
  const arrowsOf = async () => (await api(() => window.__schnittwerk.arrows)).map((q) => q.i);
  const labelAtPart = async (i) => (await api(() => window.__schnittwerk.labels)).find((l) => l.i === i);
  const routes = {
    Namensschild: async (i) => { const l = await labelAtPart(i); await page.mouse.click(l.x, l.y); },
    Liste: async (i) => { await (await page.$$('#parts li.part .pname'))[i].click(); },
  };
  let checks = 0;
  for (const tool of ['h', 'w']) {
    await press(tool); await page.waitForTimeout(300);
    for (const [name, pick] of Object.entries(routes)) for (const i of withDir) {
      await page.keyboard.press('Escape'); await page.waitForTimeout(150); await page.keyboard.press('Escape'); await page.waitForTimeout(250);
      expect((await arrowsOf()).length === 0, `Werkzeug ${tool}: Pfeil ohne Auswahl`);
      await pick(i); await page.waitForTimeout(350);
      expect((await arrowsOf()).includes(i), `Werkzeug ${tool}, ${name}: kein Pfeil am gewählten Teil ${i}`);
      checks++;
    }
  }
  // switching directly from one part to another (no deselecting in between): only the new part keeps a handle, also
  // when the first one was pulled out
  for (const tool of ['h', 'w']) {
    await press(tool); await page.waitForTimeout(300);
    for (const [name, pick] of Object.entries(routes)) for (const [a, b] of withDir.flatMap((x) => withDir.filter((y) => y !== x).map((y) => [x, y]))) {
      await pick(a); await page.waitForTimeout(250);
      await api((a) => window.__schnittwerk.setPull(a, 6), a); await page.waitForTimeout(200);
      await pick(b); await page.waitForTimeout(350);
      const now = await arrowsOf();
      expect(now.length === 1 && now[0] === b, `Werkzeug ${tool}, ${name}: nach Wechsel von Teil ${a} zu ${b} zeigt Pfeile ${JSON.stringify(now)}`);
      await api((a) => window.__schnittwerk.setPull(a, 0), a);
      checks++;
    }
  }
  // everything together: the slider shows no distance, a chosen part still has its handle
  await press('h'); await page.waitForTimeout(300);
  await page.$eval('#explode', (e) => { e.value = '12'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(400);
  await page.click('#explodeToggle'); await page.waitForTimeout(500);
  expect(Number(await page.$eval('#explode', (e) => e.value)) === 0, 'bei „Zusammen“ zeigt der Regler noch einen Abstand');
  const i0 = withDir[0];
  await page.keyboard.press('Escape'); await page.waitForTimeout(200); await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await routes.Namensschild(i0); await page.waitForTimeout(350);
  const ar = (await api(() => window.__schnittwerk.arrows)).find((q) => q.i === i0);
  expect(!!ar, 'bei „Zusammen“ kein Pfeil am gewählten Teil');
  const drag = async (from, d) => { await page.mouse.move(from[0], from[1]); await page.mouse.down(); await page.mouse.move(from[0] + ar.dx * d, from[1] + ar.dy * d, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(400); };
  const before = await api(() => window.__schnittwerk.meshPos);
  await drag([ar.x, ar.y], 50);
  const after = await api(() => window.__schnittwerk.meshPos);
  const mv = (j) => after[j].map((v, k) => v - before[j][k]), mine = mv(i0);
  expect(Math.hypot(...mine) > 1, 'das Ziehen aus „Zusammen“ bewegt das Teil nicht');
  let carried = 0;
  for (let j = 0; j < n; j++) if (j !== i0) { const d = mv(j); if (Math.hypot(...d) > 0.05) { expect(d.every((v, k) => Math.abs(v - mine[k]) < 0.3), `Teil ${j} bewegt sich anders als das gezogene Teil ${i0}: ${d}`); carried++; } }
  expect(Number(await page.$eval('#explode', (e) => e.value)) === 0 && (await page.textContent('#explodeToggle')).trim() === 'Zusammen', 'nach dem Ziehen ist der Knopf nicht „Zusammen“ oder der Regler nicht 0');
  await page.click('#explodeToggle'); await page.waitForTimeout(500);
  const home = await api(() => window.__schnittwerk.meshPos);
  expect(home.every((q) => q.every((v) => Math.abs(v) < 0.05)), '„Zusammen“ bringt nicht alles an den Platz');
  if ((await page.getAttribute('#partLabels', 'aria-pressed')) === 'true') await page.click('#partLabels');
  return `${checks} Anwahlwege, ${n} Teile, beim Ziehen aus „Zusammen“ ${carried} Teil(e) mitgenommen`;
});

await step('Explosion: Teil mit nur einer Schnittstelle geht wie bisher', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  await api(() => { for (let i = 0; i < window.__schnittwerk.pulls.length; i++) window.__schnittwerk.setPull(i, 0); });
  await page.$eval('#explode', (e) => { e.value = '20'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(500);
  const d = await api(() => window.__schnittwerk.pullDirs), k = d.findIndex((x) => x);
  expect(k >= 0, 'kein Teil mit Richtung');
  // a single seam: the head comes straight up, exactly the direction of its cut face
  expect(Math.abs(d[k][2]) > 0.95, `Kopf geht nicht senkrecht nach oben: ${JSON.stringify(d[k])}`);
  return `Kopf: ${JSON.stringify(d[k])}`;
});

await step('Explosion: Doppelklick auf den Griff schaltet die Richtung (Seite, vorn, oben, automatisch), je Teil, Strg+Z, im Projekt', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  await click(await onModel(0.55));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  if (await page.isVisible('#recutDone')) { await page.click('#recutDone'); await page.waitForTimeout(400); }
  await api(() => { for (let i = 0; i < window.__schnittwerk.pulls.length; i++) window.__schnittwerk.setPull(i, 0); });
  await page.$eval('#explode', (e) => { e.value = '20'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(400);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  const dirs0 = await api(() => window.__schnittwerk.pullDirs);
  const withDir = dirs0.map((d, i) => (d ? i : -1)).filter((i) => i >= 0);
  expect(withDir.length >= 2, 'weniger als zwei Teile mit Richtung');
  const [A, B] = withDir;
  await press('h'); await page.waitForTimeout(300);
  await (await page.$$('#parts li.part .pname'))[A].click(); await page.waitForTimeout(400);
  const dbl = async () => { const a = (await api(() => window.__schnittwerk.arrows)).find((q) => q.i === A); expect(a, 'kein Griff am gewählten Teil'); await page.mouse.dblclick(a.x, a.y); await page.waitForTimeout(500); };
  const dirOf = async (i) => (await api(() => window.__schnittwerk.pullDirs))[i];
  const axisOf = (d) => { const m = d.map(Math.abs), k = m.indexOf(Math.max(...m)); return { k, pure: m[k] > 0.999 }; };
  const seen = [];
  for (let step = 1; step <= 3; step++) {
    await dbl();
    const d = await dirOf(A), ax = axisOf(d);
    expect(ax.pure && ax.k === step - 1, `Doppelklick ${step}: Richtung ${JSON.stringify(d)} nicht entlang Achse ${'xyz'[step - 1]}`);
    expect(/Richtung von/.test(await status()), 'keine Anzeige der Richtung: ' + await status());
    seen.push((await status()).replace(/^.*Richtung von [^:]*: /, '').split('.')[0]);
    await page.keyboard.press('Escape'); await (await page.$$('#parts li.part .pname'))[A].click(); await page.waitForTimeout(300); // arrow stays reachable after a re-select
  }
  expect(new Set(seen).size === 3, 'Anzeigen unterscheiden sich nicht: ' + seen.join(' | '));
  const dirsB = await api(() => window.__schnittwerk.pullDirs);
  expect(dirsB[B] && dirsB[B].every((x, k) => Math.abs(x - dirs0[B][k]) < 1e-3), 'ein anderes Teil hat seine Richtung geändert');
  // Undo takes the last step back
  await page.keyboard.press('Control+z'); await page.waitForTimeout(500);
  const undone = await dirOf(A);
  expect(axisOf(undone).k === 1 && axisOf(undone).pure, 'Strg+Z holt die vorige Richtung nicht zurück: ' + JSON.stringify(undone));
  await (await page.$$('#parts li.part .pname'))[A].click(); await page.waitForTimeout(300);
  await dbl();
  // Project: save, open again, the direction is kept
  const before = await dirOf(A);
  expect(await api(() => window.__schnittwerk.autosaveNow(true)), 'Zwischenspeichern fehlgeschlagen');
  await api(() => window.__schnittwerk.autosaveLoad()); await waitStatus(/geöffnet/); await idle(); await page.waitForTimeout(800);
  await page.$eval('#explode', (e) => { e.value = '20'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(500);
  const after = await dirOf(A);
  expect(after && after.every((x, k) => Math.abs(x - before[k]) < 1e-3), `Richtung nach dem Öffnen ${JSON.stringify(after)} statt ${JSON.stringify(before)}`);
  await (await page.$$('#parts li.part .pname'))[A].click(); await page.waitForTimeout(300);
  await dbl();
  const auto = await dirOf(A);
  expect(auto.every((x, k) => Math.abs(x - dirs0[A][k]) < 1e-3), `zurück auf automatisch: ${JSON.stringify(auto)} statt ${JSON.stringify(dirs0[A])}`);
  // a second click a few pixels beside the first still counts as a double click
  await (await page.$$('#parts li.part .pname'))[A].click(); await page.waitForTimeout(300);
  const a1 = (await api(() => window.__schnittwerk.arrows)).find((q) => q.i === A), m0 = (await dirOf(A));
  await page.mouse.click(a1.x, a1.y); await page.mouse.click(a1.x + 4, a1.y + 3); await page.waitForTimeout(500);
  const m1 = await dirOf(A);
  expect(m1.some((x, k) => Math.abs(x - m0[k]) > 1e-3), 'Zweiter Klick wenige Pixel daneben schaltet nicht um');
  await page.keyboard.press('Control+z'); await page.waitForTimeout(400);
  // a drag out and back to the same place followed by a press is no double click
  await (await page.$$('#parts li.part .pname'))[A].click(); await page.waitForTimeout(300);
  const a0 = (await api(() => window.__schnittwerk.arrows)).find((q) => q.i === A);
  await api(() => { window.__dblClickMs = 20000; });
  await page.mouse.move(a0.x, a0.y); await page.mouse.down();
  await page.mouse.move(a0.x + a0.dx * 40, a0.y + a0.dy * 40); await page.mouse.move(a0.x, a0.y);
  await page.mouse.up(); await page.mouse.down(); await page.mouse.up(); await page.waitForTimeout(400);
  const kept = await dirOf(A);
  await api(() => { window.__dblClickMs = 0; });
  expect(kept.every((x, k) => Math.abs(x - dirs0[A][k]) < 1e-3), 'Ziehen und Zurückziehen schaltet die Richtung um: ' + JSON.stringify(kept));
  return `Richtungen ${seen.join(' / ')}; im Projekt gespeichert; Strg+Z und zurück auf automatisch geprüft`;
});

await step('Explosion: Zusammen/Auseinander gleiten, Menü nur noch drei Richtungen', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  const modes = await page.$$eval('#explodeMode option', (o) => o.map((e) => e.value));
  expect(modes.join() === 'axis,center,plate', 'Richtungsmenü: ' + modes.join());
  // a pull belongs to the direction it was made in: changing the direction mode drops it
  await api(() => window.__schnittwerk.setPull(0, 12));
  expect((await api(() => window.__schnittwerk.pulls))[0] === 12, 'Eigenweg nicht gesetzt');
  await page.selectOption('#explodeMode', 'center'); await page.waitForTimeout(300);
  expect((await api(() => window.__schnittwerk.pulls)).every((x) => x === 0), 'Eigenwege bleiben nach Richtungswechsel');
  await page.selectOption('#explodeMode', 'axis'); await page.waitForTimeout(300);
  await api(() => { const e = document.getElementById('explode'); e.value = 30; e.dispatchEvent(new Event('input')); }); await page.waitForTimeout(400);
  await page.evaluate(() => { window.__noExplodeAnim = false; });
  const apart = await api(() => window.__schnittwerk.meshPos);
  expect(apart.some((q) => q.some((v) => Math.abs(v) > 1)), 'nichts auseinander');
  // The glide is timed with performance.now; a held clock makes the half-way state independent of the frame rate
  // (a slow machine without a GPU can take longer than the whole glide for one frame)
  await page.evaluate(() => { window.__realNow = performance.now.bind(performance); window.__clock = window.__realNow(); performance.now = () => window.__clock; });
  await page.click('#explodeToggle');
  const mid = await api(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    await frame(); window.__clock += 140; await frame(); await frame();
    const pos = window.__schnittwerk.meshPos;
    performance.now = window.__realNow;
    return pos;
  });
  const norm = (a) => a.reduce((s, q) => s + Math.hypot(...q), 0);
  expect(norm(mid) > 0.5 && norm(mid) < norm(apart) - 0.5, `kein Zwischenstand der Bewegung (${norm(apart).toFixed(1)} -> ${norm(mid).toFixed(1)})`);
  await page.waitForTimeout(700);
  const end = await api(() => window.__schnittwerk.meshPos);
  expect(end.every((q) => q.every((v) => Math.abs(v) < 0.05)), 'Zusammen endet nicht exakt am Platz');
  await page.click('#explodeToggle'); await page.waitForTimeout(800);
  const back = await api(() => window.__schnittwerk.meshPos);
  expect(JSON.stringify(back) === JSON.stringify(apart), 'Auseinander stellt den Ausgangszustand nicht exakt her');
  // "Apart" after "Together" starts clean: no old pulls, and a slider at zero gets a usable distance
  await api(() => window.__schnittwerk.setPull(0, 9));
  await page.click('#explodeToggle'); await page.waitForTimeout(800);
  await api(() => { const e = document.getElementById('explode'); e.value = 0; e.dispatchEvent(new Event('input')); }); await page.waitForTimeout(300);
  await page.click('#explodeToggle'); await page.waitForTimeout(800);
  await page.click('#explodeToggle'); await page.waitForTimeout(800);
  expect((await api(() => window.__schnittwerk.pulls)).every((x) => x === 0), 'Auseinander bringt alte Eigenwege zurück');
  expect(Number(await page.$eval('#explode', (e) => e.value)) >= 3, 'Auseinander bei Regler 0 zeigt nichts');
  // Everything in place at slider 0 (as right after opening a file): the button is active and pulls apart
  await api(() => { const e = document.getElementById('explode'); e.value = 0; e.dispatchEvent(new Event('input')); }); await page.waitForTimeout(300);
  expect(!(await page.$eval('#explodeToggle', (e) => e.disabled)), 'Auseinander bei Regler 0 ausgegraut');
  await page.click('#explodeToggle'); await page.waitForTimeout(800);
  expect(Number(await page.$eval('#explode', (e) => e.value)) >= 3 && norm(await api(() => window.__schnittwerk.meshPos)) > 1, 'Auseinander aus Ruhestellung zieht nicht auseinander');
  await page.evaluate(() => { window.__noExplodeAnim = true; });
  return `Zwischenstand ${norm(mid).toFixed(1)} von ${norm(apart).toFixed(1)}`;
});

await step('Explosion: Teilenamen ein/aus, Klick wählt das Teil', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === 2, 'Kopf nicht abgeschnitten');
  await api(() => { const e = document.getElementById('explode'); e.value = 30; e.dispatchEvent(new Event('input')); }); await page.waitForTimeout(300);
  expect((await page.getAttribute('#partLabels', 'aria-pressed')) === 'false', 'Namen sind anfangs an');
  expect((await api(() => window.__schnittwerk.labels)).length === 0, 'Namen sichtbar, obwohl aus');
  await page.click('#partLabels'); await page.waitForTimeout(300);
  const L = await api(() => window.__schnittwerk.labels);
  expect(L.length === 2 && L.every((l) => l.box), 'nicht beide Teile beschriftet: ' + JSON.stringify(L.map((l) => l.name)));
  const [a, b] = L.map((l) => l.box);
  expect(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), 'Namen überdecken sich');
  const names = await page.$$eval('#parts li .pn', (e) => e.map((x) => x.textContent));
  expect(L.every((l) => l.name === names[l.i]), 'Name passt nicht zur Teileliste');
  // a click on the label of the other part selects it
  const sel0 = await api(() => window.__schnittwerk.selected), other = L.find((l) => l.i !== sel0);
  await click([other.box.x + other.box.w / 2, other.box.y + other.box.h / 2]);
  expect((await api(() => window.__schnittwerk.selected)) === other.i, 'Klick auf den Namen wählt das Teil nicht aus');
  expect(await page.$eval(`#parts li:nth-child(${other.i + 1})`, (e) => e.classList.contains('sel')), 'Teil in der Liste nicht hervorgehoben');
  expect(Number(await page.$eval('#explode', (e) => e.value)) === 30, 'Klick auf den Namen verändert die Explosion');
  const ms = await api(() => window.__schnittwerk.labelLayoutTime());
  await page.click('#partLabels'); await page.waitForTimeout(300);
  expect((await api(() => window.__schnittwerk.labels)).length === 0, 'Namen bleiben nach dem Ausschalten');
  return `${L.map((l) => l.name).join(', ')}, Layout ${ms.toFixed(2)} ms`;
});

await step('Auswahl: ohne Wahl kein Griff und keine Hervorhebung, Esc wählt ab', async () => {
  await fresh(); await press('w');
  const nArrows = async () => (await api(() => window.__schnittwerk.arrows)).length;
  const nSel = async () => page.$$eval('#parts li.part.sel', (l) => l.length);
  expect((await nArrows()) === 0 && (await nSel()) === 0, 'frisch geladen: Griff oder Hervorhebung ohne Auswahl');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nSel()) >= 1, 'nach dem Schnitt ist das neue Teil nicht gewählt');
  expect((await nArrows()) >= 1, 'nach dem Schnitt fehlt der Griff am neuen Teil');
  // pushed back to its start position (before "Fertig"), the part the cut pulled out keeps its handle
  const outIdx = await api(() => window.__schnittwerk.pulls.map((v, i) => (v > 0 ? i : -1)).filter((i) => i >= 0));
  await api(() => { for (let i = 0; i < window.__schnittwerk.pulls.length; i++) window.__schnittwerk.setPull(i, 0); }); await page.waitForTimeout(400);
  const arrIdx = (await api(() => window.__schnittwerk.arrows)).map((q) => q.i);
  expect(outIdx.length >= 1 && outIdx.every((i) => arrIdx.includes(i)), `Griff des herausgezogenen Teils verschwindet bei Weg 0 (herausgezogen ${outIdx}, Griffe ${arrIdx})`);
  // a chosen part that can leave in a direction has a handle even at distance 0 (the base has none)
  const names = await page.$$('#parts li.part .pname'); let got = 0;
  for (const nm of names) { await nm.click(); await page.waitForTimeout(300); if ((await nArrows()) >= 1) { got = 1; break; } }
  expect(got === 1, 'kein gewähltes Teil bekommt einen Griff');
  const parts0 = await page.$$eval('#parts li.part', (l) => l.length);
  // the first Esc ends the still editable cut, the second takes the choice back
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  expect(await api(() => window.__schnittwerk.picked), 'das erste Esc darf die Wahl nicht aufheben (beendet den Schnitt)');
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  expect((await nSel()) === 0, 'Esc wählt nicht ab (Liste)');
  expect((await nArrows()) === 0, 'Esc blendet den Griff nicht aus');
  await page.keyboard.press('Delete'); await page.waitForTimeout(400);
  expect((await page.$$eval('#parts li.part', (l) => l.length)) === parts0, 'Entf löscht ein Teil ohne Auswahl');
  await page.$eval('#parts li.part .pname', (e) => e.click()); await page.waitForTimeout(400);
  expect((await nSel()) === 1, 'Klick auf den Namen wählt nicht');
  return `${parts0} Teile, Griffe nach Wahl ${await nArrows()}`;
});

await step('Plattenansicht: zu große Teile, Verschieben mit Strg', async () => {
  // Parts larger than the bed must not reach into the neighbouring plates, and parts moved by hand in the plate
  // view must stay on the plate (no height offset)
  await page.selectOption('#explodeMode', 'plate'); await page.waitForTimeout(400); await idle();
  const setBed = (v) => api((v) => { for (const id of ['bvx', 'bvy']) { const e = document.getElementById(id); e.value = String(v); e.dispatchEvent(new Event('change')); } }, v);
  await setBed(40); await page.waitForTimeout(600); await idle();
  const check = async () => {
    const R = (await api(() => window.__schnittwerk.plateRects)).filter(Boolean);
    let bad = 0;
    for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) {
      const a = R[i], c = R[j];
      if (a.min[0] < c.max[0] - 0.5 && c.min[0] < a.max[0] - 0.5 && a.min[1] < c.max[1] - 0.5 && c.min[1] < a.max[1] - 0.5) bad++;
    }
    expect(bad === 0, `${bad} Teile-Paare überlappen`);
    expect(R.every((r) => Math.abs(r.min[2]) < 0.2), 'nicht alle Teile liegen auf der Platte: ' + R.filter((r) => Math.abs(r.min[2]) >= 0.2).map((r) => r.n + ' ' + r.min[2]).join(', '));
    return R.length;
  };
  const n = await check();
  expect(/größer als die Druckplatte/.test(await status()), 'kein Hinweis auf zu große Teile');
  // Ctrl + drag a part upwards on the screen: on the plate it may only move horizontally
  const xy = await api(() => window.__schnittwerk.partScreen(0));
  await page.keyboard.down('Control'); await page.mouse.move(xy[0], xy[1]); await page.mouse.down();
  await page.mouse.move(xy[0] + 10, xy[1] - 60, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Control');
  await page.waitForTimeout(300);
  const z = (await api(() => window.__schnittwerk.plateRects))[0].min[2];
  expect(Math.abs(z) < 0.2, `verschobenes Teil schwebt ${z} mm`);
  await page.selectOption('#printer', 'Bambu Lab P2S'); await idle();
  return `${n} Teile, kein Überlappen`;
});

await step('Druckerprofil: Bauraum wechseln', async () => {
  await fresh();
  const chip = () => page.$eval('#parts li.part .chip, #parts li.part [class*=chip]', (e) => e.textContent.trim().toLowerCase());
  await page.selectOption('#printer', 'Bambu Lab A1 mini'); await idle();
  const small = await chip(), bv = await page.$$eval('#bvx, #bvy, #bvz', (l) => l.map((e) => +e.value));
  expect(bv.join() === '180,180,180', `Bauraum ${bv} statt 180³`);
  expect(small !== 'passt', 'Figur (187 mm hoch) passt angeblich in 180 mm');
  await page.selectOption('#printer', 'Bambu Lab P2S'); await idle();
  expect((await chip()) === 'passt', 'Figur passt nicht in 256³');
  await api(() => { const e = document.getElementById('bvz'); e.value = '200'; e.dispatchEvent(new Event('change')); }); await idle();
  expect((await page.inputValue('#printer')) === '', 'eigene Maße nicht erkannt');
  await page.selectOption('#printer', 'Bambu Lab P2S'); await idle();
  return `A1 mini: ${small}`;
});

await step('Aufteilen: eigenes Verbinder-Feld', async () => {
  // the automatic split takes its connectors from its own field, not from the cutting tools
  await fresh();
  await page.selectOption('#printer', 'Bambu Lab A1 mini'); await idle();
  await api(() => { document.getElementById('chopBox').open = true; });
  await page.selectOption('#chopConn', 'dowel');
  await page.click('#autoSplit');
  await page.waitForFunction(() => !document.getElementById('chopActs').hidden || /keine Aufteilung/.test(document.getElementById('status').textContent), null, { timeout: 180000 }); await idle();
  expect(!(await page.isHidden('#chopActs')), 'kein Vorschlag: ' + (await status()).slice(0, 100));
  await page.click('#chopApply'); await waitStatus(/In \d+ Teile zerlegt/, 240000); await idle();
  const st = await status();
  expect((await nParts()) >= 2, `Teile: ${await nParts()}`);
  await page.selectOption('#chopConn', 'none');
  await page.selectOption('#printer', 'Bambu Lab P2S'); await idle();
  return st.slice(0, 110);
});

await step('Einstellungen: Rubriken, Material, Drucker, Teileliste', async () => {
  await fresh();
  await api(() => { try { localStorage.removeItem('schnittwerk.passung'); } catch { /* storage unavailable */ } });
  await fresh();
  // Parts list shows weight, length and print time without hovering
  const sum = await page.$$eval('#partSum b', (l) => l.map((e) => e.textContent));
  expect(!(await page.$eval('#partSum', (e) => e.hidden)) && /g$/.test(sum[0]) && /m$/.test(sum[1]) && /(min|h)/.test(sum[2]), 'Summe Gewicht/Länge/Zeit fehlt: ' + sum.join(' | '));
  const est = await page.$eval('#parts li.part .pest', (e) => e.textContent);
  expect(/g/.test(est) && /(min|h)/.test(est), 'Gewicht/Zeit je Teil fehlt: ' + est);
  // Ctrl+, opens the window; every section shows its own page and nothing sticks out sideways
  await page.keyboard.press('Control+,');
  expect(await page.$eval('#settingsDlg', (d) => d.open), 'Strg+, öffnet die Einstellungen nicht');
  for (const k of ['printer', 'material', 'import', 'look', 'about']) {
    await page.click('#setTab_' + k);
    const r = await api((k) => { const vis = [...document.querySelectorAll('.set-page')].filter((s) => !s.hidden).map((s) => s.dataset.page); const m = document.querySelector('.set-main'); return { vis, wide: m.scrollWidth > m.clientWidth + 1 }; }, k);
    expect(r.vis.length === 1 && r.vis[0] === k, `Rubrik ${k}: sichtbar ${r.vis}`);
    expect(!r.wide, `Rubrik ${k} ist breiter als das Fenster`);
  }
  // Printer in the settings and in the right panel stay the same
  await page.click('#setTab_printer');
  await page.selectOption('#setPrinter', 'Bambu Lab A1 mini'); await idle();
  expect((await page.inputValue('#printer')) === 'Bambu Lab A1 mini' && (await page.inputValue('#bvx')) === '180', 'Druckerwahl im Fenster nicht übernommen');
  await page.selectOption('#setPrinter', 'Bambu Lab P2S'); await idle();
  // Material: showing PETG does not activate it, editing it changes only PETG
  await page.click('#setTab_material');
  await page.fill('#setMatFind', 'petg');
  const found = await page.$$eval('#setMatList [data-mat]', (l) => l.map((e) => e.dataset.mat));
  expect(found.length >= 1 && found.every((n) => /petg/i.test(n)), 'Suche liefert: ' + found.join(', '));
  await page.click('#setMatList [data-mat="PETG"]');
  expect((await page.inputValue('#matTop')) === 'PLA', 'Anzeigen von PETG hat das Material gewechselt');
  await page.fill('#setTol_peg', '0.4'); await page.press('#setTol_peg', 'Tab');
  const tol = await api(() => JSON.parse(localStorage.getItem('schnittwerk.passung')));
  expect(tol.current === 'PLA' && tol.profiles.PETG && tol.profiles.PETG.peg === 0.4, 'Toleranz für PETG nicht gespeichert');
  await page.click('#setMatUse'); await idle();
  expect((await page.inputValue('#matTop')) === 'PETG', 'Als aktiv wählen wirkt nicht');
  // Density feeds the weight in the parts list
  const g0 = await page.textContent('#sumG');
  await page.fill('#setDensity', '2.5'); await page.press('#setDensity', 'Tab');
  const g1 = await page.textContent('#sumG');
  expect(g0 !== g1 && parseFloat(g1) > parseFloat(g0), `Dichte ändert das Gewicht nicht (${g0} → ${g1})`);
  await page.click('#setMatReset');
  // New material is created from the shown one and becomes active
  await page.fill('#setMatFind', '');
  await page.click('#setMatAdd'); await page.fill('#setMatName', 'Testmaterial'); await page.press('#setMatName', 'Enter');
  expect((await page.inputValue('#matTop')) === 'Testmaterial', 'neues Material nicht aktiv');
  await page.click('#setMatDel');
  expect((await page.inputValue('#matTop')) === 'PLA', 'Löschen setzt nicht auf PLA zurück');
  // Light and dark theme
  await page.click('#setTab_look'); await page.click('#setTheme [data-theme=light]');
  expect(await api(() => document.documentElement.dataset.theme === 'light'), 'helles Farbschema nicht aktiv');
  await page.click('#setTheme [data-theme=dark]');
  await page.keyboard.press('Escape');
  expect(!(await page.$eval('#settingsDlg', (d) => d.open)), 'Esc schließt die Einstellungen nicht');
  await api(() => { try { localStorage.removeItem('schnittwerk.passung'); } catch { /* storage unavailable */ } });
  return 'Rubriken, Suche, Material ohne Aktivieren bearbeitet, Dichte → Gewicht';
});

await step('Oberfläche: Felder ohne Scrollen, Menüs, Hilfe', async () => {
  await fresh();
  const over = [];
  for (const k of ['h', 'w', 'b', 'l', 'p', 'n', 'e', 'k', 'v', 'r', 'f', 'g', 'm']) {
    await press(k);
    const h = await api(() => { const a = document.querySelector('aside.tool'), pad = document.getElementById('toolPad'); return [a.scrollHeight - pad.offsetHeight, a.clientHeight]; });
    if (h[0] > h[1] + 1) over.push(`${k}: ${h[0]} > ${h[1]} px`);
  }
  expect(!over.length, 'Werkzeug-Feld höher als das Fenster: ' + over.join(', '));
  await press('w');
  await page.click('#helpBtn');
  expect((await page.$$eval('#helpPop p', (l) => l.length)) > 0, 'Hilfe zeigt nichts');
  await page.click('#moreBtn');
  expect(await page.isVisible('#moreMenu [data-tool=text]'), 'Menü „Mehr“ öffnet nicht');
  await page.click('#moreMenu [data-tool=build]'); await idle();
  expect(await page.isVisible('#primAdd') && !(await page.isVisible('#xfFace')), 'Grundkörper-Werkzeug zeigt falsche Teile');
  await page.click('[data-menu=openMenu]');
  expect(await page.isVisible('#demo'), 'Öffnen-Menü öffnet nicht');
  await page.keyboard.press('Escape');
  expect(!(await page.isVisible('#demo')), 'Menü schließt nicht mit Esc');
});

await step('Oberfläche: Strg+A markiert keinen Text, Felder schon', async () => {
  await fresh();
  await press('w');
  await page.mouse.click(5, 300); await page.waitForTimeout(200);
  await page.keyboard.press('Control+a'); await page.waitForTimeout(200);
  expect((await api(() => String(window.getSelection()))) === '', 'Strg+A markiert Oberflächentext');
  await page.mouse.move(40, 120); await page.mouse.down(); await page.mouse.move(1400, 600, { steps: 8 }); await page.mouse.up();
  expect((await api(() => String(window.getSelection()))) === '', 'Ziehen markiert Oberflächentext');
  await api(() => { const r = document.createRange(); r.selectNodeContents(document.body); getSelection().addRange(r); });
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  expect((await api(() => String(window.getSelection()))) === '', 'Esc hebt eine Markierung nicht auf');
  const f = await page.$('#targetH'), v0 = await f.inputValue();
  await f.click(); await page.keyboard.press('Control+a'); await page.keyboard.type('123');
  const v1 = await f.inputValue();
  await f.fill(v0); await f.dispatchEvent('change');
  expect(v1 === '123', 'Strg+A im Zahlenfeld markiert nicht den ganzen Wert');
});

await step('3MF: mehrere Teile alle auf z = 0', async () => {
  // a ball loaded with a reduced working mesh and cut once: the lower half rests on its round underside, whose
  // lowest point differs between working mesh and original. Slicers merge parts whose lowest points differ into
  // one object, which then cannot be spread onto plates
  await page.goto(HTML); await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await api(() => { const f = document.getElementById('maxTri'); f.value = '40000'; f.dispatchEvent(new Event('change')); });
  await page.setInputFiles('#file', { name: 'ball.stl', mimeType: 'model/stl', buffer: bumpySphereStl() }); await waitStatus(/ball\.stl geladen/, 240000); await idle();
  await press('e'); await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('[data-menu=saveMenu]').then(() => page.click('#export3mf'))]);
  const fs = await import('node:fs'); const { unzipSync } = await import('three/examples/jsm/libs/fflate.module.js');
  const model = new TextDecoder().decode(unzipSync(new Uint8Array(fs.readFileSync(await dl.path())))['3D/3dmodel.model']);
  const lows = model.split('<object ').slice(1).map((o) => { let m = Infinity; for (const x of o.matchAll(/ z="([^"]+)"/g)) m = Math.min(m, +x[1]); return m; });
  expect(lows.length >= 2 && lows.every((z) => z === 0), 'Teile liegen im 3MF nicht alle auf z = 0: ' + lows.slice(0, 6).join(', '));
  await waitStatus(/Gespeichert/);
  const st = await status();
  expect(!/Platten\)/.test(st) || /Alle Objekte anordnen/.test(st), 'Hinweis auf „Alle Objekte anordnen“ fehlt: ' + st.slice(0, 120));
  await api(() => { const f = document.getElementById('maxTri'); f.value = '400000'; f.dispatchEvent(new Event('change')); });
  return `${lows.length} Objekte auf z = 0`;
});

await step('3MF speichern', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('[data-menu=saveMenu]').then(() => page.click('#export3mf'))]);
  // every part must rest exactly on z = 0, otherwise slicers merge all parts into one multi-part object
  const fs = await import('node:fs'); const { unzipSync } = await import('three/examples/jsm/libs/fflate.module.js');
  const model = new TextDecoder().decode(unzipSync(new Uint8Array(fs.readFileSync(await dl.path())))['3D/3dmodel.model']);
  const lows = model.split('<object ').slice(1).map((o) => { let m = Infinity; for (const x of o.matchAll(/ z="([^"]+)"/g)) m = Math.min(m, +x[1]); return m; });
  expect(lows.length >= 1 && lows.every((z) => z === 0), 'Teile liegen im 3MF nicht alle auf z = 0: ' + lows.slice(0, 6).join(', '));
  return `${dl.suggestedFilename()}, ${lows.length} Objekte auf z = 0`;
});

// 3MF built here: two cubes as separate objects with names and colours (and a third, unnamed one without colour)
function threeMFWith(objs) {
  const V = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
  const T = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const mesh = (ox, oz) => `<mesh><vertices>${V.map((p) => `<vertex x="${p[0] + ox}" y="${p[1]}" z="${p[2] + oz}"/>`).join('')}</vertices><triangles>${T.map((v) => `<triangle v1="${v[0]}" v2="${v[1]}" v3="${v[2]}"/>`).join('')}</triangles></mesh>`;
  const mats = objs.filter((o) => o.color);
  const res = (mats.length ? `<basematerials id="1">${mats.map((o) => `<base name="${o.name || 'm'}" displaycolor="${o.color}FF"/>`).join('')}</basematerials>` : '')
    + objs.map((o, i) => `<object id="${i + 2}"${o.name ? ` name="${o.name}"` : ''} type="model"${o.color ? ` pid="1" pindex="${mats.indexOf(o)}"` : ''}>${mesh(o.x, 0)}</object>`).join('');
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${res}</resources><build>${objs.map((o, i) => `<item objectid="${i + 2}"/>`).join('')}</build></model>`;
  const enc = (x) => new TextEncoder().encode(x);
  return zipSyncFn({ '[Content_Types].xml': enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'), '_rels/.rels': enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'), '3D/3dmodel.model': enc(model) });
}
const { zipSync: zipSyncFn } = await import('three/examples/jsm/libs/fflate.module.js');
const open3mf = async (name, objs) => { await page.setInputFiles('#file', { name, mimeType: 'model/3mf', buffer: Buffer.from(threeMFWith(objs)) }); };
const three = [{ name: 'Kopf', color: '#FF0000', x: 0 }, { name: 'Körper', color: '#00FF00', x: 30 }, { x: 60 }];

await step('3MF öffnen: Abfrage, geteilt mit Namen und Farbe', async () => {
  await page.goto(HTML); await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await api(() => localStorage.removeItem('schnittwerk.import3mf'));
  await open3mf('drei.3mf', three);
  await page.waitForSelector('#importDlg[open]', { timeout: 30000 });
  const title = await page.textContent('#importTitle');
  expect(/3 Teile/.test(title), 'Titel der Abfrage nennt die Anzahl nicht: ' + title);
  expect(await page.isChecked('#importDlg input[value=split]'), 'Geteilt ist nicht vorausgewählt');
  await page.click('#importOk'); await waitStatus(/geladen: 3 Teile/); await idle();
  const parts = await api(() => window.__schnittwerk.partNames);
  expect(parts.length === 3, 'Anzahl Teile: ' + parts.length);
  expect(parts[0][0] === 'Kopf' && parts[1][0] === 'Körper', 'Namen: ' + parts.map((p) => p[0]).join(', '));
  expect(parts[0][1] === 0xff0000 && parts[1][1] === 0x00ff00, 'Farben: ' + parts.map((p) => p[1].toString(16)).join(', '));
  expect(/^Teil \d$/.test(parts[2][0]), 'Teil ohne Namen heißt nicht „Teil n“: ' + parts[2][0]);
  expect(parts.every((p) => Math.abs(p[2] - 1000) < 1), 'Volumen: ' + parts.map((p) => p[2]).join(', '));
  return '3 Teile: ' + parts.map((p) => p[0]).join(', ');
});

await step('3MF öffnen: als ein Modell', async () => {
  await open3mf('drei.3mf', three);
  await page.waitForSelector('#importDlg[open]', { timeout: 30000 });
  await page.check('#importDlg input[value=whole]'); await page.click('#importOk'); await waitStatus(/drei\.3mf geladen/); await idle();
  const parts = await api(() => window.__schnittwerk.partNames);
  expect(parts.length === 1, 'als ein Modell: ' + parts.length + ' Teile');
  expect(Math.abs(parts[0][2] - 3000) < 1, 'Volumen: ' + parts[0][2]);
  return '1 Teil, 3000 mm³';
});

await step('3MF öffnen: abbrechen, merken, einzelnes Objekt', async () => {
  const before = await api(() => window.__schnittwerk.partNames.length);
  await open3mf('drei.3mf', three);
  await page.waitForSelector('#importDlg[open]'); await page.click('#importCancel'); await idle();
  expect(/abgebrochen/.test(await status()), 'Hinweis „abgebrochen“ fehlt');
  expect((await api(() => window.__schnittwerk.partNames.length)) === before, 'Abbrechen hat das Modell verändert');
  // remember: no question the next time, setting shows the choice
  await open3mf('drei.3mf', three);
  await page.waitForSelector('#importDlg[open]'); await page.check('#importRemember'); await page.click('#importOk'); await waitStatus(/geladen: 3 Teile/); await idle();
  expect((await api(() => document.getElementById('import3mf').value)) === 'split', 'Wahl nicht in den Einstellungen');
  await open3mf('drei.3mf', three); await waitStatus(/geladen: 3 Teile/); await idle();
  expect(!(await page.isVisible('#importDlg')), 'Abfrage kam trotz gemerkter Wahl');
  expect(/Gemerkte Wahl: geteilt/.test(await status()), 'Statuszeile nennt die gemerkte Wahl nicht: ' + (await status()).slice(0, 160));
  // one object: no question
  await open3mf('eins.3mf', [{ name: 'Allein', color: '#0000FF', x: 0 }]); await waitStatus(/eins\.3mf geladen/); await idle();
  expect(!(await page.isVisible('#importDlg')), 'Abfrage bei einem einzigen Objekt');
  expect((await api(() => window.__schnittwerk.partNames.length)) === 1, 'ein Objekt ergibt nicht ein Teil');
  await api(() => localStorage.removeItem('schnittwerk.import3mf'));
  return 'abbrechen, merken, ein Objekt ohne Abfrage';
});

// Files laid out like those of Bambu Studio / OrcaSlicer (parts in sub-models, names and extruders in
// Metadata/model_settings.config) and PrusaSlicer (one mesh, volumes as triangle ranges in Slic3r_PE_model.config)
const cubeXml = (ox) => { const V = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]], T = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]; return { v: V.map((p) => `<vertex x="${p[0] + ox}" y="${p[1]}" z="${p[2]}"/>`).join(''), t: T.map((q) => `<triangle v1="${q[0]}" v2="${q[1]}" v3="${q[2]}"/>`) }; };
const zipFiles = (files) => { const enc = (x) => new TextEncoder().encode(x); const o = { '[Content_Types].xml': enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'), '_rels/.rels': enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') }; for (const [k, v] of Object.entries(files)) o[k] = enc(v); return Buffer.from(zipSyncFn(o)); };
const NS = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"';
function bambuLike() {
  // two objects, each a body plus a modifier cube; names and extruders only in model_settings.config
  const sub = `<?xml version="1.0"?><model unit="millimeter" ${NS}><resources>${[0, 1, 2, 3].map((i) => { const c = cubeXml(i * 30); return `<object id="${i + 1}" type="${i % 2 ? 'other' : 'model'}"><mesh><vertices>${c.v}</vertices><triangles>${c.t.join('')}</triangles></mesh></object>`; }).join('')}</resources><build/></model>`;
  const root = `<?xml version="1.0"?><model unit="millimeter" ${NS}><resources><object id="10" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1"/><component p:path="/3D/Objects/object_1.model" objectid="2"/></components></object><object id="11" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="3"/><component p:path="/3D/Objects/object_1.model" objectid="4"/></components></object></resources><build><item objectid="10"/><item objectid="11"/></build></model>`;
  const ms = `<?xml version="1.0"?><config><object id="10"><metadata key="name" value="Rumpf"/><metadata key="extruder" value="1"/><part id="1" subtype="normal_part"><metadata key="name" value="Rumpf"/></part><part id="2" subtype="modifier_part"><metadata key="name" value="Mod"/></part></object><object id="11"><metadata key="name" value="Arm"/><metadata key="extruder" value="2"/><part id="1" subtype="normal_part"/><part id="2" subtype="negative_part"/></object></config>`;
  return zipFiles({ '3D/3dmodel.model': root, '3D/Objects/object_1.model': sub, 'Metadata/model_settings.config': ms, 'Metadata/project_settings.config': JSON.stringify({ filament_colour: ['#FF0000', '#0000FF'] }) });
}
function prusaLike(colours = true) {
  // two objects, each one mesh of two cubes (12 + 12 triangles): a part and a negative volume
  const obj = (id, ox) => { const a = cubeXml(ox), b = cubeXml(ox + 5); return `<object id="${id}" type="model"><mesh><vertices>${a.v}${b.v}</vertices><triangles>${a.t.join('')}${b.t.map((x) => x.replace(/v(\d)="(\d+)"/g, (m, k, n) => `v${k}="${+n + 8}"`)).join('')}</triangles></mesh></object>`; };
  const model = `<?xml version="1.0"?><model unit="millimeter" ${NS}><resources>${obj(1, 0)}${obj(2, 40)}</resources><build><item objectid="1"/><item objectid="2"/></build></model>`;
  const vol = (a, b, type) => `<volume firstid="${a}" lastid="${b}"><metadata type="volume" key="name" value="v"/><metadata type="volume" key="volume_type" value="${type}"/></volume>`;
  const cfg = `<?xml version="1.0"?><config><object id="1"><metadata type="object" key="name" value="Kasten"/><metadata type="object" key="extruder" value="3"/>${vol(0, 11, 'ModelPart')}${vol(12, 23, 'NegativeVolume')}</object><object id="2"><metadata type="object" key="name" value="Deckel"/><metadata type="object" key="extruder" value="2"/>${vol(0, 11, 'ModelPart')}${vol(12, 23, 'ParameterModifier')}</object></config>`;
  return zipFiles({ '3D/3dmodel.model': model, 'Metadata/Slic3r_PE_model.config': cfg, ...(colours ? { 'Metadata/Slic3r_PE.config': '; extruder_colour = ;#00FF00;\n; filament_colour = #111111;#222222;#336699\n' } : {}) });
}
const openBuf = async (name, buf) => { await page.setInputFiles('#file', { name, mimeType: 'model/3mf', buffer: buf }); };
const slicerCase = async (name, buf, wantNames, wantColours, wantVols, helpers) => {
  await page.goto(HTML); await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await api(() => localStorage.setItem('schnittwerk.import3mf', 'split'));
  await page.goto(HTML); await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await openBuf(name, buf); await waitStatus(/geladen/); await idle();
  const parts = await api(() => window.__schnittwerk.partNames), st = await status();
  expect(parts.length === 2, 'Teile: ' + parts.length);
  expect(parts.map((q) => q[0]).join() === wantNames.join(), 'Namen: ' + parts.map((q) => q[0]).join());
  expect(parts.every((q, i) => Math.abs(q[2] - wantVols[i]) < 1), 'Volumen: ' + parts.map((q) => q[2]).join() + ' statt ' + wantVols.join());
  if (wantColours) expect(parts.map((q) => q[1]).join() === wantColours.join(), 'Farben: ' + parts.map((q) => q[1].toString(16)).join());
  expect(helpers ? /Hilfskörper/.test(st) : !/Hilfskörper/.test(st), 'Hinweis auf Hilfskörper: ' + st.slice(0, 160));
  await api(() => localStorage.removeItem('schnittwerk.import3mf'));
  return st;
};
await step('3MF Bambu-Aufbau: Namen, Extruderfarben, Modifikator weg', async () => {
  const st = await slicerCase('bambu.3mf', bambuLike(), ['Rumpf', 'Arm'], [0xff0000, 0x0000ff], [1000, 1000], true);
  expect(/mit Namen und Farben/.test(st), 'Meldung: ' + st.slice(0, 140));
  return '2 Teile, Modifikator und Negativkörper nicht dabei';
});
await step('3MF PrusaSlicer-Aufbau: Negativkörper weg, Extruderfarben', async () => {
  const st = await slicerCase('prusa.3mf', prusaLike(), ['Kasten', 'Deckel'], [0x336699, 0x00ff00], [1000, 1000], true);
  expect(/mit Namen und Farben/.test(st), 'Meldung: ' + st.slice(0, 140));
  return 'Negativvolumen und Modifikator nicht dabei, Farbe aus Extruder 3 und 2';
});
await step('3MF ohne Farbangaben: Meldung sagt es ehrlich', async () => {
  const st = await slicerCase('prusa-ohne.3mf', prusaLike(false), ['Kasten', 'Deckel'], null, [1000, 1000], true);
  expect(/ohne Farben/.test(st) && !/mit Namen und Farben/.test(st), 'Meldung behauptet Farben: ' + st.slice(0, 160));
  return 'Meldung: ohne Farben';
});

await step('3MF mit Pfad am Build-Eintrag (Production-Erweiterung)', async () => {
  const c = cubeXml(0);
  const sub = `<?xml version="1.0"?><model unit="millimeter" ${NS}><resources>${[1, 2].map((i) => `<object id="${i}" type="model"><mesh><vertices>${c.v}</vertices><triangles>${c.t.join('')}</triangles></mesh></object>`).join('')}</resources><build/></model>`;
  const root = `<?xml version="1.0"?><model unit="millimeter" ${NS}><resources/><build><item objectid="1" p:path="/3D/Objects/sub.model" transform="1 0 0 0 1 0 0 0 1 0 0 0"/><item objectid="2" p:path="/3D/Objects/sub.model" transform="1 0 0 0 1 0 0 0 1 30 0 0"/></build></model>`;
  await page.goto(HTML); await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await api(() => localStorage.setItem('schnittwerk.import3mf', 'split'));
  await page.goto(HTML); await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await openBuf('prod.3mf', zipFiles({ '3D/3dmodel.model': root, '3D/Objects/sub.model': sub })); await waitStatus(/geladen/); await idle();
  const parts = await api(() => window.__schnittwerk.partNames);
  expect(parts.length === 2 && parts.every((q) => Math.abs(q[2] - 1000) < 1), 'Teile: ' + JSON.stringify(parts));
  await api(() => localStorage.removeItem('schnittwerk.import3mf'));
  return '2 Teile über p:path am Eintrag';
});

await step('Neues Modell öffnen beendet „Schnitt bearbeiten“', async () => {
  // the card of an editable cut must not stay on screen when another model replaces the cut one
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 });
  await page.click('[data-cutkind="plane"]');
  await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab');
  await page.waitForTimeout(400); await waitStatus(/Ausgewählt|Stummel angepasst/); await idle();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect(await page.isVisible('#recutBar'), 'Karte „Schnitt bearbeiten“ nicht sichtbar (Vorbedingung)');
  await api(() => localStorage.setItem('schnittwerk.import3mf', 'whole')); await api(() => { document.getElementById('import3mf').value = 'whole'; });
  await openBuf('zwei.3mf', zipFiles({ '3D/3dmodel.model': `<?xml version="1.0"?><model unit="millimeter" ${NS}><resources>${[0, 1].map((i) => { const c = cubeXml(i * 30); return `<object id="${i + 1}" type="model"><mesh><vertices>${c.v}</vertices><triangles>${c.t.join('')}</triangles></mesh></object>`; }).join('')}</resources><build><item objectid="1"/><item objectid="2"/></build></model>` }));
  await waitStatus(/zwei\.3mf geladen/); await idle();
  expect(!(await page.isVisible('#recutBar')) && !(await page.isVisible('#recutDone')), 'Karte „Schnitt bearbeiten“ bleibt nach dem Öffnen eines anderen Modells stehen');
  await api(() => localStorage.removeItem('schnittwerk.import3mf')); await api(() => { document.getElementById('import3mf').value = 'ask'; });
  return 'Karte weg nach neuem Modell';
});

await step('3MF: Schnittwerk-Datei wieder öffnen', async () => {
  // the file written by the export has parts with colours; opened again they are the same parts
  await page.goto(HTML); await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await api(() => { document.getElementById('import3mf').value = 'ask'; });
  await page.setInputFiles('#file', { name: 'ball.stl', mimeType: 'model/stl', buffer: bumpySphereStl() }); await waitStatus(/ball\.stl geladen/, 240000); await idle();
  await press('e'); await page.click('#cutBtn'); await waitStatus(/Geschnitten/); await idle();
  const n0 = await api(() => window.__schnittwerk.partNames.length);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('[data-menu=saveMenu]').then(() => page.click('#export3mf'))]);
  const fs = await import('node:fs'); const buf = fs.readFileSync(await dl.path());
  await page.setInputFiles('#file', { name: 'zurueck.3mf', mimeType: 'model/3mf', buffer: buf });
  await page.waitForSelector('#importDlg[open]', { timeout: 60000 }); await page.click('#importOk'); await waitStatus(/Teile mit Namen und Farben/, 240000); await idle();
  const n1 = await api(() => window.__schnittwerk.partNames.length);
  expect(n0 >= 2 && n1 === n0, `Teile vorher ${n0}, nachher ${n1}`);
  return `${n1} Teile zurückgeholt`;
});

// Leftover German in the visible interface: umlauts, German quotes or frequent German words
const germanIn = () => page.evaluate(() => {
  const RE = /[äöüßÄÖÜ„]|\b(der|die|das|und|nicht|oder|mit|eine?|Teile?|Schnitt|Fläche|Auswahl|Verbinder)\b/;
  const out = new Set();
  const skip = (el) => el.closest('[data-i18n="no"], #parts .pname, script, style, svg');
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const t = n.nodeValue.trim();
    if (t && RE.test(t) && !skip(n.parentElement)) out.add(t.slice(0, 90));
  }
  for (const el of document.querySelectorAll('[title], [placeholder], [aria-label]')) {
    if (skip(el)) continue;
    for (const a of ['title', 'placeholder', 'aria-label']) { const t = el.getAttribute(a); if (t && RE.test(t)) out.add(`${a}: ${t.slice(0, 80)}`); }
  }
  return [...out];
});

// The error report: a text for the clipboard about the state and the last cut, nothing is sent, nothing identifies a file
await step('Fehlerbericht: Pfad-Schnitt, Linie im Text, Kopieren, keine Namen', async () => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await fresh(); await press('d');
  const a = await onModel(0.9, 0.15), b = await onModel(0.9, 0.85), c = await onModel(0.8, 0.5);
  for (const xy of [a, b, c]) await click(xy);
  // the button says what it does when there is room, shrinks to the symbol when narrow, and the header never grows taller
  const hdr = () => api(() => { const h = document.querySelector('.topbar').getBoundingClientRect(), r = document.getElementById('reportBtn').getBoundingClientRect(), sv = document.getElementById('exportAll').getBoundingClientRect(); return { h: h.height, label: getComputedStyle(document.querySelector('#reportBtn .rlabel2')).display !== 'none', text: document.getElementById('reportBtn').textContent.trim(), inView: r.right <= innerWidth && sv.right <= innerWidth }; });
  const wide = await hdr(); expect(wide.label && wide.text === 'Fehler melden' && wide.inView, 'Knopf „Fehler melden“ nicht sichtbar beschriftet: ' + JSON.stringify(wide));
  await page.setViewportSize({ width: 1200, height: 900 }); await page.waitForTimeout(200);
  const narrow = await hdr(); expect(!narrow.label && narrow.inView && narrow.h <= wide.h + 1, 'Kopfleiste schmal: ' + JSON.stringify(narrow));
  await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(300);
  // open selection (not cut yet): its points are in the data already
  await page.click('#reportBtn'); await page.waitForSelector('#reportDlg[open]');
  let txt = await page.inputValue('#reportText');
  expect(/"open":\{[^]*"openPts":\[\[/.test(txt), 'Offene Linie fehlt im Bericht');
  await page.keyboard.press('Escape');
  await click(a);
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  const n0 = await nParts();
  await page.click('#regionCut'); await waitStatus(/Geschnitten|Fehler|nicht/).catch(() => {}); await idle();
  expect((await nParts()) === n0 + 1, 'Pfad-Schnitt fehlgeschlagen');
  await page.click('#reportBtn'); await page.waitForSelector('#reportDlg[open]');
  txt = await page.inputValue('#reportText');
  for (const w of ['Version:', 'System:', 'Letzter Schnitt', 'Pfad', 'Ausgewähltes Teil', 'Zum Nachstellen']) expect(txt.includes(w), `„${w}“ fehlt im Bericht`);
  const m = /--- Zum Nachstellen ---\n(.+)$/s.exec(txt); expect(m, 'Datenblock fehlt');
  const data = JSON.parse(m[1]);
  const path = data.cut && data.cut.ops && data.cut.ops.find((o) => o.k === 'path');
  expect(data.cut && data.cut.kind === 'region' && path && path.pts.length === 3, 'Pfad-Punkte fehlen im Datenblock');
  expect(data.cut.job && data.cut.job.caps && data.cut.cam && data.cut.fields, 'Einstellungen oder Ansicht fehlen');
  expect(!data.open, 'offene Auswahl nach dem Schnitt noch im Bericht');
  // short version without data, length shown, copy lands on the clipboard
  await page.click('#reportData');
  const short = await page.inputValue('#reportText');
  expect(!short.includes('Zum Nachstellen') && short.length < txt.length, 'Kurzfassung ohne Daten fehlt');
  if (process.env.SHOW_REPORT) console.log(short);
  expect(short.length < 1000, `Kurzfassung ${short.length} Zeichen, soll unter 1000 bleiben (Instagram)`);
  await page.click('#reportData');
  await page.click('#reportCopy');
  await waitStatus(/Fehlerbericht kopiert/, 5000);
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip === (await page.inputValue('#reportText')) && clip.length > 400, 'Zwischenablage stimmt nicht mit dem Text überein');
  await page.keyboard.press('Escape');
  expect(!(await page.isVisible('#reportDlg')), 'Fenster bleibt offen');
  // the report does not slow the next cut down or change it: same result with the dialog never opened is covered by the other steps
  return `Text ${txt.length} Zeichen, Kurzfassung ${short.length}`;
});

await step('Fehlerbericht: Fehlermeldung bietet den Bericht an, Dateiname und Pfad bleiben draußen', async () => {
  await fresh();
  await page.setInputFiles('#file', { name: 'GEHEIM_Kunde_Vogel.stl', mimeType: 'model/stl', buffer: Buffer.from('das ist kein Modell C:' + '\\Users\\Max Mustermann\\Desktop\\GEHEIM_Kunde_Vogel.stl') });
  await waitStatus(/./, 10000);
  await page.waitForFunction(() => document.getElementById('status').dataset.kind === 'error' || document.getElementById('status').dataset.kind === 'warn', null, { timeout: 60000 }).catch(() => {});
  await idle();
  const kind = await page.getAttribute('#status', 'data-kind');
  expect(kind === 'error', 'Ladefehler zeigt keine Fehlermeldung, sondern ' + kind + ': ' + (await status()).slice(0, 100));
  expect(await page.isVisible('#status [data-report]'), 'Knopf zum Fehlerbericht fehlt in der Fehlermeldung');
  await page.click('#status [data-report]'); await page.waitForSelector('#reportDlg[open]');
  const txt = await page.inputValue('#reportText');
  expect(txt.includes('[Fehler'), 'Fehlermeldung fehlt im Bericht');
  for (const bad of ['GEHEIM', 'Mustermann', 'Kunde', 'C:\\', 'Desktop']) expect(!txt.includes(bad), `„${bad}“ steht im Bericht`);
  await page.keyboard.press('Escape');
  // names and paths in any message are removed, ordinary text stays
  const sc = (t) => api((t) => window.__schnittwerk.reportScrub(t), t);
  for (const [t, bad] of [['Fehler in C:' + '\\Users\\Max Mustermann\\Desktop\\Vogel Kunde.stl beim Laden', ['Mustermann', 'Kunde', 'Desktop']], ['/ho' + 'me/max/modelle/geheim.stl ist kaputt', ['max', 'geheim', 'modelle']], ['Datei Kunde Vogel.3mf ungültig', ['Kunde', '3mf']], ['file:///C:' + '/Us' + 'ers/Max/x.js:12:3', ['Max', 'Users']], ['\\\\server\\share\\a.stl', ['server', 'share']]]) {
    const r = await sc(t); for (const b of bad) expect(!r.includes(b), `„${b}“ bleibt in: ${r}`);
  }
  expect((await sc('Teil 3 passt schon in den Bauraum, 2/3 fertig.')) === 'Teil 3 passt schon in den Bauraum, 2/3 fertig.', 'normaler Text verändert');
  return 'Meldung im Bericht, Namen und Pfad entfernt';
});

await step('Sprache: auf Englisch umstellen, Arbeit bleibt offen', async () => {
  await fresh(); await press('w');
  await click(await onModel(HEAD));
  await page.click('#regionCut'); await waitStatus(/Geschnitten/); await idle();
  expect((await nParts()) === 2, 'Schnitt vor dem Sprachwechsel fehlt');
  await page.keyboard.press('Control+,');
  await page.click('#setTab_look');
  await page.click('#setLang [data-lang=en]');
  expect(await page.isVisible('#setLangNote'), 'Hinweis auf den Neustart fehlt');
  await Promise.all([page.waitForEvent('load', { timeout: 60000 }), page.click('#setLangRestart')]);
  await page.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 60000 });
  await waitStatus(/Language changed/, 90000); await idle();
  expect((await page.getAttribute('html', 'lang')) === 'en', 'html lang ist nicht en');
  expect((await nParts()) === 2, `nach dem Neustart ${await nParts()} statt 2 Teile`);
  return 'Schnitt nach dem Neustart wieder offen';
});

await step('Englische Oberfläche: Werkzeuge, Einstellungen, ohne deutsche Reste', async () => {
  // continues in English from the previous step
  expect(await page.evaluate(() => localStorage.getItem('schnittwerk.lang')) === 'en', 'Sprache nicht gespeichert');
  const seen = new Set();
  for (const k of ['w', 'b', 'l', 'd', 'p', 'n', 'e', 'k', 'f', 'g', 'm', 'r', 'h']) {
    await press(k); for (const g of await germanIn()) seen.add(g);
  }
  // connectors on the cut face of the smaller part
  await api(() => { const v = window.__schnittwerk.partVols; document.querySelectorAll('#parts li.part .pname')[v.indexOf(Math.min(...v))].click(); });
  await idle(); await press('v');
  await page.waitForFunction(() => window.__schnittwerk.jointCropReady, null, { timeout: 120000 }); await idle();
  for (const g of await germanIn()) seen.add(g);
  await page.click('#jointApply'); await page.waitForTimeout(500); await idle();
  expect(!/[äöüß]/.test(await status()), 'Statuszeile deutsch: ' + (await status()).slice(0, 100));
  await page.click('#reportBtn'); await page.waitForSelector('#reportDlg[open]');
  for (const g of await germanIn()) seen.add(g);
  { const t = await page.inputValue('#reportText'); expect(t.includes('Error report') && t.includes('Last cut') && t.includes('Selected part'), 'Bericht nicht englisch: ' + t.slice(0, 80)); }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+,');
  for (const p of ['printer', 'material', 'import', 'look', 'about']) { await page.click(`#setTab_${p}`); await page.waitForTimeout(200); for (const g of await germanIn()) seen.add(g); }
  await page.keyboard.press('Escape');
  const missing = await api(() => window.__schnittwerk.i18nMissing());
  // back to German for later runs in the same profile
  await page.evaluate(() => localStorage.setItem('schnittwerk.lang', 'de'));
  expect(!missing.length, `${missing.length} Texte ohne Übersetzung: ` + missing.slice(0, 3).join(' | '));
  // part names created before the switch keep their German default names ("Teil 2"), that is user data
  for (const g of [...seen]) if (!g.replace(/\bTeil \d+\b/g, '').match(/[äöüßÄÖÜ„]|\b(der|die|das|und|nicht|oder|mit|eine?|Teile?|Schnitt|Fläche|Auswahl|Verbinder)\b/)) seen.delete(g);
  expect(!seen.size, `${seen.size} deutsche Reste: ` + [...seen].slice(0, 8).join(' | '));
  return 'keine fehlenden Übersetzungen';
});

await browser.close();
const bad = results.filter((r) => r[1] !== 'ok').length;
console.log(`\nFertig: ${results.length} Schritte, ${bad} Fehler.`);
process.exit(bad ? 1 : 0);
