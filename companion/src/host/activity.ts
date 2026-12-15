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
  read(): Uint8Array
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
  if (error instanceof Error && !('code' in error) && !/[/\\]/.test(error.message)) return error.message
  return 'Could not read or save the module. Check the file and available storage.'
}

/** One owner for the reviewed bytes, ephemeral permission and active edition. */
export function activityManager(
  library: ModuleLibrary,
  changed: () => void,
  dialogs?: Files,
  tools?: Omit<ActivityTools, 'lost' | 'changed'> & {
    saveConnector?(installationId: string, staged: StagedConnector): void
    removeConnector?(installationId: string): void
  },
) {
  let setup: ReturnType<typeof prepareActivity> | undefined
  let live: ReturnType<typeof prepareActivity> | undefined
  let run: ReturnType<typeof createModuleRun> | undefined
  let offer: RunView | undefined
  let pin: ReturnType<ModuleLibrary['pin']> | undefined
  let notice: string | undefined
  let pendingConnector: StagedConnector | undefined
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
    const review = state.review && pendingConnector && state.review.operation !== 'remove'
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
    notice = undefined
  }
  function preview(bytes: Uint8Array, id?: string, connector?: StagedConnector) {
    notice = undefined
    pendingConnector = connector
    try {
      library.preview(bytes, id)
    } catch (error) {
      pendingConnector = undefined
      notice = errorMessage(error)
    }
  }
  function reviewFile(bytes: Uint8Array) {
    if (parseDocument(bytes).version !== 2) return false
    preview(bytes)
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
          if (path) preview(readModuleFile(path), 'installationId' in action ? action.installationId : undefined)
          break
        }
        case 'importFolder': {
          const owner = ++selection
          const folder = await dialogs?.choose('project')
          if (owner !== selection || closed || !folder) return
          const loaded = readLocalModuleFolder(folder)
          const parsedDoc = parseDocument(loaded.heymodBytes)
          const existingLocal = parsedDoc.version === 2
            ? library.state().installed.filter(
                (item) => item.origin === 'local'
                  && item.qualifiedId === `${parsedDoc.publisherId}.${parsedDoc.moduleId}`,
              )
            : []
          const updateTarget = existingLocal.length === 1 && parsedDoc.version === 2
            && compareEditions(parsedDoc.edition, existingLocal[0].edition) > 0
            ? existingLocal[0].installationId
            : undefined
          preview(loaded.heymodBytes, updateTarget, loaded.connector)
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
          preview(fetched.bytes, undefined, stagedConnector)
          if (stagedConnector) {
            notice = `Found GitHub release with executable connector (${stagedConnector.name}). Review permissions below before installing.`
          }
          break
        }
        case 'remove':
        case 'rollback':
          library.review(action.installationId, action.type)
          break
        case 'cancel':
          pendingConnector = undefined
          library.cancel(action.reviewId)
          break
        case 'install': {
          const reviewState = library.state().review
          const operation = reviewState?.operation
          const targetId = reviewState?.installationId
          const connectorToSave = pendingConnector
          pendingConnector = undefined
          const installedId = library.confirm(action.reviewId)
          if (operation === 'remove' && targetId) {
            tools?.removeConnector?.(targetId)
          } else if (connectorToSave) {
            tools?.saveConnector?.(installedId, connectorToSave)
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
