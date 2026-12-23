// Settings window: a list of sections on the left, the selected section on the right.
// Pages fill themselves when shown: modules listen for the "settingsshow" event on the dialog (detail = page name).
import { $ } from './context.js';
import { tl } from '../i18n.js';

const PAGE_KEY = 'schnittwerk.settingsPage';
const PAGES = ['printer', 'material', 'import', 'look', 'about'];
// Replaced by build.mjs with the version from package.json
const APP_VERSION = typeof __SCHNITTWERK_VERSION__ === 'string' ? __SCHNITTWERK_VERSION__ : '';
// Internal build number, set by build.mjs for the web test build only
const BUILD_NUMBER = typeof __SCHNITTWERK_BUILD__ === 'string' ? __SCHNITTWERK_BUILD__ : '';

let page = 'printer';

export function showSettingsPage(name) {
  if (!PAGES.includes(name)) name = 'printer';
  page = name;
  for (const b of document.querySelectorAll('.set-nav [data-page]')) b.setAttribute('aria-selected', String(b.dataset.page === name));
  for (const s of document.querySelectorAll('.set-page')) s.hidden = s.dataset.page !== name;
  try { localStorage.setItem(PAGE_KEY, name); } catch { /* storage unavailable */ }
  $('settingsDlg').dispatchEvent(new CustomEvent('settingsshow', { detail: name }));
}

// Open the window, optionally on a given section; without one it opens where it was closed
export function openSettings(name) {
  const dlg = $('settingsDlg');
  if (!dlg.open) dlg.showModal();
  showSettingsPage(name || page);
  $('setTab_' + page).focus();
}

// Wire up event handlers and initial state; called once from app.js
export function setupSettings() {
  try { const v = localStorage.getItem(PAGE_KEY); if (PAGES.includes(v)) page = v; } catch { /* storage unavailable */ }
  if (BUILD_NUMBER) { $('buildVersion').textContent = 'v' + BUILD_NUMBER; $('buildVersion').hidden = false; }
  $('setVersion').textContent = APP_VERSION ? `${tl('Version')} ${APP_VERSION} · GPL-3.0` : 'GPL-3.0';
  const tabs = [...document.querySelectorAll('.set-nav [data-page]')];
  for (const b of tabs) b.onclick = () => showSettingsPage(b.dataset.page);
  // Arrow keys move through the sections, as in a vertical tab list
  $('settingsDlg').querySelector('.set-nav').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const i = tabs.findIndex((b) => b.dataset.page === page);
    const next = tabs[(i + (e.key === 'ArrowDown' ? 1 : tabs.length - 1)) % tabs.length];
    e.preventDefault(); showSettingsPage(next.dataset.page); next.focus();
  });
  $('settingsBtn').onclick = () => openSettings();
  $('printerMore').onclick = () => openSettings('printer');
  $('settingsClose').onclick = () => $('settingsDlg').close();
  $('settingsDlg').addEventListener('click', (e) => { if (e.target === $('settingsDlg')) $('settingsDlg').close(); });
  // Ctrl+, opens the window (also while a field has focus, as in other desktop programs)
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === ',') { e.preventDefault(); if ($('settingsDlg').open) $('settingsDlg').close(); else openSettings(); }
  });
}
