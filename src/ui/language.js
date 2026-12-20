// Language choice in the settings window (section "Darstellung"). The language is fixed while the app runs, so a
// new choice takes effect after a restart of the window. "Restart now" keeps the work: the current state is saved
// as an automatic snapshot first and opened again right after the restart (the undo history starts anew).
import { $, state, status } from './context.js';
import { autosaveNow, setReopenOnStart } from './project.js';
import { chooseLanguage, lang, tl } from '../i18n.js';

function syncButtons(chosen) {
  for (const b of document.querySelectorAll('#setLang [data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === chosen));
  $('setLangNote').hidden = chosen === lang;
}

async function restartNow() {
  if (state.working) { status(tl('Bitte warten, bis die laufende Berechnung fertig ist.'), 'info'); return; }
  if (state.parts.length) {
    $('setLangRestart').disabled = true;
    const ok = await autosaveNow(true);
    $('setLangRestart').disabled = false;
    if (!ok) { status(tl('Der aktuelle Stand ließ sich nicht zwischenspeichern. Bitte das Projekt speichern und das Programm dann neu starten.'), 'warn'); return; }
    setReopenOnStart(state.modelName);
  }
  location.reload();
}

// Wire up event handlers and initial state; called once from app.js
export function setupLanguage() {
  syncButtons(lang);
  for (const b of document.querySelectorAll('#setLang [data-lang]')) b.onclick = () => { chooseLanguage(b.dataset.lang); syncButtons(b.dataset.lang); };
  $('setLangRestart').onclick = () => restartNow();
}
