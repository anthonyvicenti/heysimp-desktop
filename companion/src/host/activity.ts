import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { ActivityRoute, ModuleAction, ModulesView, RunView } from '../contracts/index.ts'
import type { ModuleLibrary } from '../library/index.ts'
import { createModuleRun, replayModule } from '../activities/module.ts'
import { compareEditions, PackError, parseDocument } from '../packs/index.ts'
import { prepareActivity, type ActivityTools } from './live.ts'
import type { LiveAction } from '../contracts/live.ts'
import { readModuleFile } from './modules.ts'
import { downloadGithubConnector, fetchGithubModule } from './githubInstall.ts'
import { connectorSha256, readLocalModuleFolder, type StagedConnector } from '../connectors/store.ts'
import type { Files } from './files.ts'

export interface Starter {
  id: string
  title: string
  edition?: string
  repo?: string
  read(): Uint8Array
  readConnector?(): StagedConnector | undefined
}

/** Only offer an in-place update for a single local copy. Catalog editions
 * have their own release channel. A user still reviews the exact new bytes. */
export function starterUpdate(starter: Starter, installed: ModulesView['installed']) {
  const copies = installed.filter(item => item.qualifiedId === starter.id && item.origin === 'local')
  if (starter.edition && copies.length === 1 && compareEditions(starter.edition, copies[0].edition) > 0)
    return copies[0].installationId
}

function errorMessage(error: unknown) {
  if (error instanceof PackError) return error.message
  if (error instanceof Error && !('code' in error) && !/[\\]|(?:^|\s)\/|^[a-zA-Z]:/.test(error.message)) {
    return error.message
  }
  return 'Could not read or save the module. Check the file and available storage.'
}

/** One owner for the reviewed bytes, ephemeral permission and active edition. */
export function activityManager(
  library: ModuleLibrary,
  changed: () => void,
  dialogs?: Files,
  tools?: Omit<ActivityTools, 'lost' | 'changed'> & {
    stageConnector?(installationId: string, staged: StagedConnector): void
    commitConnector?(installationId: string, preservePrevious?: boolean): void
    abortConnector?(installationId: string): void
    saveConnector?(installationId: string, staged: StagedConnector, preservePrevious?: boolean): void
    clearConnector?(installationId: string, preservePrevious?: boolean): void
    peekPreviousConnector?(installationId: string): import('../contracts/index.ts').ConnectorInfo | undefined
    rollbackConnector?(installationId: string): void
    removeConnector?(installationId: string): void
    setOriginRepo?(installationId: string, repoSlug: string): void
    getOriginRepo?(installationId: string): string | undefined
    removeOriginRepo?(installationId: string): void
  },
) {
  let setup: ReturnType<typeof prepareActivity> | undefined
  let live: ReturnType<typeof prepareActivity> | undefined
  let run: ReturnType<typeof createModuleRun> | undefined
  let offer: RunView | undefined
  let pin: ReturnType<ModuleLibrary['pin']> | undefined
  let notice: string | undefined
  let pendingConnector: StagedConnector | undefined
  let pendingOriginRepo: string | undefined
  let fields: RunView['fieldTypes']
  let generation = 0
  let routes: ActivityRoute[] = []
  let limits: string | undefined
  let closed = false
  let selection = 0

  function view(): ModulesView {
    const state = library.state()
    const current = offer ?? run?.view()
    const details = live?.details()
    const running = current?.status === 'running'
    const paused = running && details?.paused
    const hint = running && (details?.message || details?.agent?.label)
    const installed = state.installed.map((item) => {
      const conn = tools?.connectorFor?.(item.installationId, item.qualifiedId)
      if (!conn) return item
      return {
        ...item,
        connector: {
          name: conn.label,
          size: conn.size,
          sha256: conn.sha256,
          ...(conn.source ? { source: conn.source } : {}),
          ...(conn.devSourceDir ? { devFolder: true } : {}),
        },
      }
    })
    let rollbackConnector: import('../contracts/index.ts').ConnectorInfo | undefined
    if (state.review?.operation === 'rollback' && state.review.installationId) {
      try {
        rollbackConnector = tools?.peekPreviousConnector?.(state.review.installationId)
      } catch {
        rollbackConnector = undefined
      }
    }
    const review = state.review && pendingConnector && state.review.operation !== 'remove' && state.review.operation !== 'rollback'
      ? {
          ...state.review,
          connector: {
            name: pendingConnector.name,
            size: pendingConnector.bytes.byteLength,
            sha256: pendingConnector.sha256,
            source: pendingConnector.source,
            ...(pendingConnector.devSourceDir ? { devFolder: true } : {}),
          },
        }
      : state.review && rollbackConnector
        ? { ...state.review, connector: rollbackConnector }
        : state.review
    return {
      installed,
      ...(review ? { review } : {}),
      notice: notice || hint || undefined,
      run: current && {
        ...current,
        routes,
        ...(running && { limits: limits ?? current.limits }),
        ...(running && details?.canChoosePicture && { canChoosePicture: true }),
        ...(running && details?.adviserLabel && { adviserLabel: details.adviserLabel }),
        ...(running && details?.externalAdviser && { externalAdviser: true }),
        ...((!live || details?.offline) && { offline: true }),
        ...(running && typeof details?.framesRead === 'number' && { framesRead: details.framesRead }),
        fieldTypes: fields,
        captionsOnly: !routes.some((r) => r.operation === 'voice') && !details?.hasDesktopVoice,
        ...(paused && {
          snapshot: undefined,
          caption: undefined,
          notes: undefined,
          reason: details.message ? undefined : 'Paused. Bring the selected window back into view.',
        }),
        ...(current.status === 'review' && { references: details?.references }),
      },
    }
  }
  function busy() {
    const status = offer?.status ?? run?.view().status
    return !!setup || (!!status && status !== 'stopped' && status !== 'unconfirmed')
  }
  function release() {
    pin?.release()
    pin = undefined
    routes = []
    limits = undefined
  }
  function stop(message?: string) {
    selection++
    if (offer || setup) {
      const pending = setup ?? live
      setup = live = undefined
      offer = undefined
      pending?.release()
      release()
    }
    run?.stop(message)
  }
  function cancel() {
    selection++
    const review = library.state().review
    if (review) library.cancel(review.reviewId)
    if (offer || setup) stop()
    pendingConnector = undefined
    pendingOriginRepo = undefined
    notice = undefined
  }
  function findLocalTarget(bytes: Uint8Array, opts?: { strictExisting?: boolean; originRepo?: string }): string | undefined {
    try {
      const parsedDoc = parseDocument(bytes)
      if (parsedDoc.version !== 2) return undefined
      const qualifiedId = `${parsedDoc.publisherId}.${parsedDoc.moduleId}`
      const existingLocal = library.state().installed.filter(
        (item) => item.origin === 'local' && item.qualifiedId === qualifiedId,
      )
      if (existingLocal.length !== 1) return undefined
      const candidate = existingLocal[0]
      if (opts?.originRepo) {
        const recordedRepo = tools?.getOriginRepo?.(candidate.installationId)
        if (recordedRepo && recordedRepo.toLowerCase() !== opts.originRepo.toLowerCase()) {
          throw Error(`Already installed from ${recordedRepo}. Remove it before installing the same module ID from ${opts.originRepo}.`)
        }
      }
      if (opts?.strictExisting || compareEditions(parsedDoc.edition, candidate.edition) > 0) {
        return candidate.installationId
      }
    } catch (err) {
      if (opts?.originRepo && err instanceof Error && /Already installed from/.test(err.message)) {
        throw err
      }
      /* let library.preview surface validation errors */
    }
    return undefined
  }
  function preview(bytes: Uint8Array, id?: string, connector?: StagedConnector, originRepo?: string) {
    notice = undefined
    pendingConnector = connector
    pendingOriginRepo = originRepo
    try {
      library.preview(bytes, id)
    } catch (error) {
      pendingConnector = undefined
      pendingOriginRepo = undefined
      notice = errorMessage(error)
    }
  }
  function reviewFile(bytes: Uint8Array) {
    if (parseDocument(bytes).version !== 2) return false
    preview(bytes, findLocalTarget(bytes))
    return true
  }
  function propose(installationId: string, configure = false) {
    if (busy()) throw Error('Finish the current activity first.')
    live?.disconnect()
    pin = library.pin(installationId)
    const { document } = pin.plan
    fields = Object.fromEntries(Object.entries(document.recipe.reader.fields).map(([key, f]) => [key, f.type]))
    run = undefined
    generation++
    live = undefined
    if (configure && tools) {
      const runId = randomUUID()
      setup = prepareActivity(
        {
          ...tools,
          changed,
          lost(reason) {
            if (run?.view().runId === runId || offer?.runId === runId || setup === session) {
              stop(reason)
              notice = reason
              changed()
            }
          },
        },
        { runId, generation, installationId, plan: pin.plan },
      )
      const session = setup
      return
    }
    offer = {
      installationId,
      runId: randomUUID(),
      source: document.title + ' · Scripted replay',
      status: 'pending',
      input: 'sample',
      mode: 'company',
      muted: true,
      limits: 'Invented readings and scripted replies. Free, muted and offline. Ends on Finish, Stop or quit.',
    }
  }
  function approve(action: Extract<ModuleAction, { type: 'allow' }>) {
    if (!offer || action.runId !== offer.runId || !pin) return
    if (!pin.valid()) {
      stop()
      throw Error('This copy is unavailable. Review its status in Modules.')
    }
    const { installationId, runId, source, input } = offer
    const selected = pin
    if (live) {
      try {
        const result = live.begin(action.mode, action.goal.trim(), release)
        offer = undefined
        run = result.active
        result.start()
      } catch {
        const retry = 'Setup changed. Start again to review access for this activity.'
        stop(retry)
        throw Error(retry)
      }
      return
    }
    offer = undefined
    run = createModuleRun({
      plan: selected.plan,
      runId,
      installationId,
      source,
      sourceId: randomUUID(),
      generation,
      input,
      mode: action.mode,
      goal: action.goal.trim(),
      now: () => performance.now(),
      changed,
      release,
    })
  }

  async function configure(action: LiveAction) {
    const current = setup
    if (!current || closed) return
    if (action.type === 'dismiss') {
      stop()
      changed()
      return
    }
    const ready = await current.act(action)
    if (current !== setup || closed || !ready) return
    live = current
    setup = undefined
    offer = ready
    routes = ready.routes
    limits = ready.limits
    changed()
  }
  async function act(action: ModuleAction) {
    if (closed) return
    notice = undefined
    try {
      switch (action.type) {
        case 'import':
        case 'update': {
          const owner = ++selection
          const path = await dialogs?.choose('setup')
          if (owner !== selection || closed) return
          if (path) {
            const bytes = readModuleFile(path)
            const target = 'installationId' in action ? action.installationId : findLocalTarget(bytes)
            preview(bytes, target)
          }
          break
        }
        case 'importFolder': {
          const owner = ++selection
          const folder = await dialogs?.choose('project')
          if (owner !== selection || closed || !folder) return
          const loaded = readLocalModuleFolder(folder)
          preview(loaded.heymodBytes, findLocalTarget(loaded.heymodBytes), loaded.connector)
          if (loaded.connector) {
            notice = `Loaded local module folder with executable connector (${loaded.connector.name}). Review permissions below before installing.`
          }
          break
        }
        case 'reloadDev': {
          const entry = library.state().installed.find((item) => item.installationId === action.installationId)
          if (!entry) break
          const existing = tools?.connectorFor?.(entry.installationId, entry.qualifiedId)
          if (!existing?.devSourceDir) {
            notice = 'This module was not loaded from a local Dev Mode folder.'
            break
          }
          const loaded = readLocalModuleFolder(existing.devSourceDir)
          const parsedDoc = parseDocument(loaded.heymodBytes)
          if (parsedDoc.version === 2 && compareEditions(parsedDoc.edition, entry.edition) > 0) {
            preview(loaded.heymodBytes, entry.installationId, loaded.connector)
            notice = `Detected edition ${parsedDoc.edition} in local folder. Review below to update.`
            break
          }
          if (!loaded.connector) {
            notice = 'No connector file found in the local module folder.'
            break
          }
          tools?.saveConnector?.(entry.installationId, loaded.connector)
          notice = `Reloaded ${loaded.connector.name} from local folder (SHA-256 ${loaded.connector.sha256.slice(0, 12)}…).`
          break
        }
        case 'installGithub': {
          const owner = ++selection
          const fetched = await fetchGithubModule(action.repo)
          if (owner !== selection || closed) return
          let stagedConnector: StagedConnector | undefined
          if (fetched.connectorAsset) {
            const bytes = await downloadGithubConnector(fetched.connectorAsset.url)
            if (owner !== selection || closed) return
            stagedConnector = {
              bytes,
              name: fetched.connectorAsset.name,
              sha256: connectorSha256(bytes),
              source: `${fetched.repo.slug}${fetched.releaseTag ? `@${fetched.releaseTag}` : ''}`,
            }
          }
          preview(fetched.bytes, findLocalTarget(fetched.bytes, { strictExisting: true, originRepo: fetched.repo.slug }), stagedConnector, fetched.repo.slug)
          if (stagedConnector && library.state().review) {
            notice = `Found GitHub release with executable connector (${stagedConnector.name}). Review permissions below before installing.`
          }
          break
        }
        case 'remove':
          pendingConnector = undefined
          pendingOriginRepo = undefined
          library.review(action.installationId, action.type)
          break
        case 'rollback':
          pendingConnector = undefined
          pendingOriginRepo = undefined
          // Refuse rollback upfront if the previous edition's connector backup is missing or damaged.
          tools?.peekPreviousConnector?.(action.installationId)
          library.review(action.installationId, action.type)
          break
        case 'cancel':
          pendingConnector = undefined
          pendingOriginRepo = undefined
          library.cancel(action.reviewId)
          break
        case 'install': {
          const reviewState = library.state().review
          const operation = reviewState?.operation
          const targetId = reviewState?.installationId
          const connectorToSave = pendingConnector
          const originRepoToSave = pendingOriginRepo
          if (operation === 'rollback' && targetId) {
            // Re-verify backup integrity right before confirming so a deleted backup never reverts only the manifest.
            tools?.peekPreviousConnector?.(targetId)
          }
          if (connectorToSave && targetId && (operation === 'install' || operation === 'update')) {
            // Stage and verify connector bytes before committing the manifest.
            // Keep pendingConnector & pendingOriginRepo intact on failure so retrying the open review preserves approval.
            tools?.stageConnector?.(targetId, connectorToSave)
          }
          let installedId: string
          try {
            installedId = library.confirm(action.reviewId)
          } catch (confirmErr) {
            if (connectorToSave && targetId) tools?.abortConnector?.(targetId)
            throw confirmErr
          }
          // Manifest is now committed (review consumed): clear staged review state and apply matching connector transition.
          pendingConnector = undefined
          pendingOriginRepo = undefined
          try {
            if (operation === 'remove' && targetId) {
              tools?.removeConnector?.(targetId)
              tools?.removeOriginRepo?.(targetId)
            } else if (operation === 'rollback' && targetId) {
              tools?.rollbackConnector?.(targetId)
            } else if (connectorToSave) {
              if (tools?.stageConnector && tools?.commitConnector && targetId === installedId) {
                tools.commitConnector(installedId, operation === 'update')
              } else {
                tools?.saveConnector?.(installedId, connectorToSave, operation === 'update')
              }
            } else if (operation === 'update') {
              tools?.clearConnector?.(installedId, true)
            } else if (operation === 'install') {
              tools?.clearConnector?.(installedId, false)
            }
          } catch (connectorErr) {
            if (targetId) tools?.abortConnector?.(targetId)
            // commitStaged/save/rollback guarantee prior active connector files remain untouched on error.
            // Revert only the just-committed manifest so the last working (manifest, connector) pair stays intact!
            try {
              if (operation === 'update') {
                const rb = library.review(installedId, 'rollback')
                library.confirm(rb.reviewId)
              } else if (operation === 'install') {
                const rm = library.review(installedId, 'remove')
                library.confirm(rm.reviewId)
                tools?.removeConnector?.(installedId)
              }
            } catch { /* best-effort manifest restore */ }
            throw connectorErr
          }
          if (originRepoToSave && (operation === 'install' || operation === 'update')) {
            tools?.setOriginRepo?.(installedId, originRepoToSave)
          }
          notice =
            operation === 'remove'
              ? 'Removed. Your conversations and drafts are unchanged.'
              : connectorToSave
                ? `Saved on this PC with connector (${connectorToSave.name}, SHA-256 ${connectorToSave.sha256.slice(0, 12)}…). Starting an activity requires your permission.`
                : 'Saved on this PC. Starting an activity requires your permission.'
          break
        }
        case 'preview': {
          const timeline = replayModule(library.inspect(action.reviewId))
          notice = timeline
            .slice(0, 12)
            .map((t) => t.step + 1 + '. ' + (t.caption ?? t.reason) + (t.ok ? '' : ' (unexpected outcome)'))
            .join('  ')
          break
        }
        case 'dismissStop': {
          if (run?.view().status !== 'unconfirmed' || run.view().runId !== action.runId) return
          live?.disconnect()
          run = live = undefined
          notice = 'Local access ended. The last remote stop was not confirmed.'
          break
        }
        case 'mute':
          if (!routes.some((r) => r.operation === 'voice') && !live?.details().hasDesktopVoice) {
            notice = 'Captions only for this run. Choose a voice before starting.'
            break
          }
          if (run?.act(action)) return
          break
        case 'start':
          propose(action.installationId, true)
          break
        case 'replay':
          propose(action.installationId)
          break
        case 'allow':
          approve(action)
          break
        case 'next':
          if (run?.view().runId === action.runId && run.view().status === 'running' &&
              run.view().input === 'image' && live?.details().canChoosePicture) {
            await live.nextPicture()
            return
          }
          if (run?.act(action)) return
          break
        case 'decline':
        case 'stop':
        case 'revoke':
          if (offer?.runId === action.runId) stop()
          else if (run?.act(action)) return
          break
        default:
          if (run?.act(action)) return
          notice = 'This reading changed or is unavailable. Check the current facts and try again.'
      }
    } catch (error) {
      notice = errorMessage(error)
    }
    changed()
  }
  return {
    library,
    view,
    act,
    reviewFile,
    preview,
    cancel,
    stop,
    busy,
    checkPin() {
      if (pin && !pin.valid()) {
        notice = 'This edition was revoked. The activity ended and local access is off.'
        stop(notice)
        changed()
      }
    },
    configure,
    setup: () => setup?.view(),
    askDirect(question: string, opts?: { silent?: boolean; timeoutMs?: number }) {
      if (!run) return Promise.resolve({ status: 'unavailable' as const, reason: 'No active module.' })
      return run.askDirect(question, opts)
    },
    close() {
      closed = true
      cancel()
      stop()
      live?.disconnect()
    },
  }
}
