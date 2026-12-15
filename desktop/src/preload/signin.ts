/** What the sign-in window may ask of the main process. Its password goes there and nowhere else. */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

import type { SignInBridge, SignInEvent } from '../lib/ipc';

const bridge: SignInBridge = {
  ready: (): void => ipcRenderer.send('signin:ready'),
  google: (): void => ipcRenderer.send('signin:google'),
  password: (email: string, password: string): void =>
    ipcRenderer.send('signin:password', String(email), String(password)),
  cancel: (): void => ipcRenderer.send('signin:cancel'),
  onEvent: (handler: (event: SignInEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: SignInEvent): void => handler(payload);
    ipcRenderer.on('signin:event', listener);
    return () => {
      ipcRenderer.removeListener('signin:event', listener);
    };
  },
};

contextBridge.exposeInMainWorld('signin', bridge);
