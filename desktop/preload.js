'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mukong', {
  snapshot: () => ipcRenderer.invoke('agent:snapshot'),
  launchBrowser: () => ipcRenderer.invoke('agent:launchBrowser'),
  requestAccessibility: () => ipcRenderer.invoke('agent:requestAccessibility'),
  openAccessibilitySettings: () => ipcRenderer.invoke('agent:openAccessibilitySettings'),
  restart: () => ipcRenderer.invoke('agent:restart'),
  hideWindow: () => ipcRenderer.invoke('agent:hideWindow'),
  copyText: (text) => ipcRenderer.invoke('agent:copyText', text),
  quit: () => ipcRenderer.invoke('agent:quit'),
});
