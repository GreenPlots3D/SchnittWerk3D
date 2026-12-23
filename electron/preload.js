// Preload script: the only bridge between the page and the desktop app. The window menu follows the interface
// language chosen in the page; in full screen (no title bar, no menu) the page shows its own buttons to leave full
// screen and to close the window.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('schnittwerkDesktop', {
  setLanguage: (lang) => ipcRenderer.send('set-language', lang === 'en' ? 'en' : 'de'),
  onFullScreen: (cb) => { ipcRenderer.on('full-screen', (e, on) => cb(!!on)); },
  leaveFullScreen: () => ipcRenderer.send('leave-full-screen'),
  closeWindow: () => ipcRenderer.send('close-window'),
});
