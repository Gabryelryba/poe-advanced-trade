'use strict';
// Only these three functions are exposed to the app's page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('poeDesktop', {
  login: () => ipcRenderer.invoke('poe-login'),
  logout: () => ipcRenderer.invoke('poe-logout'),
  onSessionChanged: (fn) => ipcRenderer.on('poe-session-changed', () => fn()),
});
