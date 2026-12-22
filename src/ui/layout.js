// Panel layout: right panel width, help popover, first-time hint, footer and remembered sections
import { $, state } from './context.js';
import { tl } from '../i18n.js';

// State lives in a var so that setMode() may call these functions before this part of the module has run.
export var uiPanel = { foot: null, seen: null, hintTimer: 0 };
// Explanations (p.hint.help) are hidden; the "?" in the panel head lists those of the visible parts of the tool.
export function helpRefresh() {
  const btn = $('helpBtn'), pop = $('helpPop'); if (!btn || !pop) return;
  const always = document.body.classList.contains('help-always');
  const list = [...document.querySelectorAll('aside.tool .hint.help')].filter((h) => !h.closest('[hidden]') && !(h.closest('details:not([open])') && !h.closest('details.sub')));
  btn.hidden = always || !list.length;
  if (always || !list.length) { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); return; }
  if (!pop.hidden) pop.replaceChildren(...list.map((h) => { const q = document.createElement('p'); q.innerHTML = h.innerHTML; return q; }));
}
function helpToggle(open) {
  const pop = $('helpPop'), btn = $('helpBtn');
  pop.hidden = !open; btn.setAttribute('aria-expanded', String(open));
  helpRefresh();
}
// The hint card over the view appears only the first time a tool is opened; afterwards the status line carries it.
export function hintFirstTime(tool) {
  const card = $('hintCard'); if (!card) return;
  if (!uiPanel.seen) { try { uiPanel.seen = new Set(JSON.parse(localStorage.getItem('schnittwerk.hintSeen') || '[]')); } catch { uiPanel.seen = new Set(); } }
  clearTimeout(uiPanel.hintTimer);
  const first = !uiPanel.seen.has(tool) && state.parts.length > 0;
  card.hidden = !first;
  if (!first) return;
  uiPanel.seen.add(tool);
  try { localStorage.setItem('schnittwerk.hintSeen', JSON.stringify([...uiPanel.seen])); } catch { /* storage unavailable */ }
  uiPanel.hintTimer = setTimeout(() => { card.hidden = true; }, 9000);
}
// Main buttons (button.primary.big) are moved into a footer that stays visible at the bottom of the panel. Each
// button keeps a placeholder at its original place; it is shown when that place is visible.
export function footSync() {
  const foot = $('toolFoot'); if (!foot) return;
  if (!uiPanel.foot) {
    uiPanel.foot = [...document.querySelectorAll('aside.tool button.primary.big')].map((b) => {
      const mark = document.createElement('span'); mark.hidden = true; mark.className = 'footmark';
      b.before(mark); foot.append(b); return { b, mark };
    });
    new MutationObserver(() => requestAnimationFrame(footSync)).observe(document.querySelector('aside.tool'), { attributes: true, attributeFilter: ['hidden'], subtree: true });
  }
  let any = false;
  for (const { b, mark } of uiPanel.foot) {
    const show = !b.hidden && !mark.parentElement.closest('[hidden]');
    b.style.display = show ? '' : 'none';
    any = any || show;
  }
  if (foot.hidden === any) foot.hidden = !any;
}

// Wire up event handlers and initial state; called once from app.js
export function setupLayout() {
  // Desktop app in full screen: no title bar and no menu, so the header offers leaving full screen and closing
  const desk = window.schnittwerkDesktop;
  if (desk && desk.onFullScreen) {
    desk.onFullScreen((on) => document.body.classList.toggle('fullscreen', on));
    $('leaveFull').addEventListener('click', () => desk.leaveFullScreen());
    $('quitApp').addEventListener('click', () => desk.closeWindow());
  }
  // Right panel: resizable by dragging its left edge and collapsible; both settings are stored locally.
  (() => {
    const app = document.querySelector('.app'), grip = $('rightGrip'), tg = $('rightToggle');
    if (!app || !grip || !tg) return;
    let w = 300, closed = false;
    try { w = +localStorage.getItem('schnittwerk.rightW') || 300; closed = localStorage.getItem('schnittwerk.rightClosed') === '1'; } catch { /* storage unavailable */ }
    // keep at least 360 px for the 3D view
    const clampW = (v) => Math.max(240, Math.min(Math.round(v), Math.max(240, window.innerWidth - 76 - 300 - 360)));
    const apply = () => {
      app.style.setProperty('--rw', closed ? '40px' : clampW(w) + 'px');
      document.body.classList.toggle('right-closed', closed);
      tg.textContent = closed ? '‹' : '›';
      tg.title = closed ? tl('Bereich „Modell und Teile“ ausklappen') : tl('Bereich einklappen (mehr Platz für die Ansicht)');
    };
    const save = () => { try { localStorage.setItem('schnittwerk.rightW', String(clampW(w))); localStorage.setItem('schnittwerk.rightClosed', closed ? '1' : ''); } catch { /* storage unavailable */ } };
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); grip.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = clampW(w); document.body.classList.add('right-resizing');
      const mv = (ev) => { w = clampW(w0 + (x0 - ev.clientX)); apply(); };
      const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); document.body.classList.remove('right-resizing'); save(); };
      grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => { w = 300; apply(); save(); });
    const toggle = () => { closed = !closed; apply(); save(); };
    tg.addEventListener('click', toggle); $('rightLabel').addEventListener('click', () => { if (closed) toggle(); });
    window.addEventListener('resize', apply);
    apply();
  })();
  (() => {
    $('helpBtn').onclick = () => helpToggle($('helpPop').hidden);
    // Help texts always visible (setting)
    let always = false;
    try { always = localStorage.getItem('schnittwerk.helpAlways') === '1'; } catch { /* storage unavailable */ }
    document.body.classList.toggle('help-always', always); $('setHelpAlways').checked = always;
    $('setHelpAlways').onchange = (e) => {
      document.body.classList.toggle('help-always', e.target.checked);
      try { localStorage.setItem('schnittwerk.helpAlways', e.target.checked ? '1' : ''); } catch { /* storage unavailable */ }
      helpRefresh();
    };
    // Sections with data-keep remember whether they were open
    document.querySelectorAll('details[data-keep]').forEach((d) => {
      const key = 'schnittwerk.open.' + d.dataset.keep;
      try { const v = localStorage.getItem(key); if (v !== null) d.open = v === '1'; } catch { /* storage unavailable */ }
      d.addEventListener('toggle', () => { try { localStorage.setItem(key, d.open ? '1' : '0'); } catch { /* storage unavailable */ } helpRefresh(); });
    });
    // Menus: header split buttons and the "Mehr" menu in the tool rail
    const menus = [...document.querySelectorAll('.menu')];
    const closeAll = (except) => menus.forEach((m) => { if (m === except) return; m.hidden = true; document.querySelectorAll(`[data-menu="${m.id}"], #moreBtn`).forEach((b) => { if (b.dataset.menu === m.id || (b.id === 'moreBtn' && m.id === 'moreMenu')) b.setAttribute('aria-expanded', 'false'); }); });
    const openMenu = (m, btn) => {
      const open = m.hidden; closeAll(m);
      m.hidden = !open; btn.setAttribute('aria-expanded', String(open));
      if (open && m.classList.contains('rail-menu')) { const r = btn.getBoundingClientRect(); m.style.left = Math.round(r.right + 8) + 'px'; m.style.top = Math.round(Math.max(8, Math.min(r.top, window.innerHeight - m.offsetHeight - 8))) + 'px'; }
      if (open) m.querySelector('button')?.focus({ preventScroll: true });
    };
    document.querySelectorAll('[data-menu]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); openMenu($(b.dataset.menu), b); }));
    $('moreBtn').onclick = (e) => { e.stopPropagation(); openMenu($('moreMenu'), $('moreBtn')); };
    menus.forEach((m) => m.addEventListener('click', (e) => { if (e.target.closest('button')) closeAll(); }));
    document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) closeAll(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menus.some((m) => !m.hidden)) { e.stopPropagation(); closeAll(); } }, true);
    window.addEventListener('resize', () => closeAll());
    $('openFileItem').onclick = () => $('file').click();
    $('exportAllItem').onclick = () => $('exportAll').click();
    // The hint card disappears with the first click into the view
    $('viewport').addEventListener('pointerdown', () => { $('hintCard').hidden = true; });
    footSync(); helpRefresh();
  })();
  
  // Tool panel: hints below the fields change height while values are edited, which made the scrollbar jump.
  // A spacer at the end keeps the panel at the largest height seen in the current tool, so it only ever grows.
  (() => {
    const aside = document.querySelector('aside.tool'), pad = $('toolPad');
    if (!aside || !pad || typeof ResizeObserver === 'undefined') return;
    let maxH = 0, mode = null, w = 0;
    const update = () => {
      if (state.mode !== mode || aside.clientWidth !== w) { mode = state.mode; w = aside.clientWidth; maxH = 0; }
      const contentH = aside.scrollHeight - pad.offsetHeight;
      if (contentH > maxH) maxH = contentH;
      const h = Math.max(0, maxH - contentH);
      if (Math.abs(pad.offsetHeight - h) > 0.5) pad.style.height = h + 'px';
    };
    const ro = new ResizeObserver(update);
    for (const c of aside.children) if (c !== pad) ro.observe(c);
    ro.observe(aside);
  })();
}
