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
  replaces?: readonly string[]
  title: string
  edition?: string
  repo?: string
  read?(): Uint8Array
  readConnector?(): StagedConnector | undefined
}

/** Only offer an in-place update for a single local copy. Catalog editions
 * have their own release channel. A user still reviews the exact new bytes. */
export function starterUpdate(starter: Starter, installed: ModulesView['installed']) {
  const exact = installed.filter(item => item.qualifiedId === starter.id && item.origin === 'local')
  if (exact.length === 1 && starter.edition && compareEditions(starter.edition, exact[0].edition) > 0) {
    return exact[0].installationId
  }
  if (exact.length === 0 && starter.replaces?.length) {
    const legacy = installed.filter(item => starter.replaces!.includes(item.qualifiedId) && item.origin === 'local')
    if (legacy.length === 1 && starter.edition && compareEditions(starter.edition, legacy[0].edition) > 0) {
      return legacy[0].installationId
    }
  }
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
    stageClearConnector?(installationId: string, opts?: { manifestDigest?: string; originRepo?: string }): void
    commitConnector?(installationId: string, preservePrevious?: boolean): void
    abortConnector?(installationId: string): void
    saveConnector?(installationId: string, staged: StagedConnector, preservePrevious?: boolean): void
    clearConnector?(installationId: string, preservePrevious?: boolean, manifestDigest?: string): void
    peekPreviousConnector?(
      installationId: string,
      expectedPreviousDigest?: string,
      previousNeedsConnector?: boolean,
      expectedPreviousConnectorSha256?: string | null,
    ): import('../contracts/index.ts').ConnectorInfo | undefined
    rollbackConnector?(
      installationId: string,
      expectedPreviousDigest?: string,
      previousNeedsConnector?: boolean,
      expectedPreviousConnectorSha256?: string | null,
    ): void
    removeConnector?(installationId: string): void
    setOriginRepo?(installationId: string, repoSlug: string): void
    getOriginRepo?(installationId: string): string | undefined
    removeOriginRepo?(installationId: string): void
    replacesFor?(qualifiedId: string): readonly string[] | undefined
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
      const conn = tools?.connectorFor?.(item.installationId, item.qualifiedId, item.digest, item.connectorSha256)
      const originRepo = tools?.getOriginRepo?.(item.installationId)
      if (!conn && !originRepo) return item
      return {
        ...item,
        ...(originRepo ? { originRepo } : {}),
        ...(conn
          ? {
              connector: {
                name: conn.label,
                size: conn.size,
                sha256: conn.sha256,
                ...(conn.source ? { source: conn.source } : {}),
                ...(conn.devSourceDir ? { devFolder: true } : {}),
              },
            }
          : {}),
      }
    })
    let rollbackConnector: import('../contracts/index.ts').ConnectorInfo | undefined
    if (state.review?.operation === 'rollback' && state.review.installationId) {
      try {
        const prev = library.previousSummary?.(state.review.installationId)
        rollbackConnector = tools?.peekPreviousConnector?.(
          state.review.installationId,
          prev?.digest,
          prev?.access.inputs.includes('connector'),
          prev?.connectorSha256,
        )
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
  function findLocalTarget(
    bytes: Uint8Array,
    opts?: { strictExisting?: boolean; originRepo?: string },
  ): { installationId: string; migrated: boolean } | undefined {
    try {
      const parsedDoc = parseDocument(bytes)
      if (parsedDoc.version !== 2) return undefined
      const qualifiedId = `${parsedDoc.publisherId}.${parsedDoc.moduleId}`
      const localInstalled = library.state().installed.filter((item) => item.origin === 'local')
      const replaces = tools?.replacesFor?.(qualifiedId) ?? []
      const checkRepo = (candidateId: string) => {
        if (!opts?.originRepo) return
        const recordedRepo = tools?.getOriginRepo?.(candidateId)
        if (recordedRepo && recordedRepo.toLowerCase() !== opts.originRepo.toLowerCase()) {
          throw Error(`Already installed from ${recordedRepo}. Remove it before installing the same module ID from ${opts.originRepo}.`)
        }
      }

      const exact = localInstalled.filter((item) => item.qualifiedId === qualifiedId)
      if (exact.length === 1) {
        const candidate = exact[0]
        checkRepo(candidate.installationId)
        // Always route an existing local qualifiedId to that installation so re-importing
        // an older or equal edition fails cleanly instead of creating a duplicate that blocks Roll back.
        return { installationId: candidate.installationId, migrated: false }
      }
      if (exact.length > 1) return undefined

      if (opts?.originRepo) {
        const repoLower = opts.originRepo.toLowerCase()
        const sameRepo = localInstalled.filter((item) => {
          const recorded = tools?.getOriginRepo?.(item.installationId)?.toLowerCase()
          if (recorded !== repoLower) return false
          const itemModuleId = item.qualifiedId.split('.').at(-1)
          return itemModuleId === parsedDoc.moduleId || replaces.includes(item.qualifiedId)
        })
        if (sameRepo.length === 1) {
          return { installationId: sameRepo[0].installationId, migrated: true }
        }
      }

      if (replaces.length > 0) {
        const legacy = localInstalled.filter((item) => replaces.includes(item.qualifiedId))
        if (legacy.length === 1) {
          const candidate = legacy[0]
          checkRepo(candidate.installationId)
          return { installationId: candidate.installationId, migrated: true }
        }
      }
    } catch (err) {
      if (opts?.originRepo && err instanceof Error && /Already installed from/.test(err.message)) {
        throw err
      }
      /* let library.preview surface validation errors */
    }
    return undefined
  }
  function preview(
    bytes: Uint8Array,
    id?: string,
    connector?: StagedConnector,
    originRepo?: string,
    opts?: { allowIdentityMigration?: boolean },
  ) {
    notice = undefined
    try {
      // Only update pendingConnector / pendingOriginRepo AFTER library.preview succeeds so a rejected
      // second preview arriving mid-review can NEVER strip the connector from the already-open review.
      library.preview(bytes, id, {
        ...opts,
        connectorSha256: connector ? connector.sha256 : null,
      })
      pendingConnector = connector
      pendingOriginRepo = originRepo
    } catch (error) {
      notice = errorMessage(error)
    }
  }
  function reviewFile(bytes: Uint8Array) {
    if (parseDocument(bytes).version !== 2) return false
    const match = findLocalTarget(bytes)
    preview(bytes, match?.installationId, undefined, undefined, { allowIdentityMigration: match?.migrated === true })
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
      const pinnedDigest = pin.digest
      const pinnedItem = library.state().installed.find((item) => item.installationId === installationId)
      const pinnedConnectorSha = pinnedItem?.connectorSha256
      setup = prepareActivity(
        {
          ...tools,
          connectorFor: tools.connectorFor
            ? (id, qid, digest, connSha) => tools.connectorFor!(
                id,
                qid,
                digest ?? pinnedDigest,
                connSha !== undefined ? connSha : pinnedConnectorSha,
              )
            : undefined,
          verifyConnectorForLaunch: tools.verifyConnectorForLaunch
            ? (id, qid, digest, connSha) => tools.verifyConnectorForLaunch!(
                id,
                qid,
                digest ?? pinnedDigest,
                connSha !== undefined ? connSha : pinnedConnectorSha,
              )
            : undefined,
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
            if ('installationId' in action) {
              let migrated = false
              try {
                const parsedDoc = parseDocument(bytes)
                const existing = library.state().installed.find((item) => item.installationId === action.installationId)
                if (parsedDoc.version === 2 && existing) {
                  const fetchedId = `${parsedDoc.publisherId}.${parsedDoc.moduleId}`
                  migrated = fetchedId !== existing.qualifiedId
                    && Boolean(tools?.replacesFor?.(fetchedId)?.includes(existing.qualifiedId))
                }
              } catch { /* let preview report validation errors */ }
              preview(bytes, action.installationId, undefined, undefined, { allowIdentityMigration: migrated })
            } else {
              const match = findLocalTarget(bytes)
              preview(bytes, match?.installationId, undefined, undefined, { allowIdentityMigration: match?.migrated === true })
            }
          }
          break
        }
        case 'importFolder': {
          const owner = ++selection
          const folder = await dialogs?.choose('project')
          if (owner !== selection || closed || !folder) return
          const loaded = readLocalModuleFolder(folder)
          const match = findLocalTarget(loaded.heymodBytes)
          preview(
            loaded.heymodBytes,
            match?.installationId,
            loaded.connector,
            undefined,
            { allowIdentityMigration: match?.migrated === true },
          )
          if (loaded.connector) {
            notice = `Loaded local module folder with executable connector (${loaded.connector.name}). Review permissions below before installing.`
          }
          break
        }
        case 'reloadDev': {
          const entry = library.state().installed.find((item) => item.installationId === action.installationId)
          if (!entry) break
          const existing = tools?.connectorFor?.(entry.installationId, entry.qualifiedId, entry.digest, entry.connectorSha256)
          if (!existing?.devSourceDir) {
            notice = 'This module was not loaded from a local Dev Mode folder.'
            break
          }
          const loaded = readLocalModuleFolder(existing.devSourceDir)
          const parsedDoc = parseDocument(loaded.heymodBytes)
          if (parsedDoc.version !== 2) {
            notice = 'The local folder does not contain a valid v2 module.'
            break
          }
          const fetchedId = `${parsedDoc.publisherId}.${parsedDoc.moduleId}`
          const migrated = fetchedId !== entry.qualifiedId
            && Boolean(tools?.replacesFor?.(fetchedId)?.includes(entry.qualifiedId))
          if (fetchedId !== entry.qualifiedId && !migrated) {
            notice = `The local folder now declares ${fetchedId} instead of ${entry.qualifiedId}. Load it as a separate module instead.`
            break
          }
          if (compareEditions(parsedDoc.edition, entry.edition) > 0) {
            preview(loaded.heymodBytes, entry.installationId, loaded.connector, undefined, { allowIdentityMigration: migrated })
            notice = `Detected edition ${parsedDoc.edition} in local folder. Review below to update.`
            break
          }
          if (fetchedId !== entry.qualifiedId) {
            notice = `The local folder declares ${fetchedId}. Increase its edition to migrate ${entry.qualifiedId}.`
            break
          }
          if (!loaded.connector) {
            notice = 'No connector file found in the local module folder.'
            break
          }
          tools?.saveConnector?.(entry.installationId, { ...loaded.connector, manifestDigest: entry.digest })
          library.setConnectorSha?.(entry.installationId, entry.digest, loaded.connector.sha256)
          notice = `Reloaded ${loaded.connector.name} from local folder (SHA-256 ${loaded.connector.sha256.slice(0, 12)}…).`
          break
        }
        case 'checkUpdate': {
          const entry = library.state().installed.find((item) => item.installationId === action.installationId)
          if (!entry) break
          const repo = tools?.getOriginRepo?.(entry.installationId)
          if (!repo) {
            notice = 'This module was not installed from GitHub. Use Update to choose a newer .heymod file.'
            break
          }
          const owner = ++selection
          const fetched = await fetchGithubModule(repo, undefined, undefined, { releaseOnly: true })
          if (owner !== selection || closed) return
          const parsedDoc = parseDocument(fetched.bytes)
          let migrated = false
          if (parsedDoc.version === 2) {
            const fetchedId = `${parsedDoc.publisherId}.${parsedDoc.moduleId}`
            if (fetchedId !== entry.qualifiedId) {
              const entryModuleId = entry.qualifiedId.split('.').at(-1)
              const declaredReplacement = Boolean(tools?.replacesFor?.(fetchedId)?.includes(entry.qualifiedId))
              if (parsedDoc.moduleId !== entryModuleId && !declaredReplacement) {
                notice = `Latest release in ${repo} declares ${fetchedId} instead of ${entry.qualifiedId}.`
                break
              }
              migrated = true
            }
            if (compareEditions(parsedDoc.edition, entry.edition) <= 0) {
              notice = `Already up to date (${entry.edition} from ${repo}).`
              break
            }
          }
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
          if (parsedDoc.version === 2 && parsedDoc.recipe.reader.inputs.includes('connector') && !stagedConnector) {
            notice = `Latest release in ${repo} requires a connector, but no matching connector asset was found.`
            break
          }
          preview(fetched.bytes, entry.installationId, stagedConnector, fetched.repo.slug, { allowIdentityMigration: migrated })
          if (library.state().review) {
            notice = stagedConnector
              ? `Update available from ${repo} with connector (${stagedConnector.name}). Review permissions below before installing.`
              : `Update available from ${repo}. Review below before installing.`
          }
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
          const match = findLocalTarget(fetched.bytes, { strictExisting: true, originRepo: fetched.repo.slug })
          if (match && !fetched.releaseTag) {
            const existing = library.state().installed.find((item) => item.installationId === match.installationId)
            const hasExistingConnector = existing && tools?.connectorFor?.(
              existing.installationId, existing.qualifiedId, existing.digest, existing.connectorSha256,
            )
            if (hasExistingConnector) {
              notice = `Could not verify a published GitHub release for ${fetched.repo.slug}. Keeping your installed edition and connector unchanged.`
              break
            }
          }
          preview(
            fetched.bytes,
            match?.installationId,
            stagedConnector,
            fetched.repo.slug,
            { allowIdentityMigration: match?.migrated === true },
          )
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
        case 'rollback': {
          pendingConnector = undefined
          pendingOriginRepo = undefined
          // Refuse rollback upfront if the previous edition's connector backup is missing, damaged, or bound to another edition.
          const prev = library.previousSummary?.(action.installationId)
          tools?.peekPreviousConnector?.(
            action.installationId,
            prev?.digest,
            prev?.access.inputs.includes('connector'),
            prev?.connectorSha256,
          )
          library.review(action.installationId, action.type)
          break
        }
        case 'cancel':
          pendingConnector = undefined
          pendingOriginRepo = undefined
          library.cancel(action.reviewId)
          break
        case 'install': {
          const reviewState = library.state().review
          const operation = reviewState?.operation
          const targetId = reviewState?.installationId
          const targetDigest = reviewState?.digest
          const connectorToSave = pendingConnector
          const originRepoToSave = pendingOriginRepo
          const prevSummary = operation === 'rollback' && targetId ? library.previousSummary?.(targetId) : undefined
          const preRollbackBytes = operation === 'rollback' && targetId ? library.readBytes?.(targetId) : undefined
          const preRollbackItem = operation === 'rollback' && targetId
            ? library.state().installed.find((item) => item.installationId === targetId)
            : undefined
          if (operation === 'rollback' && targetId) {
            // Re-verify backup integrity right before confirming so a deleted backup never reverts only the manifest.
            tools?.peekPreviousConnector?.(
              targetId,
              prevSummary?.digest,
              prevSummary?.access.inputs.includes('connector'),
              prevSummary?.connectorSha256,
            )
          }
          if (targetId && (operation === 'install' || operation === 'update')) {
            if (connectorToSave) {
              // Stage and verify connector bytes bound to the exact reviewed manifest digest before committing SQLite.
              // Keep pendingConnector & pendingOriginRepo intact on failure so retrying the open review preserves approval.
              tools?.stageConnector?.(targetId, {
                ...connectorToSave,
                ...(targetDigest ? { manifestDigest: targetDigest } : {}),
                ...(originRepoToSave ? { originRepo: originRepoToSave } : {}),
              })
            } else {
              tools?.stageClearConnector?.(targetId, {
                ...(targetDigest ? { manifestDigest: targetDigest } : {}),
                ...(originRepoToSave ? { originRepo: originRepoToSave } : {}),
              })
            }
          }
          let installedId: string
          try {
            installedId = library.confirm(action.reviewId)
          } catch (confirmErr) {
            if (targetId && (operation === 'install' || operation === 'update')) tools?.abortConnector?.(targetId)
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
              tools?.rollbackConnector?.(
                targetId,
                prevSummary?.digest,
                prevSummary?.access.inputs.includes('connector'),
                prevSummary?.connectorSha256,
              )
            } else if (connectorToSave) {
              const bound = {
                ...connectorToSave,
                ...(targetDigest ? { manifestDigest: targetDigest } : {}),
                ...(originRepoToSave ? { originRepo: originRepoToSave } : {}),
              }
              if (tools?.stageConnector && tools?.commitConnector && targetId === installedId) {
                tools.commitConnector(installedId, operation === 'update')
              } else {
                tools?.saveConnector?.(installedId, bound, operation === 'update')
              }
              // Re-verify the committed connector bytes on disk against the exact SHA-256 the user approved.
              if (tools?.connectorFor && reviewState) {
                const verified = tools.connectorFor(installedId, reviewState.qualifiedId, targetDigest, connectorToSave.sha256)
                if (!verified || verified.sha256 !== connectorToSave.sha256) {
                  throw Error('Committed connector failed approved hash verification.')
                }
              }
            } else if (operation === 'update') {
              if (tools?.stageClearConnector && tools?.commitConnector && targetId === installedId) {
                tools.commitConnector(installedId, true)
              } else {
                tools?.clearConnector?.(installedId, true, targetDigest)
              }
            } else if (operation === 'install') {
              if (tools?.stageClearConnector && tools?.commitConnector && targetId === installedId) {
                tools.commitConnector(installedId, false)
              } else {
                tools?.clearConnector?.(installedId, false, targetDigest)
              }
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
              } else if (operation === 'rollback' && preRollbackBytes) {
                const restore = library.preview(preRollbackBytes, installedId, {
                  allowIdentityMigration: true,
                  connectorSha256: preRollbackItem?.connectorSha256,
                })
                library.confirm(restore.reviewId)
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
