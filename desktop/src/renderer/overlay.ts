/**
 * The overlay page: draws her and what she says, and passes clicks, typing
 * and the microphone to the main process. It holds no sign-in and reaches no
 * network; everything it shows, it is told.
 */
import { type Appearance, characterHeight, STAGE_ASPECT } from '../lib/appearance';
import type {
  HistoryLine,
  LiveView,
  ModuleOverlayView,
  OverlayBridge,
  OverlayView,
  PcSendView,
  SaidPayload,
} from '../lib/ipc';
import { WorkletCapture } from './audioCapture';
import { OverlayCaption } from './overlayCaption';
import { OverlayFace } from './overlayFace';
import { OverlayCues } from './overlayCues';
import { isModelReport, overlayEnd, stageFormats } from './stageLink';
import { VoicesPanel } from './voicesPanel';

type Emotion = string;
type StageState = 'idle' | 'listening' | 'thinking' | 'speaking';

const desk = (window as unknown as { desk: OverlayBridge }).desk;
const STAGE_ORIGIN = 'app://stage';
const DRAG_SLOP = 5;
const NOTICE_MS = 7000;
const MIC_RATE = 16_000;

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`The page is missing #${id}`);
  return found as T;
}

const stage = element<HTMLIFrameElement>('stage');
const character = element<HTMLDivElement>('character');
const picker = element<HTMLButtonElement>('character-picker');
const characterName = element<HTMLSpanElement>('character-name');
const avatarStatus = element<HTMLButtonElement>('avatar-status');
const grab = element<HTMLDivElement>('grab');
const caption = element<HTMLParagraphElement>('caption');
const captionText = element<HTMLSpanElement>('caption-text');
const heard = element<HTMLParagraphElement>('heard');
const notice = element<HTMLParagraphElement>('notice');
const sendsEl = element<HTMLDivElement>('sends');
const talkBar = element<HTMLDivElement>('talk-bar');
const talkForm = element<HTMLFormElement>('talk');
const input = element<HTMLInputElement>('say');
const sendButton = element<HTMLButtonElement>('send');
const pill = element<HTMLButtonElement>('agent-pill');
const pillLabel = element<HTMLSpanElement>('agent-pill-label');
const sessionsEl = element<HTMLDivElement>('agent-sessions');
const askEl = element<HTMLDivElement>('agent-ask');
const askHead = element<HTMLSpanElement>('agent-ask-head');
const askQuestion = element<HTMLParagraphElement>('agent-ask-question');
const askChoices = element<HTMLDivElement>('agent-ask-choices');
const askForm = element<HTMLFormElement>('agent-ask-form');
const askInput = element<HTMLInputElement>('agent-ask-input');
const askDismiss = element<HTMLButtonElement>('agent-ask-dismiss');
const liveBadge = element<HTMLDivElement>('live-badge');
const dockType = element<HTMLButtonElement>('dock-type');
const dockLive = element<HTMLButtonElement>('dock-live');
const dockMute = element<HTMLButtonElement>('dock-mute');
const dockAppearance = element<HTMLButtonElement>('dock-appearance');
const dockListen = document.getElementById('dock-listen') as HTMLButtonElement | null;
const dockLook = element<HTMLButtonElement>('dock-look');
const dockModules = document.getElementById('dock-modules') as HTMLButtonElement | null;
const moduleHud = element<HTMLDivElement>('module-hud');
const moduleTitle = element<HTMLSpanElement>('module-title');
const moduleMode = element<HTMLButtonElement>('module-mode');
const moduleMute = element<HTMLButtonElement>('module-mute');
const moduleNext = element<HTMLButtonElement>('module-next');
const moduleOpen = element<HTMLButtonElement>('module-open');
const moduleStop = element<HTMLButtonElement>('module-stop');
const moduleFacts = element<HTMLDivElement>('module-facts');
const moduleNotice = element<HTMLParagraphElement>('module-notice');
const moduleNotesToggle = element<HTMLButtonElement>('module-notes-toggle');
const moduleNotes = element<HTMLUListElement>('module-notes');
const listenBadge = element<HTMLButtonElement>('listen-badge');
const watchBadge = element<HTMLButtonElement>('watch-badge');
const dockHide = document.getElementById('dock-hide') as HTMLButtonElement | null;
const voicesEl = element<HTMLDivElement>('voices');
const voicesList = element<HTMLOListElement>('voices-list');
const voicesEmpty = element<HTMLParagraphElement>('voices-empty');
const voicesPrivacy = element<HTMLParagraphElement>('voices-privacy');
const voicesStop = element<HTMLButtonElement>('voices-stop');
const voicesClose = element<HTMLButtonElement>('voices-close');
const historyEl = element<HTMLDivElement>('history');
const historyClose = element<HTMLButtonElement>('history-close');
const historyToggle = element<HTMLButtonElement>('history-toggle');
const historyList = element<HTMLOListElement>('history-list');
const historyOlder = element<HTMLButtonElement>('history-older');
const historyEmpty = element<HTMLParagraphElement>('history-empty');

let signedIn = false;
let skydive = false;
let watchesHover = false;
let hovering = false;
let pose: StageState = 'idle';
let frame: Appearance['frame'] = 'full';
let busy = false;
let characterId: string | null = null;
let switching = false;
let openingPicker = false;
let live: LiveView = { phase: 'idle', caption: '', heard: '', muted: false, note: '' };
/** The clip of her voice for a typed reply, while it is due or playing. */
let voiceId = '';
const voiceQueue: SaidPayload[] = [];
let voiceGuard = 0;
let noticeTimer = 0;
let hotFrame = 0;
let lastNote = '';
let shownAsk = '';
/** Listening in, and someone on the call is talking right now. */
let callTalking = false;
let activeModule: ModuleOverlayView | null = null;
let moduleNotesOpen = false;

// --- her frame -------------------------------------------------------------------------------

const cues = new OverlayCues(toStage, (text) => captions.show('text', text));
let visible = true;
const face = new OverlayFace(
  (word) => toStage({ ...word }),
  (state) => {
    if (state !== 'ready') cues.clear();
    stage.classList.toggle('pending', state !== 'ready');
    avatarStatus.hidden = state === 'ready' || (signedIn && !characterId);
    avatarStatus.disabled = state !== 'failed';
    avatarStatus.textContent = state === 'failed' ? 'Avatar unavailable · Retry' : 'Loading avatar…';
  },
  () => { stage.src = stage.src; },
  toStage,
  (url, revision, expressions) => desk.expressions(url, revision, expressions),
);
avatarStatus.addEventListener('click', () => { desk.retryModel(); face.retry(); });
picker.addEventListener('click', async () => {
  openingPicker = picker.disabled = true;
  try {
    await desk.characters();
  } catch {
    showNotice("Couldn't open your characters. Try again.");
  } finally {
    openingPicker = false;
    picker.disabled = switching;
  }
});

/** The link to her frame (stageLink.ts): it and this page start in no fixed order. */
const stageLink = overlayEnd({
  toFrame: (message) => stage.contentWindow?.postMessage(message, STAGE_ORIGIN),
  event: heardFromStage,
});

/** A command for her page; dropped until it has said it is ready (everything it needs is sent then). */
function toStage(command: Record<string, unknown>): void {
  stageLink.send(command);
}

function setPose(next: StageState): void {
  if (next === pose) return;
  pose = next;
  toStage({ type: 'state', state: next });
}

/** Her pose from everything known: live talk first, then a reply being written or said. */
function refreshPose(): void {
  if (voiceId || voiceQueue.length > 0) return setPose('speaking');
  if (skydive) return setPose('idle');
  switch (live.phase) {
    case 'listening':
      return setPose('listening');
    case 'thinking':
      return setPose('thinking');
    case 'speaking':
    case 'ending':
      return setPose('speaking');
    default:
      return setPose(busy ? 'thinking' : callTalking ? 'listening' : 'idle');
  }
}

/** Something her page reported. */
function heardFromStage(event: Record<string, unknown>): void {
  switch (event.type) {
    case 'ready':
      // Her page is up (or up again, or saying so again): it draws nothing until told which
      // character, and knows nothing of her pose. Told twice, it does nothing twice.
      face.pageReady(stageFormats(event.formats));
      toStage({ type: 'zoom', level: frame });
      toStage({ type: 'state', state: pose });
      toStage({ type: 'active', active: visible });
      break;
    case 'loading':
    case 'loaded':
    case 'error':
      if (isModelReport(event)) face.said(event);
      break;
    case 'playback': {
      const id = String(event.id ?? '');
      const status = String(event.status ?? '');
      if (status !== 'started' && status !== 'ended' && status !== 'failed') break;
      const duration = Number(event.duration ?? 0);
      desk.playback(id, status, duration);
      cues.playback(id, status, duration);
      if (id && id === voiceId) {
        window.clearTimeout(voiceGuard);
        if (status === 'started') {
          // End the silent wait if the entire frame goes away mid-clip.
          guardVoice(id, duration > 0 ? duration * 1000 + 3000 : 60_000, 'ended');
          captions.playing(duration);
        } else {
          voiceId = '';
          const next = voiceQueue.shift();
          if (next) {
            playSaidNow(next);
          } else {
            captions.finished(status === 'failed');
            refreshPose();
          }
        }
      }
      break;
    }
    default:
      break;
  }
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.origin !== STAGE_ORIGIN || event.source !== stage.contentWindow) return;
  stageLink.heard(event.data);
});

// --- what catches the mouse ---------------------------------------------------------------------

function reportHot(): void {
  hotFrame = 0;
  const rects: { x: number; y: number; width: number; height: number }[] = [];
  for (const spot of document.querySelectorAll<HTMLElement>('[data-hot]')) {
    if (spot.hidden) continue;
    const box = spot.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    rects.push({ x: box.left, y: box.top, width: box.width, height: box.height });
  }
  desk.setHot(rects);
}

let hotTimer = 0;
function hotChanged(): void {
  // Windows and macOS use forwarded hover events; only Linux needs hot-rect updates.
  if (watchesHover || hotTimer !== 0) return;
  hotTimer = window.setTimeout(() => {
    hotTimer = 0;
    if (hotFrame === 0) hotFrame = window.requestAnimationFrame(reportHot);
  }, 50);
}

function noteHover(inside: boolean): void {
  if (!watchesHover || hovering === inside) return;
  hovering = inside;
  desk.setHover(inside);
}

window.addEventListener('mousemove', (event) => {
  noteHover(event.target instanceof Element && event.target.closest('[data-hot]') !== null);
});
document.documentElement.addEventListener('mouseleave', () => noteHover(false));
function resizeStage(): void {
  const height = characterHeight(window.innerHeight);
  document.documentElement.style.setProperty('--character-height', `${height}px`);
  character.style.setProperty('--stage-width', `${Math.round(height * STAGE_ASPECT)}px`);
  hotChanged();
}
window.addEventListener('resize', resizeStage);
new MutationObserver(hotChanged).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });

// --- what she says ---------------------------------------------------------------------------------

const captions = new OverlayCaption((text) => {
  captionText.textContent = text;
  caption.hidden = text === '';
  if (activeModule) drawModuleHud(activeModule);
});

function showNotice(raw: string): void {
  // One short line, whatever it says.
  const line = raw.replace(/\s+/g, ' ').trim();
  const text = line.length > 160 ? `${line.slice(0, 157)}…` : line;
  window.clearTimeout(noticeTimer);
  notice.classList.toggle('clickable', text.startsWith('📝'));
  notice.textContent = text;
  notice.hidden = text === '';
  if (text) noticeTimer = window.setTimeout(() => showNotice(''), NOTICE_MS);
}

function guardVoice(id: string, delay: number, status: 'failed' | 'ended'): void {
  window.clearTimeout(voiceGuard);
  voiceGuard = window.setTimeout(() => {
    if (voiceId !== id) return;
    toStage({ type: 'stop' });
    heardFromStage({ type: 'playback', id, status });
  }, delay);
}

function stopVoice(): void {
  window.clearTimeout(voiceGuard);
  voiceQueue.length = 0;
  voiceId = '';
  cues.clear();
  captions.clear('voice');
  toStage({ type: 'stop' });
  refreshPose();
}

function playSaidNow(event: SaidPayload): void {
  const { text, id, audio } = event;
  // Skydive owns its text. Only drive the face and the stage's audio player.
  cues.expect(skydive ? { id, emotion: event.emotion } : event);
  if (audio && id) {
    if (!skydive) captions.show('voice', text);
    voiceId = id;
    guardVoice(id, 8000, 'failed');
    if (!stageLink.send({ type: 'play', id, audio })) heardFromStage({ type: 'playback', id, status: 'failed' });
  }
  refreshPose();
}

function said(event: SaidPayload): void {
  if (event.append && event.audio && event.id && (voiceId || voiceQueue.length > 0)) {
    voiceQueue.push(event);
    refreshPose();
    return;
  }
  voiceQueue.length = 0;
  playSaidNow(event);
}

// --- live talk & listen-in audio capture ------------------------------------------------------------

const micCapture = new WorkletCapture({
  sampleRate: MIC_RATE,
  workletUrl: 'js/mic-worklet.js',
  acquire: () =>
    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }),
  onSamples: (samples) => desk.audio(samples),
  onError: () => {
    if (live.phase !== 'idle') {
      showNotice("Couldn't use the microphone. Check it's plugged in and allowed.");
      desk.live('toggle');
    } else {
      // Listening in: the call is still heard, only not their side of it.
      showNotice("No microphone, so she'll hear the call but not you.");
    }
  },
});

const appSoundCapture = new WorkletCapture({
  sampleRate: MIC_RATE,
  workletUrl: 'js/mic-worklet.js',
  acquire: async () => {
    const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    stream.getVideoTracks().forEach((t) => t.stop());
    if (!stream.getAudioTracks().length) throw new Error('no sound');
    return new MediaStream(stream.getAudioTracks());
  },
  onSamples: (samples) => desk.audio(samples, 'app'),
  onError: () => showNotice("Couldn't hear this computer's sound, so she's only hearing you."),
});

const startMic = () => micCapture.start();
const stopMic = () => micCapture.stop();
const startAppSound = () => appSoundCapture.start();
const stopAppSound = () => appSoundCapture.stop();

function showLive(next: LiveView): void {
  if (next.wordsFace) cues.words(next.wordsFace);
  else if (live.phase !== 'idle' && (next.phase === 'idle' || next.phase === 'listening')) cues.clear();
  live = next;
  const on = next.phase !== 'idle';
  dockLive.classList.toggle('live', on);
  liveBadge.hidden = !on;
  liveBadge.classList.toggle('her', next.phase === 'thinking' || next.phase === 'speaking');
  liveBadge.classList.toggle('muted', next.muted);
  liveBadge.classList.toggle('waiting-name', next.ears === 'name' && next.phase === 'listening');
  liveBadge.textContent = next.muted
    ? '● Muted'
    : next.phase === 'starting'
      ? '● Starting…'
      : next.phase === 'listening'
        ? next.ears === 'name'
          ? `● Say "${next.herName || 'her name'}"`
          : '● Listening'
        : next.phase === 'thinking'
          ? '● Thinking'
          : '● Live';
  captions.show('live', on ? next.caption : '');
  heard.textContent = next.heard;
  heard.hidden = !on || next.heard === '';
  if (next.note && next.note !== lastNote) showNotice(next.note);
  lastNote = next.note;
  refreshPose();
}

// --- their computer ---------------------------------------------------------------------------------

const PHASE_WORDS: Record<PcSendView['phase'], (s: PcSendView) => string> = {
  waiting: (s) => `Asking ${s.target}…`,
  sending: (s) => `Asking ${s.target}…`,
  sent: (s) => `Sent to ${s.target}`,
  working: (s) => `${s.target} is on it`,
  done: (s) => `${s.target} answered`,
  failed: (s) => `${s.target} couldn't do it`,
  offline: () => "Your computer isn't connected",
};

function showView(view: OverlayView): void {
  signedIn = view.signedIn;
  busy = view.busy;
  switching = view.switching;
  if (view.characterId !== characterId) {
    characterId = view.characterId;
    stopVoice();
    toStage({ type: 'emotion', emotion: 'neutral', withVoice: false });
    captions.clear();
    input.value = '';
    setHistoryOpen(false);
  }
  picker.hidden = !signedIn;
  picker.disabled = switching || openingPicker;
  const name = switching ? (characterId ? 'Switching…' : 'Loading…') : view.character || 'Choose character';
  if (characterName.textContent !== name) {
    characterName.textContent = name;
    picker.title = view.character ? `Switch character · ${view.character}` : 'Choose character';
    picker.setAttribute('aria-label', picker.title);
  }
  sendButton.disabled = !characterId || busy;
  historyToggle.disabled = !signedIn || !characterId;
  face.select(signedIn && !characterId ? undefined : view.model, view.asset);
  if (!busy) captions.clear('writing');
  refreshPose();
  if (view.error) showNotice(view.error);

  const online = view.sessions.filter((s) => s.online);
  pill.hidden = !signedIn || view.sessions.length === 0;
  pillLabel.textContent = online.length ? `${online.length} session${online.length === 1 ? '' : 's'}` : 'PC offline';
  pill.dataset.tone = online.some((s) => s.state === 'waiting_for_you' || s.state === 'stuck') ? 'warn' : '';
  const rows = view.sessions.map((s) => {
    const row = document.createElement('div');
    row.className = 'agent-session-row';
    row.textContent = `${s.online ? '●' : '○'} ${s.name} · ${s.online ? s.state.replace(/_/g, ' ') : 'offline'}`;
    return row;
  });
  if (view.noticed) {
    const noticed = document.createElement('div');
    noticed.className = 'agent-session-row noticed';
    noticed.textContent = view.noticed;
    rows.push(noticed);
  }
  sessionsEl.replaceChildren(...rows);

  sendsEl.replaceChildren(
    ...view.sends.map((s) => {
      const box = document.createElement('div');
      box.className = 'send';
      box.dataset.phase = s.phase;
      const top = document.createElement('div');
      top.className = 'send-top';
      const what = document.createElement('span');
      what.className = 'send-what';
      what.textContent = PHASE_WORDS[s.phase](s);
      what.title = s.text;
      top.append(what);
      if (s.phase === 'waiting') {
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.className = 'send-undo';
        undo.textContent = 'Undo';
        undo.addEventListener('click', () => desk.undoSend(s.id));
        top.append(undo);
      }
      box.append(top);
      if (s.answer) {
        const answer = document.createElement('div');
        answer.className = 'send-answer';
        answer.textContent = s.answer;
        box.append(answer);
      }
      return box;
    }),
  );

  const ask = view.ask;
  askEl.hidden = ask === null;
  if (ask && ask.id !== shownAsk) {
    shownAsk = ask.id;
    askHead.textContent = `${ask.who} asks`;
    askQuestion.textContent = ask.question;
    askInput.value = '';
    askChoices.replaceChildren(
      ...ask.choices.slice(0, 4).map((choice) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'agent-ask-choice';
        button.textContent = choice;
        button.addEventListener('click', () => desk.answerAsk(ask.id, choice));
        return button;
      }),
    );
  }
  if (!ask) shownAsk = '';
}

askForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const answer = askInput.value.trim();
  if (answer && shownAsk) desk.answerAsk(shownAsk, answer);
});
askDismiss.addEventListener('click', () => {
  if (shownAsk) desk.dismissAsk(shownAsk);
});
pill.addEventListener('click', () => {
  sessionsEl.hidden = !sessionsEl.hidden;
  pill.setAttribute('aria-expanded', String(!sessionsEl.hidden));
});

// --- the conversation, while the typing bar is open ---------------------------------------------------
// The same messages the phone shows. The latest page when it opens, older pages
// on asking, and a refresh after each reply and every little while (the phone
// may be talking to her too).

/** As many as the main process sends a page (companion.ts HISTORY_PAGE). */
const HISTORY_PAGE = 30;
/** Never more than this many kept on the page. */
const HISTORY_MAX = 600;
const HISTORY_REFRESH_MS = 15_000;

let historyOpen = false;
let historyLines: HistoryLine[] = [];
/** Typed here and not yet seen saved. */
let historyPending: { key: string; text: string }[] = [];
let historyOlderLeft = false;
let historyLoadingOlder = false;
let historyTimer = 0;
let historySoon = 0;
let historyGeneration = 0;

function readHistory(raw: unknown): HistoryLine[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((item) => {
    const line = (item ?? {}) as Record<string, unknown>;
    if (typeof line.id !== 'string' || typeof line.text !== 'string' || typeof line.at !== 'string') return [];
    return [{ id: line.id, who: line.who === 'you' ? 'you' : 'her', text: line.text, at: line.at, call: line.call === true } as HistoryLine];
  });
}

function setHistoryOpen(open: boolean): void {
  const next = open && signedIn && !!characterId;
  historyToggle.setAttribute('aria-expanded', String(next));
  const toggleLabel = next ? 'Hide chat history' : 'Show chat history';
  historyToggle.title = toggleLabel;
  historyToggle.setAttribute('aria-label', toggleLabel);
  if (historyOpen === next) return;
  historyOpen = next;
  historyGeneration += 1;
  historyEl.hidden = !next;
  window.clearInterval(historyTimer);
  window.clearTimeout(historySoon);
  historyLines = [];
  historyPending = [];
  historyLoadingOlder = false;
  historyOlderLeft = false;
  historyList.replaceChildren();
  historyOlder.hidden = true;
  historyEmpty.hidden = true;
  hotChanged();
  if (!next) return;
  historyEmpty.textContent = 'Loading…';
  historyEmpty.hidden = false;
  void refreshHistory(true);
  historyTimer = window.setInterval(() => void refreshHistory(false), HISTORY_REFRESH_MS);
}

/** Again shortly: after something was said, once it has been saved. */
function refreshHistorySoon(ms = 1200): void {
  if (!historyOpen) return;
  window.clearTimeout(historySoon);
  historySoon = window.setTimeout(() => void refreshHistory(false), ms);
}

async function refreshHistory(first: boolean): Promise<void> {
  const generation = historyGeneration;
  const latest = readHistory(await desk.history().catch(() => null));
  if (!historyOpen || generation !== historyGeneration) return;
  if (!latest) {
    if (first) historyEmpty.textContent = "Couldn't load your conversation. It will try again.";
    return;
  }
  if (first) historyOlderLeft = latest.length >= HISTORY_PAGE;
  const known = new Map(historyLines.map((l) => [l.id, l]));
  for (const line of latest) known.set(line.id, line);
  historyLines = [...known.values()].sort((a, b) => a.at.localeCompare(b.at)).slice(-HISTORY_MAX);
  historyPending = historyPending.filter((p) => !latest.some((l) => l.who === 'you' && l.text.trim() === p.text));
  drawHistory(first ? 'bottom' : 'keep');
}

async function loadOlderHistory(): Promise<void> {
  const oldest = historyLines[0];
  if (!historyOpen || historyLoadingOlder || !historyOlderLeft || !oldest) return;
  historyLoadingOlder = true;
  const generation = historyGeneration;
  try {
    const older = readHistory(await desk.history(oldest.id).catch(() => null));
    if (!historyOpen || generation !== historyGeneration || !older) return;
    const known = new Set(historyLines.map((l) => l.id));
    historyLines = [...older.filter((l) => !known.has(l.id)), ...historyLines];
    historyOlderLeft = older.length >= HISTORY_PAGE && historyLines.length < HISTORY_MAX;
    drawHistory('older');
  } finally {
    if (generation === historyGeneration) historyLoadingOlder = false;
  }
}

function dayOf(at: string): string {
  const day = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (day.toDateString() === today.toDateString()) return 'Today';
  if (day.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return day.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

/** 'bottom' to scroll to the newest; 'keep' stays at the bottom if it was there; 'older' keeps what was in view. */
function drawHistory(scroll: 'bottom' | 'keep' | 'older'): void {
  const fromBottom = historyEl.scrollHeight - historyEl.scrollTop;
  const atBottom = historyEl.scrollHeight - historyEl.scrollTop - historyEl.clientHeight < 40;
  const rows: HTMLElement[] = [];
  let lastDay = '';
  for (const line of historyLines) {
    const day = dayOf(line.at);
    if (day !== lastDay) {
      const label = document.createElement('li');
      label.className = 'history-day';
      label.textContent = day;
      rows.push(label);
      lastDay = day;
    }
    const row = document.createElement('li');
    row.className = `history-line ${line.who}${line.call ? ' call' : ''}`;
    row.textContent = line.text;
    row.title = new Date(line.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + (line.call ? ' · live talk' : '');
    rows.push(row);
  }
  for (const pending of historyPending) {
    const row = document.createElement('li');
    row.className = 'history-line you pending';
    row.textContent = pending.text;
    rows.push(row);
  }
  historyList.replaceChildren(...rows);
  historyOlder.hidden = !historyOlderLeft;
  historyEmpty.hidden = rows.length > 0;
  if (!rows.length) historyEmpty.textContent = 'No messages yet. Say hi!';
  if (scroll === 'bottom' || (scroll === 'keep' && atBottom)) historyEl.scrollTop = historyEl.scrollHeight;
  else if (scroll === 'older') historyEl.scrollTop = historyEl.scrollHeight - fromBottom;
}

historyToggle.addEventListener('click', () => {
  if (!signedIn || !characterId) return;
  setHistoryOpen(!historyOpen);
});
historyClose.addEventListener('click', () => setHistoryOpen(false));
historyOlder.addEventListener('click', () => void loadOlderHistory());
historyEl.addEventListener('scroll', () => {
  if (historyEl.scrollTop < 30) void loadOlderHistory();
});

// --- who is on the call -----------------------------------------------------------------------------
const voicesPanel = new VoicesPanel(
  { root: voicesEl, list: voicesList, empty: voicesEmpty, privacy: voicesPrivacy },
  (id, name) => desk.nameVoice(id, name),
);

// --- typing, the dock, dragging ------------------------------------------------------------------------

talkForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || busy || !characterId) return;
  input.value = '';
  voiceQueue.length = 0;
  captions.clear();
  cues.clear();
  desk.say(text);
  if (historyOpen) {
    historyPending = [...historyPending, { key: String(Date.now()), text }].slice(-5);
    drawHistory('bottom');
    refreshHistorySoon(2500);
  }
});
input.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') desk.talk(false);
});

dockType.addEventListener('click', () => (signedIn ? desk.talk(talkBar.hidden) : desk.openSettings('engine')));
dockLive.addEventListener('click', () => desk.live('toggle'));
dockMute.addEventListener('click', () => desk.toggleVoice());
dockAppearance.addEventListener('click', () => desk.openSettings());
grab.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  desk.openSettings();
});
dockListen?.addEventListener('click', () => desk.listen());
dockLook.addEventListener('click', () => desk.lookMenu());
dockModules?.addEventListener('click', () => desk.openSettings('modules'));

const MODE_ORDER: readonly ('active' | 'company' | 'quiet' | 'review')[] = ['active', 'company', 'quiet', 'review'];
const ROUTINE_NOTICE_RE = /^(.+ connected\. Press Stop to disconnect\.|Agent is checking for work\.)$/i;
function drawModuleHud(mod: ModuleOverlayView | null): void {
  activeModule = mod;
  moduleHud.hidden = !mod;
  dockModules?.classList.toggle('watching', Boolean(mod));
  input.placeholder = mod ? `Focus Mode · Ask about ${mod.title}…` : 'Say something…';
  if (!mod) {
    moduleNotesOpen = false;
    moduleNotice.hidden = true;
    moduleNotice.textContent = '';
    return;
  }
  const suffix = mod.busy ? 'Analyzing…' : mod.adviserLabel ? mod.adviserLabel : 'Focus';
  moduleTitle.textContent = `● ${mod.title} · ${suffix}`;
  moduleMode.textContent = mod.mode === 'active'
    ? 'Active'
    : mod.mode === 'company'
      ? 'Company'
      : mod.mode === 'quiet'
        ? 'Quiet'
        : 'Review';
  moduleMute.textContent = mod.muted ? '🔇' : '🔊';
  moduleNext.hidden = !mod.canNext;

  const order = mod.factOrder ?? [];
  const factEntries = Object.entries(mod.facts).sort(([a], [b]) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia === -1 ? Number.MAX_SAFE_INTEGER : ia) - (ib === -1 ? Number.MAX_SAFE_INTEGER : ib);
  });
  const chips: [string, string][] = factEntries
    .slice(0, 6)
    .map(([k, v]) => [mod.factLabels?.[k] ?? k, v]);
  if (chips.length === 0 && typeof mod.framesRead === 'number' && mod.framesRead > 0) {
    chips.push(['frames', String(mod.framesRead)]);
  }
  moduleFacts.hidden = chips.length === 0;
  moduleFacts.replaceChildren(
    ...chips.map(([label, v]) => {
      const chip = document.createElement('span');
      chip.className = 'module-fact';
      chip.textContent = `${label}: ${v}`;
      return chip;
    }),
  );

  const rawNotice = mod.notice?.trim() ?? '';
  const alertNotice = rawNotice && !ROUTINE_NOTICE_RE.test(rawNotice) ? rawNotice : '';
  moduleNotice.textContent = alertNotice;
  moduleNotice.hidden = alertNotice === '';

  const detailLines = [
    ...Object.entries(mod.rows)
      .filter(([, items]) => items.length > 0)
      .map(([rowName, items]) => `${rowName}: ${items.join(', ')}`),
    ...mod.notes,
  ];
  const hasNotes = detailLines.length > 0;
  moduleNotesToggle.hidden = !hasNotes;
  moduleNotesToggle.textContent = moduleNotesOpen ? `Hide details (${detailLines.length})` : `Details & notes (${detailLines.length})`;
  moduleNotes.hidden = !hasNotes || !moduleNotesOpen;
  if (hasNotes && moduleNotesOpen) {
    moduleNotes.replaceChildren(
      ...detailLines.map((line) => {
        const li = document.createElement('li');
        li.textContent = line;
        return li;
      }),
    );
  }
}

moduleMode.addEventListener('click', () => {
  if (!activeModule) return;
  const next = MODE_ORDER[(MODE_ORDER.indexOf(activeModule.mode) + 1) % MODE_ORDER.length] ?? 'active';
  desk.moduleAction({ type: 'mode', mode: next });
});
moduleMute.addEventListener('click', () => {
  if (!activeModule) return;
  desk.moduleAction({ type: 'mute', muted: !activeModule.muted });
});
moduleNext.addEventListener('click', () => desk.moduleAction({ type: 'next' }));
moduleOpen.addEventListener('click', () => desk.moduleAction({ type: 'open' }));
moduleStop.addEventListener('click', () => desk.moduleAction({ type: 'stop' }));
moduleNotesToggle.addEventListener('click', () => {
  moduleNotesOpen = !moduleNotesOpen;
  drawModuleHud(activeModule);
});
watchBadge.addEventListener('click', () => desk.stopWatching());
listenBadge.addEventListener('click', () => voicesPanel.toggle());
voicesClose.addEventListener('click', () => voicesPanel.close());
voicesStop.addEventListener('click', () => {
  voicesPanel.close();
  desk.listen();
});
notice.addEventListener('click', () => {
  if (notice.classList.contains('clickable')) desk.openNotes();
});
dockHide?.addEventListener('click', () => desk.hide());

let press: { pointer: number; x: number; y: number; moved: boolean } | null = null;
grab.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || press) return;
  press = { pointer: event.pointerId, x: event.screenX, y: event.screenY, moved: false };
  grab.setPointerCapture(event.pointerId);
  desk.drag('start');
});
grab.addEventListener('pointermove', (event) => {
  if (!press || event.pointerId !== press.pointer) return;
  if (Math.hypot(event.screenX - press.x, event.screenY - press.y) > DRAG_SLOP) press.moved = true;
  if (press.moved) desk.drag('move');
});
function release(event: PointerEvent, clicked: boolean): void {
  if (!press || event.pointerId !== press.pointer) return;
  const moved = press.moved;
  press = null;
  if (grab.hasPointerCapture(event.pointerId)) grab.releasePointerCapture(event.pointerId);
  desk.drag('end');
  if (!clicked || moved) return;
  // A click on her while she talks stops her; otherwise it opens typing.
  if (voiceId || voiceQueue.length > 0 || live.phase === 'speaking' || live.phase === 'thinking') desk.hush();
  else if (signedIn) desk.talk(talkBar.hidden);
  else desk.signIn();
}
grab.addEventListener('pointerup', (event) => release(event, true));
grab.addEventListener('pointercancel', (event) => release(event, false));

// --- told by the main process ------------------------------------------------------------------------------

function setSkydive(active: boolean): void {
  if (skydive === active) return;
  skydive = active;
  document.body.classList.toggle('skydive', active);
  stopVoice();
  captions.clear();
  toStage({ type: 'emotion', emotion: 'neutral', withVoice: false });
  if (active) {
    stopMic();
    stopAppSound();
    noteHover(false);
    if (press && grab.hasPointerCapture(press.pointer)) grab.releasePointerCapture(press.pointer);
    press = null;
    setHistoryOpen(false);
  }
}

desk.onEvent((event) => {
  switch (event.type) {
    case 'skydive':
      setSkydive(event.active);
      break;
    case 'status':
      signedIn = event.signedIn;
      if (event.frame !== frame) {
        frame = event.frame;
        character.dataset.frame = frame;
        toStage({ type: 'zoom', level: frame });
        hotChanged();
      }
      watchesHover = event.watchesHover;
      dockType.title = event.shortcut ? `Chat (${event.shortcut})` : 'Chat';
      dockMute.textContent = event.voice ? '🔊' : '🔇';
      input.placeholder = signedIn ? 'Say something…' : 'Sign in first';
      historyToggle.disabled = !signedIn || !characterId;
      if (!signedIn) {
        captions.clear();
        setHistoryOpen(false);
      }
      break;
    case 'view':
      showView(event);
      break;
    case 'live':
      if (!skydive || event.phase === 'idle') showLive(event);
      break;
    case 'writing':
      // Keep captions cleanly line-by-line when each spoken/cued line arrives
      // instead of flashing the full streamed reply text first.
      if (!event.text) captions.clear('writing');
      break;
    case 'said':
      // Ignore delayed clips crossing either edge of a Skydive session.
      if (skydive !== event.id.startsWith('skydive-')) break;
      said(event);
      if (!skydive) refreshHistorySoon(400);
      break;
    case 'play':
      if (skydive) break;
      window.clearTimeout(voiceGuard);
      voiceQueue.length = 0;
      if (event.face) cues.expect(event.face);
      toStage({ type: 'play', id: event.id, audio: event.audio });
      break;
    case 'stop-voice':
      stopVoice();
      break;
    case 'mic':
      if (event.on && !skydive) void startMic();
      else stopMic();
      break;
    case 'voices':
      voicesPanel.update(event.voices, event.canSave, event.ready);
      break;
    case 'listen': {
      const on = event.on;
      if (on && listenBadge.hidden) captions.clear('text');
      listenBadge.hidden = !on;
      if (!on) voicesPanel.close();
      dockListen?.classList.toggle('listening', on);
      callTalking = on && event.hearing !== '';
      listenBadge.classList.toggle('hearing', callTalking);
      refreshPose();
      break;
    }
    case 'watch': {
      const on = event.on;
      watchBadge.hidden = !on;
      watchBadge.textContent = on && event.tool ? `👁 Watching · ${event.tool}` : '👁 Watching';
      watchBadge.classList.toggle('looking', on && event.looking);
      dockLook.classList.toggle('watching', on);
      refreshPose();
      break;
    }
    case 'mood':
      // Her face while she listens; her own lines set their own while she speaks.
      if (!skydive && event.emotion && !cues.active && !voiceId && voiceQueue.length === 0 && live.phase !== 'speaking') {
        toStage({ type: 'emotion', emotion: event.emotion, withVoice: false });
      }
      break;
    case 'app-sound':
      if (event.on && !skydive) void startAppSound();
      else stopAppSound();
      break;
    case 'notice':
      showNotice(event.text);
      break;
    case 'talk':
      talkBar.hidden = !event.open;
      if (!event.open) {
        captions.clear('text');
        setHistoryOpen(false);
      }
      sendButton.disabled = !characterId || busy;
      historyToggle.disabled = !signedIn || !characterId;
      if (event.open) input.focus();
      break;
    case 'visible':
      visible = event.visible;
      toStage({ type: 'active', active: event.visible });
      break;
    case 'module':
      drawModuleHud(event.module);
      break;
  }
});

resizeStage();
desk.ready();
// This page is listening from here on. Her frame may have said it was ready before
// that: say hello, and it says so again (stageLink.ts). Without it she would never be
// told which character to show, a pose, or a line to say.
stageLink.start();
