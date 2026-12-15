import { contextBridge, ipcRenderer } from 'electron';
import type { ProvidersAPI } from '../lib/providers';

if (process.isMainFrame) {
  const providers: ProvidersAPI = {
    view: () => ipcRenderer.invoke('providers', 'view'),
    save: options => ipcRenderer.invoke('providers', 'save', options),
    preview: options => ipcRenderer.invoke('providers', 'preview', options),
    voices: () => ipcRenderer.invoke('providers', 'voices'),
    models: url => ipcRenderer.invoke('providers', 'models', url),
    copyAgent: () => ipcRenderer.invoke('providers', 'copyAgent'),
    copyCodex: () => ipcRenderer.invoke('providers', 'copyCodex'),
    modules: () => ipcRenderer.invoke('providers', 'modules'),
    close: () => { void ipcRenderer.invoke('providers', 'close'); },
  };
  contextBridge.exposeInMainWorld('providers', providers);
}
