import type { Character, HostView, PlaybackEvent } from '../../contracts/index.ts'

import { stagePose, stageSignal } from '../../avatar/stage.ts'
import { portraitImage } from './portrait.ts'

export type StageMode = 'compact' | 'large' | 'hidden'
export interface StageArt {
  harbor?: (doc: Document, name: string) => SVGSVGElement
}

function initials(name: string) {
  return name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase() || '✦'
}

function face(doc: Document, character: Character, art: StageArt) {
  // Only invoke the packaged renderer. A character cannot supply an image location or markup.
  if (character.portrait === 'harbor' && art.harbor) {
    try {
      const image = art.harbor(doc, character.name)
      if (image.localName === 'svg' && image.getAttribute('viewBox') === '0 0 164 190') {
        const mouth = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
        mouth.setAttribute('d', 'M74 97Q81 99 88 95Q83 106 74 97Z')
        mouth.setAttribute('fill', '#713b32')
        mouth.classList.add('stage-mouth')
        image.append(mouth)
        image.setAttribute('aria-hidden', 'true')
        return image
      }
    } catch {
      // Optional art can fail independently of chat. Fall through to the same local fallback.
    }
  }
  const fallback = doc.createElement('span')
  fallback.className = 'stage-initials'
  fallback.textContent = initials(character.name)
  return fallback
}

export function StageView(root: HTMLElement, art: StageArt = {}) {
  const doc = root.ownerDocument
  const frame = doc.createElement('div')
  frame.className = 'stage-face'
  frame.setAttribute('role', 'img')
  const meter = doc.createElement('span')
  meter.className = 'stage-meter'
  meter.setAttribute('aria-hidden', 'true')
  meter.append(doc.createElement('i'), doc.createElement('i'), doc.createElement('i'))
  let mode: StageMode = 'compact'
  let revision = -1
  let disposed = false
  let visible = false
  let character: Character | undefined
  let sceneId: string | undefined
  let generation: number | undefined
  let playing: PlaybackEvent | undefined
  let avatarImage: string | undefined
  let activityId: string | undefined
  const ended = new Set<string>()

  function retire(playbackId: string) {
    ended.add(playbackId)
    // Revisions, scene and turn identity filter older snapshots. Bound the recent duplicate cache.
    if (ended.size > 64) ended.delete(ended.values().next().value!)
    if (playing?.playbackId === playbackId) playing = undefined
  }

  function draw() {
    if (disposed) return
    root.hidden = !visible || mode === 'hidden' || doc.visibilityState === 'hidden'
    if (root.hidden || !character) {
      frame.replaceChildren()
      frame.removeAttribute('data-speaking')
      return
    }
    if (!frame.firstChild) frame.append(
      avatarImage ? portraitImage(doc, avatarImage, character.name) : face(doc, character, art), meter)
    frame.dataset.mode = mode
    frame.dataset.state = stagePose(!!playing).state
    frame.dataset.speaking = String(frame.dataset.state === 'speaking')
    frame.setAttribute('aria-label', character.name + (playing ? ' speaking' : ' portrait'))
  }

  function stop() {
    if (!playing) return
    retire(playing.playbackId)
    draw()
  }

  function setMode(next: StageMode) {
    if (next === mode || disposed) return
    mode = next
    draw()
  }

  function modeChanged(event: Event) {
    const next: unknown = (event as CustomEvent<unknown>).detail
    if (next === 'compact' || next === 'large' || next === 'hidden') setMode(next)
  }

  function update(view: HostView & { avatarImage?: string; activityPlayback?: PlaybackEvent }) {
    if (disposed || view.revision <= revision) return
    revision = view.revision
    const { scene, turn } = view
    const next = view.character
    const show = view.screen === 'chat'
    const changed = avatarImage !== view.avatarImage || character?.id !== next.id || character.name !== next.name || character.portrait !== next.portrait
    const wasPlaying = playing?.playbackId
    if (changed) {
      character = next
      avatarImage = view.avatarImage
      frame.replaceChildren()
    }
    if (changed || sceneId !== scene?.id || generation !== scene?.generation || !show || view.sample) {
      if (playing) retire(playing.playbackId)
      sceneId = scene?.id
      generation = scene?.generation
    }
    const run = view.modules?.run
    const current = run && (run.status === 'running' || run.status === 'review') && !run.muted ? run.runId : undefined
    if (activityId && activityId !== current && playing?.sceneId === activityId) retire(playing.playbackId)
    activityId = current
    const event = view.activityPlayback
    if (show && !view.sample && event && event.sceneId === activityId) {
      const signal = stageSignal(event)
      if (signal.status !== 'started') retire(signal.id)
      else if (!ended.has(signal.id)) {
        if (playing && playing.playbackId !== signal.id) retire(playing.playbackId)
        playing = event
      }
    }
    const clip = turn?.playback ?? view.playback
    if (turn && turn.ref.sceneId === sceneId && turn.ref.generation === generation
      && playing && playing.sceneId === sceneId && (!clip || playing.playbackId === clip.playbackId)
      && (turn.stage !== 'playing' || turn.ref.turnId !== playing.turnId)) {
      retire(playing.playbackId)
    }
    if (show && scene && !view.sample && clip && clip.sceneId === sceneId && clip.generation === generation) {
      if (clip.status !== 'started') retire(clip.playbackId)
      else if (!ended.has(clip.playbackId) && (!turn || (turn.stage === 'playing'
        && turn.ref.sceneId === sceneId && turn.ref.generation === generation && turn.ref.turnId === clip.turnId))) {
        if (playing && playing.playbackId !== clip.playbackId) retire(playing.playbackId)
        playing = clip
      }
    }
    if (visible !== show || changed || wasPlaying !== playing?.playbackId) {
      visible = show
      draw()
    }
  }

  root.replaceChildren(frame)
  root.addEventListener('stage-mode', modeChanged)
  doc.addEventListener('visibilitychange', draw)
  return {
    update, setMode, stop,
    dispose() {
      if (disposed) return
      disposed = true
      root.removeEventListener('stage-mode', modeChanged)
      doc.removeEventListener('visibilitychange', draw)
      frame.replaceChildren()
      root.replaceChildren()
      root.hidden = false
      playing = undefined
      avatarImage = activityId = undefined
      character = undefined
      ended.clear()
    },
  }
}
