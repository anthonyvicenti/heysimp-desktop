import type { AdviserState, Client } from '../advisers/index.ts'
import type { ReaderInput, ReaderSetting, ReaderTarget } from './modules.ts'

export interface ByokView {
  readonly url: string
  readonly host: string
  readonly model: string
  readonly hasKey: boolean
  readonly local: boolean
}

export type LiveAction =
  | { type: 'dismiss' | 'local' | 'account' | 'byokSaved' | 'forgetByok' | 'check' | 'copyPrompt' | 'disconnect' | 'refreshWindows' }
  | { type: 'connect'; client: Client; scope: 'activity' }
  | { type: 'byok'; url: string; model: string; apiKey: string; remember?: boolean }
  | { type: 'confirm'; peer: string }
  | {
      type: 'choose'
      input: 'image' | 'window' | 'sample' | 'connector'
      model: string
      speech: boolean
      persona: boolean
      preferredWindow?: string
      settings?: Readonly<Record<string, boolean | number | string>>
    }
export interface LiveView {
  title: string
  /** Choosing this PC, HeySimp account, BYOK, or confirming the current agent unlocks setup, never capture. */
  mode?: 'local' | 'agent' | 'byok' | 'account'
  moduleId?: string
  connector?: { available: boolean; label: string; source?: string; sha256?: string }
  connectorSettings?: readonly ReaderSetting[]
  account?: { available: boolean; label: string }
  savedByok?: ByokView
  canSaveByok?: boolean
  target?: ReaderTarget
  detectedWindows?: readonly string[]
  byok?: ByokView
  models: readonly string[]
  inputs: readonly ReaderInput[]
  window: { available: boolean; reason: string }
  voice?: string
  hasReferences: boolean
  references?: string[]
  message?: string
  agent?: AdviserState & { client: Client; prompt?: string; copied?: boolean; version?: string }
  reconnect?: Client
  waiting: boolean
}
const CLIENTS: readonly unknown[] = ['Codex', 'Claude Code', 'Antigravity']
function isSettingsMap(value: unknown): boolean {
  if (value === undefined) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Reflect.ownKeys(value)
  if (keys.length > 12) return false
  const record = value as Record<string, unknown>
  return keys.every((key) => {
    if (typeof key !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(key) || Object.hasOwn(Object.prototype, key)) {
      return false
    }
    const item = record[key]
    return typeof item === 'boolean'
      || (typeof item === 'number' && Number.isFinite(item))
      || (typeof item === 'string' && item.length <= 260 && !item.includes('\0'))
  })
}
export function isLiveAction(input: unknown): input is LiveAction {
  if (!input || typeof input !== 'object') return false
  const v = input as Record<string, unknown>
  const exact = (...fields: string[]) =>
    Reflect.ownKeys(v).length === fields.length + 1 && ['type', ...fields].every((k) => Object.hasOwn(v, k))
  switch (v.type) {
    case 'dismiss':
    case 'local':
    case 'account':
    case 'byokSaved':
    case 'forgetByok':
    case 'copyPrompt':
    case 'disconnect':
    case 'check':
    case 'refreshWindows':
      return exact()
    case 'connect':
      return exact('client', 'scope') && v.scope === 'activity' && CLIENTS.includes(v.client)
    case 'byok': {
      const optionalRemember = Object.hasOwn(v, 'remember') ? ['remember'] : []
      return (
        exact('url', 'model', 'apiKey', ...optionalRemember) &&
        typeof v.url === 'string' && v.url.length <= 512 &&
        typeof v.model === 'string' && v.model.length <= 160 &&
        typeof v.apiKey === 'string' && v.apiKey.length <= 512 &&
        (!Object.hasOwn(v, 'remember') || typeof v.remember === 'boolean')
      )
    }
    case 'confirm':
      return exact('peer') && typeof v.peer === 'string' && /^[a-f0-9]{8}$/.test(v.peer)
    case 'choose': {
      const optionalFields = [
        ...(Object.hasOwn(v, 'preferredWindow') ? ['preferredWindow'] : []),
        ...(Object.hasOwn(v, 'settings') ? ['settings'] : []),
      ]
      const validKeys = exact('input', 'model', 'speech', 'persona', ...optionalFields)
      return (
        validKeys &&
        (v.input === 'image' || v.input === 'window' || v.input === 'sample' || v.input === 'connector') &&
        typeof v.speech === 'boolean' &&
        typeof v.persona === 'boolean' &&
        typeof v.model === 'string' &&
        v.model.length <= 512 &&
        (!Object.hasOwn(v, 'preferredWindow') || v.preferredWindow === undefined || (typeof v.preferredWindow === 'string' && v.preferredWindow.length <= 160)) &&
        (!Object.hasOwn(v, 'settings') || isSettingsMap(v.settings))
      )
    }
    default:
      return false
  }
}
