import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { WelcomeAPI, WelcomeView } from '../lib/welcome';

if (process.isMainFrame) {
  const welcome: WelcomeAPI = {
    view: () => ipcRenderer.invoke('welcome', 'view'),
    listen: (onView) => {
      const listener = (_event: IpcRendererEvent, view: WelcomeView) => onView(view);
      ipcRenderer.on('welcome:view', listener);
      return () => ipcRenderer.off('welcome:view', listener);
    },
    choose: (mode) => ipcRenderer.invoke('welcome', 'choose', mode),
    copy: () => ipcRenderer.invoke('welcome', 'copy'),
    setCharacter: (name, personality) => ipcRenderer.invoke('welcome', 'character', name, personality),
    mute: (muted) => ipcRenderer.invoke('welcome', 'mute', muted),
    studio: () => ipcRenderer.invoke('welcome', 'studio'),
    providers: () => ipcRenderer.invoke('welcome', 'providers'),
    ollama: () => ipcRenderer.invoke('welcome', 'ollama'),
    modules: () => ipcRenderer.invoke('welcome', 'modules'),
    send: (text) => ipcRenderer.invoke('welcome', 'send', text),
    cancel: () => { void ipcRenderer.invoke('welcome', 'cancel'); },
    transcribe: (samples) => ipcRenderer.invoke('welcome', 'transcribe', samples),
    speech: () => ipcRenderer.invoke('welcome', 'speech'),
  };
  contextBridge.exposeInMainWorld('welcome', welcome);
}
