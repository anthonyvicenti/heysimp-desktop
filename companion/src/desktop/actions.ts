import { isAskAction } from '../audio/ask.ts'
import { isLiveAction } from '../contracts/live.ts'
import type { HostAction, HostView, ModuleAction } from '../contracts/index.ts'

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function only(v: object, ...fields: string[]) {
  return Reflect.ownKeys(v).every(k => typeof k === 'string' && fields.includes(k))
}

// IDs are opaque handles. No action takes a file path or arbitrary command.
function id(v: unknown): v is string {
  return typeof v === 'string' && !!v.trim() && !/[\/\\\0]/.test(v)
}

// A model choice may contain an encoded namespace separator. No path is decoded here.
function handle(v: unknown) {
  return typeof v === 'string' && /^[a-z0-9_-][a-z0-9._:-]{0,255}$/i.test(v)
}

function choice(v: unknown) {
  return handle(v) || (typeof v === 'string' && v.length < 800
    && /^ollama:[a-z0-9](?:[a-z0-9._:-]|%2F)*$/i.test(v))
}

function character(v: unknown) {
  return record(v) && only(v, 'id', 'name', 'role', 'opening', 'description', 'personality', 'portrait', 'archived')
    && id(v.id) && typeof v.name === 'string' && typeof v.role === 'string' && typeof v.opening === 'string'
    && (v.description === undefined || typeof v.description === 'string')
    && (v.personality === undefined || typeof v.personality === 'string')
    && (v.portrait === undefined || id(v.portrait)) && (v.archived === undefined || typeof v.archived === 'boolean')
}

function transfer(v: unknown) {
  if (!record(v)) return false
  switch (v.kind) {
    case 'none': return only(v, 'kind')
    case 'range': return only(v, 'kind', 'from', 'to') && Number.isSafeInteger(v.from) && Number.isSafeInteger(v.to)
    case 'recap': return only(v, 'kind', 'text') && typeof v.text === 'string'
    default: return false
  }
}

function studio(v: unknown) {
  if (!record(v)) return false
  switch (v.type) {
    case 'create': case 'window': case 'blank': case 'leave': case 'apply': case 'reject': case 'project':
      return only(v, 'type')
    case 'open': return only(v, 'type', 'draftId') && handle(v.draftId)
    case 'remix': return only(v, 'type', 'installationId') && handle(v.installationId)
    case 'prepare': return only(v, 'type', 'client') && (v.client === 'Codex' || v.client === 'Claude Code')
    case 'publish': case 'return': case 'export': case 'close': case 'skill':
      return only(v, 'type', 'draftId', 'revision') && handle(v.draftId) && Number.isSafeInteger(v.revision)
    case 'save': {
      const d = v.draft
      return only(v, 'type', 'draft') && record(d) && only(d, 'draftId', 'document', 'parentDigest', 'revision')
        && handle(d.draftId) && Number.isSafeInteger(d.revision) && record(d.document)
        && (d.parentDigest === undefined || handle(d.parentDigest))
    }
    default: return false
  }
}

function library(action: unknown) {
  if (!record(action)) return false
  switch (action.type) {
    case 'import': case 'share': case 'backup': return only(action, 'type')
    case 'review':
      return only(action, 'type', 'moduleId', 'operation') && id(action.moduleId) && id(action.operation)
        && ['activate', 'disable', 'remove', 'rollback', 'restore'].includes(action.operation)
    case 'confirm':
      return only(action, 'type', 'previewId', 'mode', 'grants') && id(action.previewId)
        && id(action.mode) && ['standard', 'character', 'text'].includes(action.mode)
        && Array.isArray(action.grants) && action.grants.length <= 64 && action.grants.every(id)
        && new Set(action.grants).size === action.grants.length
    case 'alternative':
      return only(action, 'type', 'previewId', 'choiceId') && id(action.previewId) && id(action.choiceId)
    case 'cancel': return only(action, 'type', 'previewId') && id(action.previewId)
    default: return false
  }
}

export function isHostAction(v: unknown): v is HostAction {
  // The isolated renderer has its own Object prototype. Check ownership, not realm identity.
  if (!record(v) || !Object.hasOwn(v, 'type') || !Object.hasOwn(v, 'revision') || !Object.hasOwn(v, 'id')
    || !id(v.id) || typeof v.revision !== 'number'
    || !Number.isSafeInteger(v.revision) || v.revision < 0) return false
  const fields = (...extra: string[]) => extra.every(key => Object.hasOwn(v, key))
    && only(v, 'id', 'revision', 'type', ...extra)
  switch (v.type) {
    case 'checkText': case 'revokePhone': return fields()
    case 'firstSend':
      return fields('sceneId', 'offerId', 'choiceId', 'text') && handle(v.sceneId) && handle(v.offerId)
        && choice(v.choiceId) && typeof v.text === 'string' && !!v.text.trim()
    case 'reviewSetup': case 'approveSetup': return fields('offerId') && handle(v.offerId)
    case 'cancelSetup': case 'removeSetup': return fields('operationId') && handle(v.operationId)
    case 'hearReply': return fields('turnId') && handle(v.turnId)
    case 'playOnce': return fields('turnId', 'voiceId') && handle(v.turnId) && handle(v.voiceId)
    case 'autoplay': return fields('enabled') && typeof v.enabled === 'boolean'
    case 'dictate':
      return fields('phase', 'operationId') && handle(v.operationId) && typeof v.phase === 'string'
        && ['enable', 'press', 'release', 'cancel', 'revoke'].includes(v.phase)
    case 'allowPhone':
      return fields('sceneId', 'mode') && handle(v.sceneId) && (v.mode === 'browser' || v.mode === 'android')
    case 'disconnectServices': case 'showCatalog': case 'restorePurchase':
    case 'sample': case 'closeSample': case 'previewSetup': case 'checkDevices': case 'importAssets':
    case 'retryOpen': case 'older': case 'stop': case 'previewRestore': case 'cancelBackup': case 'cancelSwitch':
      return fields()
    case 'starter': return fields('starterId') && handle(v.starterId)
    case 'importPortrait': return fields()
    case 'askMic': return fields('action') && isAskAction(v.action)
    case 'catalog': {
      const a = v.action
      if (!fields('action') || !record(a)) return false
      if (a.type === 'load') return only(a, 'type','qualifiedId','edition','installationId') && handle(a.qualifiedId)
        && typeof a.edition === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(a.edition)
        && (a.installationId === undefined || handle(a.installationId))
      return only(a,'type') && (a.type === 'refresh' || a.type === 'cancel' || a.type === 'dismiss')
    }
    case 'live': return fields('action') && isLiveAction(v.action)
    case 'studio': return fields('action') && studio(v.action)
    case 'module': return fields('action') && isModuleAction(v.action)
    case 'library': return fields('action') && library(v.action)
    case 'watch':
      return fields('action') && record(v.action) && only(v.action, 'type', 'runId') && id(v.action.runId)
        && id(v.action.type) && ['allow', 'decline', 'stop', 'retry', 'revoke', 'mute', 'unmute'].includes(v.action.type)
    case 'navigate':
      return fields('screen') && (v.screen === 'setup' || v.screen === 'chat' || v.screen === 'character' || v.screen === 'library')
    case 'reviewListing': case 'selectWriter': case 'retryInstall': return fields('choiceId') && id(v.choiceId)
    case 'selectVoice':
      return fields('voice') && record(v.voice) && (
        (v.voice.mode === 'off' && only(v.voice, 'mode')) ||
        (v.voice.mode === 'on' && only(v.voice, 'mode', 'voiceId') && id(v.voice.voiceId)))
    case 'testVoice': return fields('voiceId') && id(v.voiceId)
    case 'localOnly': return fields('enabled') && typeof v.enabled === 'boolean'
    case 'draft': case 'send': return fields('text') && typeof v.text === 'string'
    case 'manualReply':
      return fields('turnId', 'text') && id(v.turnId) && typeof v.text === 'string' && !!v.text.trim()
    case 'revokeStory': return fields('writerId') && id(v.writerId)
    case 'retrySave': case 'checkSession': case 'retrySend': case 'replay': return fields('turnId') && id(v.turnId)
    case 'newScene': return fields('characterId', 'title') && id(v.characterId) && typeof v.title === 'string'
    case 'selectScene': case 'deleteScene': return fields('sceneId') && id(v.sceneId)
    case 'archiveCharacter': case 'selectCharacter': return fields('characterId') && id(v.characterId)
    case 'saveCharacter': return fields('character') && character(v.character)
    case 'savePins':
      return fields('pins') && Array.isArray(v.pins) && v.pins.every((p: unknown) =>
        record(p) && only(p, 'id', 'text', 'approved') && id(p.id)
        && typeof p.text === 'string' && typeof p.approved === 'boolean')
    case 'previewSwitch': return fields('writerId', 'transfer') && id(v.writerId) && transfer(v.transfer)
    case 'confirmSwitch': return fields('writerId') && id(v.writerId)
    case 'previewExport': return fields('sceneIds') && Array.isArray(v.sceneIds) && v.sceneIds.every(id)
    case 'confirmBackup': return fields('previewId') && id(v.previewId)
    default: return false
  }
}

function plainText(value: unknown, max: number) {
  return typeof value === 'string' && value.length <= max && !value.includes('\0')
}

export function isModuleAction(v: unknown): v is ModuleAction {
  if (!record(v) || !Object.hasOwn(v, 'type')) return false
  const fields = (...keys: string[]) => only(v, 'type', ...keys) && keys.every(k => Object.hasOwn(v, k))
  const run = (...keys: string[]) => fields('runId', ...keys) && handle(v.runId)
  const evidence = (...keys: string[]) => run('snapshotId', 'revision', ...keys) && handle(v.snapshotId)
    && typeof v.revision === 'number' && Number.isSafeInteger(v.revision) && v.revision >= 0
  const mode = v.mode === 'active' || v.mode === 'quiet' || v.mode === 'review' || v.mode === 'company'
  switch (v.type) {
    case 'import': case 'importFolder': return fields()
    case 'installGithub': return fields('repo') && plainText(v.repo, 240) && !!String(v.repo).trim()
    case 'preview': case 'install': case 'cancel': return fields('reviewId') && handle(v.reviewId)
    case 'replay': case 'start': case 'update': case 'checkUpdate': case 'rollback': case 'remove': case 'reloadDev':
      return fields('installationId') && handle(v.installationId)
    case 'allow': return run('goal', 'mode') && mode && plainText(v.goal, 300)
    case 'decline': case 'askOpen': case 'correctOpen': case 'closePanel':
    case 'stop': case 'revoke': case 'next': case 'retry': case 'dismissStop': case 'finish': return run()
    case 'mode': return run('mode') && mode
    case 'mute': return run('muted') && typeof v.muted === 'boolean'
    case 'ask': return evidence('question') && plainText(v.question, 1000) && !!String(v.question).trim()
    case 'correct': return evidence('row', 'slot', 'value') && handle(v.row)
      && typeof v.slot === 'number' && Number.isInteger(v.slot) && v.slot >= 1 && v.slot <= 16
      && (v.value === null || (plainText(v.value, 120) && !!String(v.value).trim()))
    case 'correctFact': return evidence('field', 'value') && handle(v.field)
      && (v.value === null || typeof v.value === 'boolean' || Number.isFinite(v.value) || plainText(v.value, 120))
    default: return false
  }
}

/** After shape validation. The host must also recheck grants and run status at dispatch. */
export function isCurrentModuleAction(action: HostAction, view: Pick<HostView, 'revision' | 'modules'>): boolean {
  if (action.type !== 'module' || !view.modules || action.revision > view.revision) return false
  const intent = action.action
  const { run, installed, review } = view.modules
  if ('runId' in intent) {
    if (!run || intent.runId !== run.runId) return false
    if (intent.type === 'stop' || intent.type === 'revoke') return true
    if ('snapshotId' in intent) {
      const target = run.pinned ?? run.snapshot
      if (target?.snapshotId !== intent.snapshotId || target.revision !== intent.revision) return false
    }
  }
  if ('reviewId' in intent && review?.reviewId !== intent.reviewId) return false
  if ('installationId' in intent && !installed.some(item => item.installationId === intent.installationId)) return false
  return action.revision === view.revision
}
