// User interface language. German is the source language: every text in the code and in index.template.html is
// written in German and doubles as the lookup key into the English dictionary (src/i18n/en.js).
// - In the code, texts go through tl('German text with {placeholders}', { placeholder: value }).
// - Static texts of index.template.html are translated once at start by translateDom(), so the template keeps its
//   German texts and needs no keys of its own.
// - The language is chosen at start and stays fixed while the app runs; changing it takes effect after a reload.
// The module is shared by the window and the background worker. The worker has no storage of its own: the window
// writes the language in front of the worker code (see setupI18n), the worker reads it from self.__SCHNITTWERK_LANG.
import EN from './i18n/en.js';

export const LANGS = ['de', 'en'];
export const LANG_KEY = 'schnittwerk.lang';

function detect() {
  const g = typeof self !== 'undefined' ? self : globalThis;
  if (typeof g.__SCHNITTWERK_LANG === 'string') return g.__SCHNITTWERK_LANG === 'en' ? 'en' : 'de';
  try { const v = localStorage.getItem(LANG_KEY); if (LANGS.includes(v)) return v; } catch { /* storage unavailable */ }
  // Language chosen in the Windows setup, passed by the desktop app on first start (electron/main.js)
  try { const v = new URLSearchParams(location.search).get('setupLang'); if (LANGS.includes(v)) return v; } catch { /* no location */ }
  const nav = typeof navigator !== 'undefined' ? (navigator.languages && navigator.languages[0]) || navigator.language || '' : '';
  return /^de\b/i.test(nav) ? 'de' : 'en';
}

export const lang = detect();
// Locale for numbers: decimal comma in German, decimal point in English
export const locale = lang === 'en' ? 'en-US' : 'de-DE';

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s);
const missing = new Set();

// Translate a text. Placeholders like {n} are replaced by the values in vars in both languages.
export function tl(de, vars) {
  if (lang === 'de') return fill(de, vars);
  const en = EN[de];
  if (en === undefined) { missing.add(de); return fill(de, vars); }
  return fill(en, vars);
}
// Singular or plural form; both forms are German keys. English uses the same rule (1 = singular).
export const tln = (n, one, other, vars) => tl(n === 1 ? one : other, { n, ...vars });
// Number with thousands separators in the current language
export const tlNum = (n) => Number(n).toLocaleString(locale);

// Texts without a translation that were requested so far (checked by the UI test)
export const missingTexts = () => [...missing];

// Inline formatting that may appear inside one translatable text; an element containing only these is translated
// as a whole, so a sentence with a bold word stays one sentence in the dictionary.
const INLINE = new Set(['B', 'I', 'EM', 'STRONG', 'KBD', 'BR', 'CODE', 'SMALL', 'U', 'SUP', 'SUB']);
const ATTRS = ['title', 'placeholder', 'aria-label'];
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const hasWords = (s) => /\p{L}{2}/u.test(s);
const inlineOnly = (el) => [...el.children].every((c) => INLINE.has(c.tagName) && !c.attributes.length && inlineOnly(c));
function lookup(key) {
  const en = EN[key];
  if (en === undefined) missing.add(key);
  return en;
}

// Translate the static texts below root (text, title, placeholder and aria-label). Elements marked
// data-i18n="no" (product names, file names, numbers) are left alone. A German word with two meanings gets a
// context on its element, data-i18n-ctx="context"; its dictionary key is then "context|text".
export function translateDom(root = document.body) {
  if (lang === 'de' || !root) return;
  const walk = (el) => {
    if (el.nodeType !== 1 || el.dataset.i18n === 'no' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'svg') return;
    if (el.dataset.i18nCtx) {
      const en = lookup(el.dataset.i18nCtx + '|' + norm(el.textContent));
      if (en !== undefined) el.textContent = en;
      return;
    }
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && hasWords(v)) { const en = lookup(norm(v)); if (en !== undefined) el.setAttribute(a, en); }
    }
    if (el.children.length && inlineOnly(el) && hasWords(el.textContent)) {
      // Keep leading/trailing whitespace, so inline neighbours keep their spacing
      const raw = el.innerHTML, key = norm(raw), en = lookup(key);
      if (en !== undefined) el.innerHTML = raw.match(/^\s*/)[0] + en + raw.match(/\s*$/)[0];
      return;
    }
    for (const n of [...el.childNodes]) {
      if (n.nodeType === 3) {
        const raw = n.nodeValue;
        if (!hasWords(raw)) continue;
        const en = lookup(norm(raw));
        if (en !== undefined) n.nodeValue = raw.match(/^\s*/)[0] + en + raw.match(/\s*$/)[0];
      } else walk(n);
    }
  };
  walk(root);
}

// Called first from app.js: sets the document language, translates the page and hands the language to the worker
export function setupI18n() {
  document.documentElement.lang = lang;
  const src = document.getElementById('worker-src');
  if (src) src.textContent = `self.__SCHNITTWERK_LANG=${JSON.stringify(lang)};\n` + src.textContent;
  translateDom(document.body);
  // Texts drawn by CSS (content) are passed as a custom property
  if (lang !== 'de') document.body.style.setProperty('--drop-text', JSON.stringify(tl('Datei hier ablegen (STL, 3MF, STEP, OBJ)')));
  // Desktop app: the window menu follows the language (electron/preload.js)
  try { window.schnittwerkDesktop?.setLanguage(lang); } catch { /* not in the desktop app */ }
}

// Store a new language; returns true when it differs from the running one (then a reload applies it)
export function chooseLanguage(l) {
  if (!LANGS.includes(l)) return false;
  try { localStorage.setItem(LANG_KEY, l); } catch { /* storage unavailable */ }
  return l !== lang;
}
