import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ModelsBridge } from '../lib/models';

const bridge: ModelsBridge = {
  act: (action) => ipcRenderer.invoke('models:action', action),
  progress(listener) {
    const notify = (_event: IpcRendererEvent, phase: string) => listener(phase);
    ipcRenderer.on('models:progress', notify);
    return () => { ipcRenderer.removeListener('models:progress', notify); };
  },
};
contextBridge.exposeInMainWorld('models', bridge);
