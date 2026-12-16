import { ConversationNavigation } from '../ui/navigation/index.ts'
import type { DesktopBridge } from '../desktop/index.ts'
import type { Dispatch, HostView, Intent } from '../contracts/index.ts'
import { button } from '../ui/base/index.ts'
import { SetupView, portrait } from '../ui/setup/index.ts'
import { Discover } from '../ui/discover/index.ts'
import { askControl } from '../ui/stage/ask.ts'
import { creatorView } from './creatorView.ts'
import { ModuleShelf } from '../ui/library/modules.ts'
import { LibraryView, type LibraryState } from '../ui/library/index.ts'
import { ActivityIndicatorView, ActivityDetailsView } from '../ui/activities/index.ts'
import { ChatView } from '../ui/chat/index.ts'
import { CharacterView } from '../ui/characters/index.ts'
import { StageView } from '../ui/stage/index.ts'
import { backupView } from './backupView.ts'
import { storyView } from './storyView.ts'

export function mount(root: HTMLElement, bridge: DesktopBridge) {
  const doc = root.ownerDocument
  const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : undefined)
  const embedded = new URLSearchParams(win?.location?.search ?? '').get('embedded') === '1'
  if (embedded) {
    doc.title = 'HeySimp · Modules'
    root.dataset.embedded = '1'
  }
  const bar = doc.createElement('header')
  bar.className = 'masthead'
  const brand = doc.createElement('strong')
  brand.textContent = embedded ? 'HeySimp · Modules' : 'Open Companion'
  const nav = doc.createElement('nav')
  if (embedded) nav.hidden = true
  const notice = doc.createElement('div')
  notice.className = 'notice'
  notice.setAttribute('role', 'status')
  const main = doc.createElement('main')
  const assets = doc.createElement('aside')
  assets.className = 'assets'
  bar.append(brand, nav)
  const indicator = doc.createElement('aside')
  const details = doc.createElement('aside')
  indicator.className = details.className = 'watcher'
  root.replaceChildren(bar, notice, indicator, details, main, assets)
  let previous: HostView | undefined
  let page: ReturnType<typeof SetupView> | undefined
  let redirectedToLibrary = false
  const slot = doc.createElement('div')
  slot.className = 'portrait-slot'
  const stage = embedded ? undefined : StageView(slot, { harbor: portrait })
  const dispatch: Dispatch = action => {
    if (action.type === 'stop') stage?.stop()
    if (action.type === 'navigate' && action.screen === 'setup' && doc.activeElement?.closest('.chat-mic')) {
      navigation?.focusSetup('Voice')
    }
    bridge.dispatch(action)
  }
  const act = (action: Intent) => {
    if (previous) dispatch({ ...action, id: crypto.randomUUID(), revision: previous.revision })
  }
  const shelf = doc.createElement('aside')
  main.before(shelf)
  const catalog = doc.createElement('aside')
  main.before(catalog)
  const discover = Discover(catalog, action => act({ type: 'catalog', action }))
  const workshop = doc.createElement('aside')
  main.before(workshop)
  const askUI = askControl(shelf, action => act({ type: 'askMic', action }))
  const creator = creatorView(workshop, act)
  const activity = ModuleShelf(shelf, act)
  const cancel = button(doc, 'Cancel setup', () => {
    const local = previous?.local
    if (local?.state === 'installing') act({ type: 'cancelSetup', operationId: local.operationId })
  })
  if (embedded) cancel.hidden = true
  bar.append(cancel)
  const compact = ActivityIndicatorView(indicator, action => act({ type: 'watch', action }))
  const expanded = ActivityDetailsView(details, action => act({ type: 'watch', action }))
  const backup = embedded ? undefined : backupView(root, act)
  const story = embedded ? undefined : storyView(root, act)

  const navigation = embedded || !backup
    ? undefined
    : ConversationNavigation(nav, main, { act, backup: backup.choose })

  function draw(view: HostView & { library?: LibraryState }) {
    navigation?.beforeUpdate(view)
    const finishedReview = !view.library?.preview && main.querySelector('.library h2[tabindex]')
    const inLibrary = view.screen === 'library'
    if (embedded && !inLibrary) {
      compact.update({ revision: view.revision })
      expanded.update({ revision: view.revision })
      details.hidden = true
      notice.textContent = view.notice ?? ''
      previous = view
      cancel.hidden = true
      page?.dispose()
      page = undefined
      main.hidden = true
      catalog.hidden = true
      activity.update(view)
      askUI.update(view.modules?.run, view.askSpeech)
      creator.update(view)
      discover.update(view)
      shelf.hidden = !!view.studio
      assets.textContent = ''
      if (view.history !== 'unavailable' && !redirectedToLibrary) {
        redirectedToLibrary = true
        act({ type: 'navigate', screen: 'library' })
      }
      return
    }
    redirectedToLibrary = false
    compact.update(inLibrary ? { revision: view.revision } : view)
    expanded.update(inLibrary ? view : { revision: view.revision })
    details.hidden = !inLibrary || (!!view.modules && !view.activities?.some(item => item.status !== 'idle'))
    notice.textContent = view.notice ?? ''
    const changed = previous?.screen !== view.screen
    previous = view
    cancel.hidden = embedded || view.local?.state !== 'installing' || view.entry === 'welcome' && view.screen === 'setup'
    const active = !!view.turn && ['draft', 'writing', 'playing', 'synthesizing'].includes(view.turn.stage)
    if (embedded) {
      if (view.library?.preview) {
        if (!page || changed) {
          page?.dispose()
          page = LibraryView(main, action => act({ type: 'library', action }))
        }
        page.update(view)
      } else if (page) {
        page.dispose()
        page = undefined
      }
    } else {
      if (!page || changed) {
        page?.dispose()
        stage?.setMode('compact')
        page = view.screen === 'setup' ? SetupView(main, dispatch)
          : inLibrary ? LibraryView(main, action => act({ type: 'library', action }))
          : view.screen === 'character' ? CharacterView(main, dispatch) : ChatView(main, dispatch, slot)
      }
      // Set the available thread height before the chat scrolls to its newest exchange.
      story?.update(view, active)
      page.update(view)
    }
    navigation?.update(view)
    activity.update(view)
    askUI.update(view.modules?.run, view.askSpeech)
    creator.update(view)
    discover.update(view)
    const moduleReview = inLibrary && !view.library?.preview &&
      (!!view.modules?.review || view.modules?.run?.status === 'pending')
    const focused = !!view.studio || !!view.live || moduleReview
    catalog.hidden = focused
    main.hidden = focused || (embedded && !view.library?.preview)
    shelf.hidden = !!view.studio
    if (focused) details.hidden = true
    nav.inert = !!view.studio?.draft
    if (finishedReview && inLibrary && !main.hidden) main.querySelector<HTMLButtonElement>('.library button')?.focus()
    if (!embedded && view.preview) {
      const control = main.querySelector<HTMLButtonElement>('.character-transfer button')
      control?.focus({ preventScroll: true })
      main.querySelector('.character-transfer')?.scrollIntoView?.({ block: 'nearest' })
    }
    stage?.update(view)
    backup?.update(view)
    assets.textContent = !embedded && view.screen === 'setup' && view.installs?.length
      ? 'Offline files · ' + view.installs.join(' · ') : ''
  }
  const unsubscribe = bridge.subscribe(draw)
  return () => {
    unsubscribe()
    askUI.dispose()
    discover.dispose()
    creator.dispose()
    activity.dispose()
    navigation?.dispose()
    compact.dispose()
    expanded.dispose()
    stage?.dispose()
    page?.dispose()
    root.replaceChildren()
  }
}
