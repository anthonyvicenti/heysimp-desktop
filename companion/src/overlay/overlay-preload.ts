import { contextBridge, ipcRenderer } from 'electron'
import { installOverlayBridge } from './bridge.ts'

installOverlayBridge(contextBridge, ipcRenderer)
