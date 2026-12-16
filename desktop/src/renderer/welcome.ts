import type { WelcomeView } from '../lib/welcome';
import { WorkletCapture } from './audioCapture';
import { OverlayFace } from './overlayFace';
import { isModelReport, overlayEnd, stageFormats } from './stageLink';

const api = window.welcome;
const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const input = (id: string) => el(id) as HTMLInputElement;
const message = input('message');
const thread = el('messages');
const greeting = el('hello');
const presets = el('presets') as HTMLSelectElement;
const personality = el('personality') as HTMLTextAreaElement;
const characterName = input('character-name');
const stage = el('stage') as HTMLIFrameElement;
const origin = 'app://stage';

type Page = 'home' | 'setup' | 'account' | 'chat' | 'settings';
type Phase = 'idle' | 'requesting' | 'listening' | 'transcribing' | 'sending' | 'playing' | 'speaking';
let view: WelcomeView | undefined;
let page: Page | undefined;
let phase: Phase = 'idle';
let turn = 0;
let playing = '';
let playbackTimer = 0;
let micTimer = 0;
let action = false;
let feedback = '';
let closed = false;
let look = '';
let stageReady = false;
let waitingAudio = '';

const looks = {
  Luna: { id: 'luna', palette: 'Lavender', scale: '1.09', pose: { eyeOpen: .78, eyeSmile: .42, tilt: -5, mouthForm: .38 } },
  Sage: { id: 'sage', palette: 'Deep teal', scale: '.92', pose: { browSkew: .45, eyeOpen: .91, tilt: 3, mouthForm: .12 } },
  Riley: { id: 'riley', palette: 'Copper', scale: '1.03', pose: { eyeOpen: 1.1, eyeSmile: .48, tilt: 6, mouthForm: .85, cheek: .58 } },
};
function styleFor(name: string) {
  return name === 'Luna' || name === 'Sage' || name === 'Riley' ? looks[name] : undefined;
}

// Only reload the local frame for a different palette. If an agent changes
// character in a reply, finish saying that line before replacing the frame.
function styleAvatar(name: string) {
  if (phase !== 'idle') return;
  const style = styleFor(name);
  const next = style?.id ?? '';
  if (look === next) return;
  look = next;
  stageReady = false;
  stage.classList.add('pending');
  stage.style.transformOrigin = 'top center';
  stage.style.scale = style?.scale ?? '';
  stage.src = origin + '/index.html' + (look ? '?look=' + look : '');
}

// Reuse the overlay's isolated, bundled model. No account or avatar URL crosses into this frame.
const link = overlayEnd({
  toFrame: word => stage.contentWindow?.postMessage(word, origin),
  event(event) {
    if (event.type === 'ready') {
      face.pageReady(stageFormats(event.formats));
      link.send({ type: 'zoom', level: 'half' });
      const style = Object.values(looks).find(item => item.id === look);
      if (style) link.send({ type: 'tuning', emotions: { neutral: style.pose } });
      else if (page === 'home') link.send({ type: 'emotion', emotion: 'happy' });
      link.send({ type: 'active', active: !document.hidden });
      stageReady = true;
      if (waitingAudio && playing) {
        link.send({ type: 'play', id: playing, audio: waitingAudio });
        waitingAudio = '';
      }
      pose();
    } else if (isModelReport(event)) {
      face.said(event);
    } else if (event.type === 'playback' && playing && event.id === playing) {
      if (event.status === 'started') {
        phase = 'speaking';
        watchPlayback(Number(event.duration) > 0 ? Number(event.duration) * 1000 + 2000 : 90000);
      } else if (event.status === 'ended' || event.status === 'failed') {
        stopPlayback();
        if (event.status === 'failed') feedback = 'I couldn’t play that reply. You can still read it here.';
      }
      render();
    }
  },
});
const avatarStatus = button('avatar-status');
const face = new OverlayFace(
  word => link.send({ ...word }),
  state => {
    stage.classList.toggle('pending', state !== 'ready');
    avatarStatus.hidden = state === 'ready';
    avatarStatus.disabled = state !== 'failed';
    avatarStatus.textContent = state === 'failed' ? 'Avatar unavailable · Retry' : 'Loading avatar…';
  },
  () => { stage.src = stage.src; },
  word => link.send(word),
);
avatarStatus.onclick = () => face.retry();
window.addEventListener('message', event => {
  if (event.origin === origin && event.source === stage.contentWindow && (event.data?.look ?? '') === look) {
    link.heard(event.data);
  }
});
face.select(null);
link.start();

function pose() {
  const state = phase === 'listening' || phase === 'speaking' ? phase
    : phase === 'sending' || phase === 'transcribing' ? 'thinking' : 'idle';
  link.send({ type: 'state', state });
}

function stopPlayback() {
  window.clearTimeout(playbackTimer);
  waitingAudio = '';
  if (playing) {
    playing = '';
    link.send({ type: 'stop' });
    phase = 'idle';
  }
}

function watchPlayback(delay: number) {
  window.clearTimeout(playbackTimer);
  playbackTimer = window.setTimeout(() => {
    stopPlayback();
    feedback = 'Voice playback stopped. You can read the reply here.';
    render();
  }, delay);
}

function show(next: Page) {
  if (page === next) return;
  page = next;
  feedback = '';
  for (const section of document.querySelectorAll('section')) section.hidden = section.id !== next;
  el('back').hidden = next === 'home' || next === 'chat';
  if (next === 'settings' && view) {
    characterName.value = view.name;
    personality.value = view.personality;
    presets.replaceChildren(new Option('Custom', ''));
    for (const option of view.presets) {
      const palette = styleFor(option.name)?.palette ?? 'Silver';
      presets.add(new Option(option.name + ' · ' + palette, option.name));
      if (option.name === view.name && option.personality === view.personality) presets.value = option.name;
    }
  }
  render();
  document.querySelector('.dialog')!.scrollTop = 0;
  if (next === 'chat' && !message.disabled) message.focus();
  else el(next).querySelector('h1')!.focus();
}

function showMode() {
  if (!view) return;
  if (view.mode !== 'local') show(view.mode);
  else show(view.agent === 'ready' || view.agent === 'responding' ? 'chat' : 'setup');
}

function renderPresets(current: WelcomeView) {
  const choices = el('choices');
  const existing = choices.querySelectorAll('button');
  if (existing.length !== current.presets.length || current.presets.some((p, i) => p.name !== existing[i]?.textContent)) {
    choices.replaceChildren();
    for (const preset of current.presets) {
      const pick = document.createElement('button');
      pick.className = 'secondary';
      pick.textContent = preset.name;
      pick.title = (styleFor(preset.name)?.palette ?? 'Silver') + ' · Ayaka style';
      pick.onclick = () => run(() => api.setCharacter(preset.name, preset.personality));
      choices.append(pick);
    }
  }
  for (const pick of choices.querySelectorAll('button')) {
    pick.setAttribute('aria-pressed', String(pick.textContent === current.name));
    pick.disabled = action;
  }
}

const speechStatus = {
  off: 'Voice and microphone are off.',
  preparing: 'Preparing Whisper and a voice on this PC…',
  ready: 'Whisper is ready on this PC.',
  failed: 'Voice setup needs attention. You can still type.',
};
const phaseLabel = {
  idle: 'Agent connected', requesting: 'Waiting for microphone access…', listening: 'Listening on this PC…',
  transcribing: 'Transcribing on this PC…', sending: 'Waiting for a reply…',
  playing: 'Preparing voice…', speaking: 'Speaking',
};

function render() {
  if (closed) return;
  pose();
  const current = view;
  const busy = phase !== 'idle' && !playing;
  const local = page === 'setup' || page === 'chat' || page === 'settings';
  const localLook = current?.look ?? (page === 'settings' ? characterName.value : current?.name);
  styleAvatar(local ? localLook ?? '' : '');
  el('gear').hidden = page !== 'chat' && page !== 'setup';
  button('gear').disabled = action || busy || current?.agent === 'responding';
  for (const id of ['local', 'connect', 'back', 'sign-in', 'copy', 'copy-again', 'retry', 'modules', 'switch', 'save', 'providers', 'custom', 'ollama', 'studio', 'studio-setup']) {
    button(id).disabled = action;
  }
  if (current) {
    if (page === 'setup') {
      el('setup-title').textContent = current.copied ? 'Over to your agent.' : 'Bring your agent.';
      el('instructions').textContent = current.copied
        ? 'Paste the message into your AI agent. You can pick a character while you wait.'
        : 'Copy the setup message and paste it into your AI agent. I’ll wait here.';
      el('waiting').hidden = !current.copied;
      el('alternatives').hidden = current.copied;
      el('copy-label').textContent = current.copied ? 'Copy setup message again' : 'Copy setup message';
      el('setup-speech').textContent = current.note || speechStatus[current.speech];
      el('choices').parentElement!.querySelector('h2')!.textContent = current.customized
        ? current.name + ' is ready.' : 'Who would you like to meet?';
      el('choices').hidden = !!current.customized;
      if (current.copied && !current.customized) renderPresets(current);
    }
    if (page === 'chat') {
      el('name').textContent = current.name;
      const pending = busy || current.agent === 'responding';
      el('connection').textContent = current.agent === 'responding' && phase === 'idle'
        ? phaseLabel.sending : phase === 'idle' && current.provider ? current.provider : phaseLabel[phase];
      el('compose').hidden = phase === 'listening' || phase === 'requesting' || phase === 'transcribing';
      message.disabled = pending;
      button('send').disabled = pending || !message.value.trim();
      button('mic').hidden = current.speech !== 'ready';
      button('mic').disabled = pending || !!message.value.trim();
      el('finish').hidden = phase !== 'listening';
      el('stop').hidden = !pending && !playing;
      el('stop').textContent = playing ? 'Stop voice' : 'Cancel';
      el('voice-hint').textContent = current.speech !== 'ready' ? speechStatus[current.speech]
        : phase === 'listening' ? 'Up to 30 seconds. Your chat provider receives the transcript.'
        : (current.muted ? 'Voice replies muted. ' : '') + 'Use the mic to talk, then stop to send.';
    }
    if (page === 'settings') {
      el('copy-again').hidden = !!current.provider;
      el('character').hidden = !!current.customized;
      el('studio-summary').textContent = current.customized ? current.name + ' · Edit, import or export a card'
        : 'Import a card, pick traits or try AI Assist';
      input('mute').checked = current.muted;
      input('mute').disabled = action;
    }
  }
  el('retry').hidden = !local || current?.speech !== 'failed' || busy;
  const notice = feedback || (page === 'setup' && current?.copied ? '' : current?.note) || '';
  el('notice').textContent = notice;
  el('notice').hidden = !notice;
}

function receive(next: WelcomeView) {
  if (closed) return;
  // An agent can update the character in its reply. Only reset a conversation for
  // an explicit mode or settings change, otherwise that reply would be lost.
  const edited = next.customized && view && (view.personality !== next.personality || view.name !== next.name ||
    view.look !== next.look || view.greeting !== next.greeting || !view.customized);
  greeting.textContent = next.greeting || 'What’s on your mind?';
  if (view && (edited || view.mode !== next.mode || view.provider !== next.provider || (page === 'settings' && view.name !== next.name))) {
    cancel();
    thread.replaceChildren(greeting);
    message.value = '';
  }
  if (next.muted) stopPlayback();
  if (next.agent === 'closed' || next.agent === 'waiting') {
    if (phase !== 'idle') cancel();
  }
  const previousMode = view?.mode;
  view = next;
  if (edited && page === 'settings') feedback = 'Character saved.';
  if (!page || previousMode !== next.mode || (next.mode === 'local' && page !== 'settings')) showMode();
  render();
}

// One operation at a time. A pushed view wins over an older snapshot.
async function refresh() {
  const before = view;
  const next = await api.view();
  if (before === view) receive(next);
}
async function run(task: () => Promise<void>, after?: () => void) {
  if (action || closed) return;
  action = true;
  feedback = '';
  render();
  try {
    await task();
    await refresh();
    if (!closed) after?.();
  } catch {
    feedback = 'That didn’t work. Please try again.';
  } finally {
    action = false;
    render();
  }
}

button('local').onclick = () => run(() => api.choose('local'));
button('connect').onclick = () => show('account');
button('sign-in').onclick = () => run(() => api.choose('account'));
button('back').onclick = () => {
  if (page === 'settings') showMode();
  else if (view?.mode === 'home') show('home');
  else void run(() => api.choose('home'));
};
button('copy').onclick = button('copy-again').onclick = () => run(async () => {
  if (!await api.copy()) feedback = view?.note || 'Couldn’t copy the setup message. Try again.';
  else feedback = page === 'settings' ? 'Copied. Paste the message into your AI agent.' : 'Setup message copied.';
});
button('retry').onclick = () => run(() => api.speech());
button('gear').onclick = () => {
  stopPlayback();
  show('settings');
};
button('switch').onclick = () => run(() => api.choose('home'));
button('studio').onclick = button('studio-setup').onclick = () => run(() => api.studio());
button('providers').onclick = button('custom').onclick = () => run(() => api.providers());
button('ollama').onclick = () => run(async () => {
  button('ollama').textContent = 'Looking…';
  try {
    if (!await api.ollama()) feedback = 'Start Ollama with a chat model installed, or choose Other AI & voice.';
  } finally {
    button('ollama').textContent = 'Use Ollama';
  }
});
button('modules').onclick = () => run(() => api.modules());
input('mute').onchange = () => {
  const muted = input('mute').checked;
  void run(() => api.mute(muted));
};
presets.onchange = () => {
  const preset = view?.presets.find(option => option.name === presets.value);
  if (preset) {
    characterName.value = preset.name;
    personality.value = preset.personality;
    styleAvatar(preset.name);
  }
};
characterName.oninput = personality.oninput = () => { presets.value = ''; };
el('character').onsubmit = event => {
  event.preventDefault();
  const name = characterName.value.trim();
  const role = personality.value.trim();
  if (!name || !role) {
    feedback = 'Give your character a name and a role or personality.';
    render();
    return;
  }
  void run(() => api.setCharacter(name, role), showMode);
};

function append(text: string, fromUser = false) {
  if (!text.trim()) return;
  const line = document.createElement('p');
  const label = document.createElement('b');
  label.textContent = fromUser ? 'You' : view?.name ?? '';
  if (fromUser) line.className = 'you';
  line.append(label, text);
  thread.querySelector('#hello')?.remove();
  thread.append(line);
  while (thread.childElementCount > 40) thread.firstElementChild?.remove();
  thread.scrollTop = thread.scrollHeight;
}

function connected() {
  return !closed && page === 'chat' && view?.agent === 'ready';
}

async function send(text: string) {
  if (!text || !connected() || (phase !== 'idle' && !playing)) return;
  stopPlayback();
  const owner = ++turn;
  message.value = '';
  append(text, true);
  phase = 'sending';
  feedback = '';
  render();
  button('stop').focus();
  try {
    const reply = await api.send(text);
    if (owner !== turn) return;
    append(reply.text);
    feedback = reply.note;
    if (reply.audio && !view?.muted && !document.hidden) {
      playing = String(owner);
      phase = 'playing';
      if (!stageReady) {
        waitingAudio = reply.audio;
        watchPlayback(8000);
      } else if (link.send({ type: 'play', id: playing, audio: reply.audio })) watchPlayback(8000);
      else {
        stopPlayback();
        feedback = 'Voice playback is unavailable. You can read the reply here.';
      }
    }
    if (!reply.text.trim() && reply.note) message.value = text;
  } catch {
    if (owner === turn) {
      feedback = 'Your agent didn’t reply. Check the connection and try again.';
      message.value = text;
    }
  } finally {
    if (owner === turn) {
      if (!playing) phase = 'idle';
      render();
      message.focus();
    }
  }
}

const rate = 16000;
const seconds = 30;
let recording: Float32Array | undefined;
let used = 0;
const capture = new WorkletCapture({
  sampleRate: rate,
  workletUrl: 'js/mic-worklet.js',
  acquire: () => navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  }),
  onSamples(samples) {
    if (!recording || phase !== 'listening') return;
    const count = Math.min(recording.length - used, samples.length);
    recording.set(samples.subarray(0, count), used);
    used += count;
    if (used === recording.length) void finish();
  },
  onError() {
    cancel();
    feedback = 'Couldn’t use the microphone. Check access or type a message.';
    render();
  },
});

function stopMic() {
  window.clearTimeout(micTimer);
  capture.stop();
  recording = undefined;
  used = 0;
}

function cancel() {
  turn++;
  stopMic();
  stopPlayback();
  if (phase === 'transcribing' || phase === 'sending' || view?.agent === 'responding') api.cancel();
  phase = 'idle';
  feedback = '';
}

async function listen() {
  if (!connected() || view?.speech !== 'ready' || (phase !== 'idle' && !playing) || message.value.trim()) return;
  stopPlayback();
  const owner = ++turn;
  phase = 'requesting';
  feedback = '';
  render();
  button('stop').focus();
  await capture.start();
  if (owner !== turn) return;
  recording = new Float32Array(rate * seconds);
  phase = 'listening';
  micTimer = window.setTimeout(() => void finish(), seconds * 1000);
  render();
  button('finish').focus();
}

async function finish() {
  if (phase !== 'listening' || !recording) return;
  const owner = turn;
  const samples = recording.slice(0, used);
  stopMic();
  phase = 'transcribing';
  render();
  button('stop').focus();
  try {
    const text = samples.length ? (await api.transcribe(samples)).trim() : '';
    if (owner !== turn) return;
    phase = 'idle';
    if (text && connected()) return void send(text);
    feedback = 'I didn’t catch that. Try again or type a message.';
  } catch {
    if (owner !== turn) return;
    phase = 'idle';
    feedback = 'Couldn’t transcribe that clip. Try again or type a message.';
  }
  render();
  message.focus();
}

el('compose').onsubmit = event => {
  event.preventDefault();
  void send(message.value.trim());
};
message.oninput = () => {
  button('send').disabled = !message.value.trim();
  button('mic').disabled = !!message.value.trim();
};
button('mic').onclick = () => void listen();
button('finish').onclick = () => void finish();
button('stop').onclick = () => {
  cancel();
  render();
  message.focus();
};
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing) return;
  if (page === 'chat') button('stop').click();
  else if (!el('back').hidden) button('back').click();
});
document.addEventListener('visibilitychange', () => {
  link.send({ type: 'active', active: !document.hidden });
  if (document.hidden && (phase === 'listening' || phase === 'requesting' || phase === 'transcribing' || playing)) {
    cancel();
    render();
  }
});
const unsubscribe = api.listen(receive);
window.addEventListener('pagehide', () => {
  closed = true;
  unsubscribe();
  cancel();
}, { once: true });
void refresh().catch(() => {
  show('home');
  feedback = 'Couldn’t load your settings. Choose how to connect.';
  render();
});
