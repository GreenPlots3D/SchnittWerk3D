// Starts the installed desktop app (path in APP_EXE), waits until it is ready, loads the example figure and
// records memory use of all app processes. Fails when the app does not become ready, uses too much memory or a
// second start opens another copy. Then starts the app at 100, 125 and 150 % display scaling and takes pictures of
// a start-card button with the current layout and with the former, transform-centred layout, to compare sharpness.
// Writes smoke-result.json.
const { _electron } = require('playwright');
const fs = require('node:fs');

const LIMIT_MB = 3000;
const exe = process.env.APP_EXE;
const result = { exe, samples: [], errors: [] };
const save = () => fs.writeFileSync('smoke-result.json', JSON.stringify(result, null, 2));
const byType = (app) => app.evaluate(async ({ app: a }) => { a.getAppMetrics(); await new Promise((r) => setTimeout(r, 3000)); const o = {}; for (const m of a.getAppMetrics()) { const k = m.type; o[k] = o[k] || { mb: 0, cpu: 0 }; o[k].mb += Math.round(m.memory.workingSetSize / 1024); o[k].cpu += Math.round(m.cpu.percentCPUUsage); } return o; });
const memMB = (app) => app.evaluate(({ app: a }) => Math.round(a.getAppMetrics().reduce((s, m) => s + m.memory.workingSetSize, 0) / 1024));

// Sharpness of a start-card button: share of text pixels drawn with (nearly) full contrast. Blurred text has more
// half-tone pixels. The pictures are printed as data URLs so they can be looked at from the job log.
const FORMER_LAYOUT = '#emptyCard{inset:auto!important;top:50%!important;left:50%!important;margin:0!important;transform:translate(-50%,-50%)!important;backdrop-filter:blur(6px)!important}';
async function sharpness(scale) {
  const args = [`--force-device-scale-factor=${scale}`].concat(process.platform === 'linux' ? ['--no-sandbox'] : []);
  const app = await _electron.launch({ executablePath: exe, args, timeout: 120000 });
  const win = await app.firstWindow({ timeout: 120000 });
  // keep the window within the screen of the test machine at every scaling
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(900, 600); w.center(); });
  await win.waitForFunction(() => document.body.classList.contains('app-ready') && !document.body.classList.contains('has-model'), null, { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1500));
  const shot = async () => {
    const r = await win.evaluate(() => { const b = document.getElementById('emptyDemo').getBoundingClientRect(); return { x: Math.floor(b.x) - 2, y: Math.floor(b.y) - 2, width: Math.ceil(b.width) + 4, height: Math.ceil(b.height) + 4, top: b.y, view: [innerWidth, innerHeight] }; });
    if (r.y + r.height > r.view[1] || r.x + r.width > r.view[0]) throw new Error(`button outside the window at ${scale}: ${JSON.stringify(r)}`);
    const png = await win.screenshot({ clip: { x: r.x, y: r.y, width: r.width, height: r.height } });
    const url = 'data:image/png;base64,' + png.toString('base64');
    const score = await win.evaluate(async (src) => {
      const img = new Image(); img.src = src; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data, lum = [];
      for (let i = 0; i < d.length; i += 4) lum.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      const bg = lum.slice().sort((a, b) => a - b)[lum.length >> 1], max = Math.max(...lum);
      let text = 0, full = 0; for (const v of lum) { if (v - bg > 20) { text++; if (v - bg > 0.75 * (max - bg)) full++; } }
      return Math.round((1000 * full) / Math.max(1, text)) / 10;
    }, url);
    return { top: r.top, score, url };
  };
  const now = await shot();
  // insertCSS is not subject to the page's Content Security Policy, unlike an inline style tag
  await app.evaluate(({ BrowserWindow }, css) => BrowserWindow.getAllWindows()[0].webContents.insertCSS(css), FORMER_LAYOUT);
  await new Promise((r) => setTimeout(r, 500));
  const former = await shot();
  await app.close();
  const out = { scale, current: now.score, former: former.score, currentTop: now.top, formerTop: former.top };
  console.log('sharpness', JSON.stringify(out));
  console.log('picture current', scale, now.url);
  console.log('picture former', scale, former.url);
  return out;
}

(async () => {
  if (!exe) throw new Error('APP_EXE not set');
  const t0 = Date.now();
  const app = await _electron.launch({ executablePath: exe, args: process.platform === 'linux' ? ['--no-sandbox'] : [], timeout: 120000 });
  const win = await app.firstWindow({ timeout: 120000 });
  win.on('pageerror', (e) => result.errors.push(e.message));
  const sample = async (label) => { const t1 = Date.now(); const mb = await memMB(app); const lagMs = Date.now() - t1; result.samples.push({ s: Math.round((Date.now() - t0) / 1000), label, mb, lagMs }); console.log(label, mb, 'MB, main process answered after', lagMs, 'ms'); if (mb > LIMIT_MB) throw new Error(`memory ${mb} MB over ${LIMIT_MB} MB`); };
  const ready = setInterval(() => sample('waiting').catch(() => {}), 5000);
  await win.waitForFunction(() => document.body.classList.contains('app-ready'), null, { timeout: 120000 });
  clearInterval(ready);
  console.log('cores', require('node:os').cpus().length);
  result.readyAfterS = Math.round((Date.now() - t0) / 1000);
  console.log('ready after', result.readyAfterS, 's');
  result.lang = await win.evaluate(() => document.documentElement.lang);
  result.menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap((i) => (i.submenu ? i.submenu.items : []).map((s) => s.role || s.label)));
  if (result.menu.some((r) => /devtools/i.test(String(r)))) throw new Error('developer tools still in the menu');
  for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 5000)); await sample('idle'); }
  result.idleByType = await byType(app); console.log('idle by process', result.idleByType);
  await win.click('#emptyDemo');
  await win.waitForFunction(() => document.body.classList.contains('has-model'), null, { timeout: 120000 });
  for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 5000)); await sample('example figure'); }
  result.figureByType = await byType(app); console.log('example figure by process', result.figureByType);
  // A second start must not open another copy
  const { spawnSync } = require('node:child_process');
  const second = spawnSync(exe, process.platform === 'linux' ? ['--no-sandbox'] : [], { timeout: 30000 });
  result.secondStartExit = second.status;
  result.windows = (await app.windows()).length;
  if (second.status === null) throw new Error('second start did not exit');
  await sample('after second start');
  await app.close();
  result.sharpness = [];
  for (const scale of [1, 1.25, 1.5]) result.sharpness.push(await sharpness(scale));
  result.ok = true;
  save();
})().catch((e) => { result.ok = false; result.errors.push(String(e && e.message || e)); save(); console.error(e); process.exit(1); });
