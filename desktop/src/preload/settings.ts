/**
 * Sandboxed preload for the unified Settings modal (`settings.html`).
 * Exposes only the typed action/snapshot bridge; no Node or filesystem access.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { SettingsAction, SettingsBridge, SettingsSnapshot } from '../lib/settingsModal';

if (process.isMainFrame) {
  const bridge: SettingsBridge = {
    act: (action: SettingsAction) => ipcRenderer.invoke('settings:action', action),
    onSnapshot(listener: (snapshot: SettingsSnapshot) => void) {
      const notify = (_event: IpcRendererEvent, snapshot: SettingsSnapshot): void => {
        listener(snapshot);
      };
      ipcRenderer.on('settings:snapshot', notify);
      return () => {
        ipcRenderer.removeListener('settings:snapshot', notify);
      };
    },
  };
  contextBridge.exposeInMainWorld('settings', bridge);
}
