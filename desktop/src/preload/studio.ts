import { contextBridge, ipcRenderer } from 'electron';
import type { StudioAPI } from '../lib/studio';

if (process.isMainFrame) {
  const studio: StudioAPI = {
    view: () => ipcRenderer.invoke('studio', 'view'),
    importCard: () => ipcRenderer.invoke('studio', 'importCard'),
    exportCard: draft => ipcRenderer.invoke('studio', 'exportCard', draft),
    assist: draft => ipcRenderer.invoke('studio', 'assist', draft),
    save: (draft, createNew) => ipcRenderer.invoke('studio', 'save', draft, createNew),
    close: () => { void ipcRenderer.invoke('studio', 'close'); },
  };
  contextBridge.exposeInMainWorld('studio', studio);
}
