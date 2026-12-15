import { distributor, type Link, type Registry } from '../distribution/index.ts'
import type { CatalogAction, CatalogView, Edition } from '../ui/discover/model.ts'
import type { activityManager } from './activity.ts'

export function registryController(
  activity: ReturnType<typeof activityManager>,
  config: Registry | undefined,
  changed: (message?: string) => void,
) {
  const client = config && distributor(activity.library, config, activity.checkPin)
  let working: string | undefined
  let pending: Link | undefined
  let error: string | undefined
  let retry: Edition | undefined
  let offline = false
  let sequence = 0
  function view(): CatalogView {
    return {
      ...(client?.snapshot() ?? { entries: [], expired: true }),
      enabled: !!client,
      offline,
      pending,
      working,
      error,
      retry,
    }
  }
  function cancel() {
    sequence++
    client?.cancel()
    working = error = retry = pending = undefined
  }
  function shared(link: Link) {
    if (pending || working) return false
    pending = link
    if (!client)
      error = 'This offline build cannot verify a shared link. Download the file and review it as a local copy.'
    return true
  }
  async function perform(action: CatalogAction | { type: 'confirm'; reviewId: string }) {
    if (action.type === 'cancel' || action.type === 'dismiss') {
      cancel()
      changed()
      return
    }
    if (!client || working) return
    const owner = ++sequence
    error = retry = pending = undefined
    working =
      action.type === 'load'
        ? 'Checking signature and file…'
        : action.type === 'confirm'
          ? 'Checking release again…'
          : 'Checking for releases…'
    changed()
    let message: string | undefined
    try {
      if (action.type === 'confirm') {
        await client.confirm(action.reviewId)
        message = 'Installed · Off. Starting requires a separate review.'
      } else if (action.type === 'load') {
        await client.load(action, action.installationId)
      } else await client.refresh()
      if (sequence === owner) offline = false
    } catch (failure) {
      if (sequence !== owner) return
      const detail = failure instanceof Error ? failure.message : ''
      error =
        /^(Release unavailable|Stale catalog|Cannot verify|The requested|The release|This release|The downloaded|This catalog|The listing|Incompatible|Finish your)/.test(
          detail,
        )
          ? detail
          : 'Cannot complete the catalog check. Retry or import a local file. Installed editions are still available.'
      offline = error.startsWith('Cannot complete')
      if (action.type === 'load')
        retry = { qualifiedId: action.qualifiedId, edition: action.edition, installationId: action.installationId }
    } finally {
      if (sequence === owner) {
        working = undefined
        changed(message)
      }
    }
  }
  return { perform, cancel, shared, view, busy: () => !!working }
}
