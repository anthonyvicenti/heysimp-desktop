import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeByokConfig, type ByokConfig, type ByokSummary } from './byok.ts'

export interface SecretSealer {
  available(): boolean
  seal(plain: string): Buffer
  open(sealed: Buffer): string
}

export interface ByokStore {
  readonly canSave: boolean
  load(): { config: ByokConfig; summary: ByokSummary } | undefined
  save(config: ByokConfig): ByokSummary
  clear(): void
}

/** Encrypted OS-keychain store for optional saved BYOK settings (never written in plaintext). */
export function byokStore(profileDir: string, sealer?: SecretSealer): ByokStore {
  const filePath = join(profileDir, 'byok.sealed')
  const canSave = Boolean(sealer?.available())

  function load(): { config: ByokConfig; summary: ByokSummary } | undefined {
    if (!canSave || !sealer || !existsSync(filePath)) return undefined
    try {
      const sealed = readFileSync(filePath)
      const plain = sealer.open(sealed)
      const parsed = JSON.parse(plain) as Partial<ByokConfig>
      if (typeof parsed.url !== 'string' || typeof parsed.model !== 'string' || typeof parsed.apiKey !== 'string') {
        return undefined
      }
      return normalizeByokConfig({ url: parsed.url, model: parsed.model, apiKey: parsed.apiKey })
    } catch {
      return undefined
    }
  }

  function save(config: ByokConfig): ByokSummary {
    if (!canSave || !sealer) throw Error('OS keychain encryption is unavailable on this computer.')
    const normalized = normalizeByokConfig(config)
    mkdirSync(profileDir, { recursive: true, mode: 0o700 })
    const sealed = sealer.seal(JSON.stringify(normalized.config))
    writeFileSync(filePath, sealed, { mode: 0o600 })
    return normalized.summary
  }

  function clear(): void {
    try {
      rmSync(filePath, { force: true })
    } catch { /* ignore */ }
  }

  return { canSave, load, save, clear }
}
