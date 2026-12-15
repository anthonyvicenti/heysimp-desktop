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
  const bar = doc.createElement('header')
  bar.className = 'masthead'
  const brand = doc.createElement('strong')
  brand.textContent = 'Open Companion'
  const nav = doc.createElement('nav')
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
  const slot = doc.createElement('div')
  slot.className = 'portrait-slot'
  const stage = StageView(slot, { harbor: portrait })
  const dispatch: Dispatch = action => {
    if (action.type === 'stop') stage.stop()
    if (action.type === 'navigate' && action.screen === 'setup' && doc.activeElement?.closest('.chat-mic')) {
      navigation.focusSetup('Voice')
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
  bar.append(cancel)
  const compact = ActivityIndicatorView(indicator, action => act({ type: 'watch', action }))
  const expanded = ActivityDetailsView(details, action => act({ type: 'watch', action }))
  const backup = backupView(root, act)
  const story = storyView(root, act)

  const navigation = ConversationNavigation(nav, main, { act, backup: backup.choose })

  function draw(view: HostView & { library?: LibraryState }) {
    navigation.beforeUpdate(view)
    const finishedReview = !view.library?.preview && main.querySelector('.library h2[tabindex]')
    const inLibrary = view.screen === 'library'
    compact.update(inLibrary ? { revision: view.revision } : view)
    expanded.update(inLibrary ? view : { revision: view.revision })
    details.hidden = !inLibrary || (!!view.modules && !view.activities?.some(item => item.status !== 'idle'))
    notice.textContent = view.notice ?? ''
    const changed = previous?.screen !== view.screen
    previous = view
    cancel.hidden = view.local?.state !== 'installing' || view.entry === 'welcome' && view.screen === 'setup'
    const active = !!view.turn && ['draft', 'writing', 'playing', 'synthesizing'].includes(view.turn.stage)
    if (!page || changed) {
      page?.dispose()
      stage.setMode('compact')
      page = view.screen === 'setup' ? SetupView(main, dispatch)
        : inLibrary ? LibraryView(main, action => act({ type: 'library', action }))
        : view.screen === 'character' ? CharacterView(main, dispatch) : ChatView(main, dispatch, slot)
    }
    // Set the available thread height before the chat scrolls to its newest exchange.
    story.update(view, active)
    page.update(view)
    navigation.update(view)
    activity.update(view)
    askUI.update(view.modules?.run, view.askSpeech)
    creator.update(view)
    discover.update(view)
    const moduleReview = inLibrary && !view.library?.preview &&
      (!!view.modules?.review || view.modules?.run?.status === 'pending')
    const focused = !!view.studio || !!view.live || moduleReview
    main.hidden = catalog.hidden = focused
    shelf.hidden = !!view.studio
    if (focused) details.hidden = true
    nav.inert = !!view.studio?.draft
    if (finishedReview && inLibrary) main.querySelector<HTMLButtonElement>('.library button')?.focus()
    if (view.preview) {
      const control = main.querySelector<HTMLButtonElement>('.character-transfer button')
      control?.focus({ preventScroll: true })
      main.querySelector('.character-transfer')?.scrollIntoView?.({ block: 'nearest' })
    }
    stage.update(view)
    backup.update(view)
    assets.textContent = view.screen === 'setup' && view.installs?.length
      ? 'Offline files · ' + view.installs.join(' · ') : ''
  }
  const unsubscribe = bridge.subscribe(draw)
  return () => {
    unsubscribe()
    askUI.dispose()
    discover.dispose()
    creator.dispose()
    activity.dispose()
    navigation.dispose()
    compact.dispose()
    expanded.dispose()
    stage.dispose()
    page?.dispose()
    root.replaceChildren()
  }
}
