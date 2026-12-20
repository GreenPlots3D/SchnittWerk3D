// Preload script: the only bridge between the page and the desktop app. It exposes one call, so the window menu can
// follow the interface language chosen in the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('schnittwerkDesktop', {
  setLanguage: (lang) => ipcRenderer.send('set-language', lang === 'en' ? 'en' : 'de'),
});
