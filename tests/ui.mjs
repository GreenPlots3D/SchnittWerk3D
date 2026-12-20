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
  await page.waitForTimeout(400); await waitStatus(/Ausgewählt/); await idle();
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

for (const kind of ['line', 'plane', 'insert']) await step(`Pfad mit ${kind === 'plane' ? 'Gerade und Stummel' : kind === 'insert' ? 'Einsatz' : 'Linie'} schneiden`, async () => {
  await fresh(); await press('d');
  const pts = [await onModel(0.9, 0.15), await onModel(0.9, 0.85), await onModel(0.8, 0.5)];
  for (const xy of pts) await click(xy);
  await click(pts[0]);
  await page.waitForFunction(() => !document.getElementById('regionStep2').hidden, null, { timeout: 60000 }); await idle();
  await page.click(`[data-cutkind="${kind}"]`); await page.waitForTimeout(300); await idle();
  if (kind === 'plane') { await page.fill('#cutDepth', '3'); await page.press('#cutDepth', 'Tab'); await page.waitForTimeout(400); await waitStatus(/Ausgewählt/); await idle(); }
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
const clickMm = async (q) => {
  const px = await api((q) => window.__schnittwerk.contourPx(q), q);
  const r = await api(() => { const e = document.getElementById('draw').getBoundingClientRect(); return [e.x, e.y]; });
  await click([r[0] + px[0], r[1] + px[1]]);
};

await step('Kontur: Umriss, Linie, Schnitt genau auf der Linie', async () => {
  await fresh(); await press('k'); await page.waitForTimeout(800);
  const ink = await api(() => { const c = document.getElementById('draw'), x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < x.length; i += 4) if (x[i] > 0) n++; return n; });
  expect(ink > 1000, 'Zeichenfläche leer');
  // shoulder to hip on the side with the staff; the upper extension runs through the head
  const A = [20, 140], B = [30, 60];
  await clickMm(A); await clickMm(B);
  const st = await api(() => window.__schnittwerk.contourState);
  expect(JSON.stringify(st.pts) === JSON.stringify([A, B]), `Klick landet bei ${JSON.stringify(st.pts)} statt ${JSON.stringify([A, B])}`);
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
  await fresh(); await press('k'); await page.waitForTimeout(800);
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

await step('Kontur: Puzzle-Profil greift ineinander', async () => {
  await fresh(); await press('k'); await page.waitForTimeout(800);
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
  expect(!(await page.isVisible('#placesReset')), '„Alle zurück“ sichtbar, obwohl nichts verschoben ist');
  const drag = async (i, dx, dy) => {
    const xy = await api((i) => window.__schnittwerk.partScreen(i), i);
    await page.keyboard.down('Control'); await page.mouse.move(xy[0], xy[1]); await page.mouse.down();
    await page.mouse.move(xy[0] + dx, xy[1] + dy, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Control'); await page.waitForTimeout(200);
  };
  await drag(0, 40, -30); await drag(1, -40, 30);
  const moved = (await api(() => window.__schnittwerk.meshPos)).filter((q, i) => q && before[i] && q.some((v, k) => Math.abs(v - before[i][k]) > 0.5)).length;
  expect(moved === 2, `${moved} Teile verschoben statt 2`);
  expect(await page.isVisible('#placesReset'), '„Alle zurück“ fehlt nach dem Verschieben');
  const backs = () => page.$$eval('#parts .resetpart', (l) => l.filter((b) => !b.hidden).length);
  expect((await backs()) === 2, `Zurück-Pfeile in der Teileliste: ${await backs()}`);
  await page.click('#parts li.part:nth-child(1) .resetpart'); await page.waitForTimeout(200);
  expect((await backs()) === 1, 'einzelnes Teil nicht zurückgesetzt');
  expect(/Teil zurück/.test(await page.textContent('#placesReset')), 'Knopf zählt nicht mit');
  await page.click('#placesReset'); await page.waitForTimeout(200);
  const same = (a, b) => a.every((q, i) => !q || q.every((v, k) => Math.abs(v - b[i][k]) < 0.05));
  expect(same(await api(() => window.__schnittwerk.meshPos), before), 'Teile nicht an ihrem Platz');
  expect(!(await page.isVisible('#placesReset')), '„Alle zurück“ bleibt sichtbar');
  await page.keyboard.press('Control+z'); await page.waitForTimeout(400);
  expect((await backs()) === 1, 'Strg+Z holt die Verschiebung nicht zurück');
  await page.keyboard.press('Control+z'); await page.waitForTimeout(400);
  expect((await backs()) === 2, 'zweites Strg+Z holt das einzelne Teil nicht zurück');
  await page.keyboard.press('Control+y'); await page.keyboard.press('Control+y'); await page.waitForTimeout(400);
  expect(same(await api(() => window.__schnittwerk.meshPos), before), 'Strg+Y setzt nicht wieder zurück');
  // exploding away from the centre still takes every part off its cut face
  const ec = await api(() => window.__schnittwerk.explodeCheck());
  expect(!ec.n || ec.min >= 0.65, `Teil gleitet an seiner Schnittfläche entlang (Anteil ${ec.min})`);
  await page.selectOption('#explodeMode', 'cut'); await page.waitForTimeout(300);
  return `${n} Teile, Schnittflächen-Anteil min ${ec.min} (${ec.n})`;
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
