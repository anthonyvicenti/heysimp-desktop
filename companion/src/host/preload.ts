import { contextBridge, ipcRenderer } from 'electron'
import { installBridge } from '../desktop/preload.ts'
import { installAudioOutput } from '../devices/preload.ts'

installBridge({ contextBridge, ipcRenderer })
installAudioOutput(ipcRenderer)
