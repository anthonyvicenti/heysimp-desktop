import type { ProviderUpdate, ProviderView } from '../lib/providers';

const api = window.providers;
const get = (id: string) => document.getElementById(id)!;
const input = (id: string) => get(id) as HTMLInputElement;
const button = (id: string) => get(id) as HTMLButtonElement;
const select = (id: string) => get(id) as HTMLSelectElement;
const fieldset = (id: string) => get(id) as HTMLFieldSetElement;
const chat = select('chat');
const voice = select('voice');
const installed = select('installed');
const model = input('ollama-model');
const server = input('server');
const system = select('system-voice');
const apply = button('apply');
const notice = get('notice');
type Service = 'llm' | 'tts';
let saved: ProviderView;
let closed = false;
let busy = false;
let discovery = 0;
let audio: AudioContext | undefined;

function status(message: string, error = false) {
  notice.textContent = message;
  notice.toggleAttribute('data-error', error);
}

function message(error: unknown) {
  const detail = error && typeof error === 'object' && 'message' in error ? error.message : undefined;
  const text = typeof detail === 'string' ? detail.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : '';
  const echoed = ['llm-key', 'tts-key'].some(id => {
    const key = input(id).value.trim();
    return key && text.includes(key);
  });
  return text && !echoed ? text : 'Couldn’t complete that request. Check your settings and try again.';
}

function stopPreview() {
  if (!audio) return;
  const context = audio;
  audio = undefined;
  void context.close().catch(() => {});
  get('preview-label').textContent = 'Preview voice';
}

function clearKey(service: Service) {
  input(service + '-key').value = '';
  input(service + '-remove').checked = false;
}

function cleanup() {
  closed = true;
  discovery++;
  stopPreview();
  clearKey('llm');
  clearKey('tts');
}
function close() {
  cleanup();
  api.close();
}
window.addEventListener('pagehide', cleanup, { once: true });
button('cancel').onclick = close;
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || button('cancel').disabled) return;
  if (audio) {
    stopPreview();
    status('');
  } else close();
});

async function action(label: string, run: () => Promise<void>) {
  if (busy || closed) return;
  stopPreview();
  busy = apply.disabled = fieldset('options').disabled = true;
  status(label);
  try {
    await run();
  } catch (error) {
    stopPreview();
    if (!closed) status(message(error), true);
  } finally {
    if (!closed) busy = apply.disabled = fieldset('options').disabled = false;
  }
}

function keyStatus(service: Service) {
  const key = input(service + '-key');
  const remove = input(service + '-remove');
  const original = saved[service];
  const changed = original.url !== input(service + '-url').value.trim();
  remove.parentElement!.hidden = !original.hasKey;
  key.disabled = remove.checked;
  key.required = original.hasKey && changed && !remove.checked;
  key.placeholder = original.hasKey && !changed && !remove.checked ? 'Saved · enter a replacement' : '';
  get(service + '-status').textContent = key.required ? 'The address changed. Enter a key for this server or remove the saved key.'
    : !saved.persistent ? 'Keys are kept only until you quit HeySimp.' : '';
}

for (const service of ['llm', 'tts'] as const) {
  input(service + '-url').oninput = () => {
    // A key typed for one server must never follow an edit to the address.
    input(service + '-key').value = '';
    keyStatus(service);
  };
  input(service + '-remove').onchange = () => {
    input(service + '-key').value = '';
    keyStatus(service);
  };
}

function keyValue(service: Service): string | undefined {
  return input(service + '-remove').checked ? '' : input(service + '-key').value.trim() || undefined;
}

// A voice preview never needs a pending chat key. Hidden providers retain the
// original settings, even if the user explored their controls before switching.
function update(preview = false): ProviderUpdate {
  const { llm, tts, ollama, systemVoice } = saved;
  const options: ProviderUpdate = {
    llm, tts, ollama, systemVoice,
    chat: preview ? saved.chat : chat.value as ProviderView['chat'],
    voice: voice.value as ProviderView['voice'],
  };
  if (!preview && options.chat === 'compatible') {
    options.llm = { ...llm, url: input('llm-url').value.trim(), model: input('llm-model').value.trim() };
    options.llmKey = keyValue('llm');
  } else if (!preview && options.chat === 'ollama') {
    options.ollama = { url: server.value.trim(), model: installed.value || model.value.trim() };
  }
  if (options.voice === 'compatible') {
    options.tts = {
      ...tts, url: input('tts-url').value.trim(), model: input('tts-model').value.trim(),
      voice: input('tts-voice').value.trim(),
    };
    options.ttsKey = keyValue('tts');
  } else if (options.voice === 'system') options.systemVoice = system.value;
  return options;
}

function showManual() {
  model.disabled = get('manual').hidden = Boolean(installed.value);
}
function modelChoices(names: string[], selected: string) {
  installed.replaceChildren(...names.map(name => new Option(name, name)), new Option('Enter a model name…', ''));
  installed.value = names.includes(selected) ? selected : '';
  installed.hidden = get('installed-label').hidden = !names.length;
  model.value = selected;
  showManual();
}

async function discover() {
  if (!server.reportValidity()) return;
  const ticket = ++discovery;
  const target = server.value.trim();
  const note = get('discovery');
  button('refresh').disabled = true;
  note.textContent = 'Looking for installed models…';
  try {
    const names = await api.models(target);
    if (ticket !== discovery) return;
    const manual = installed.value || model.value;
    // Auto-select only on first setup. Refresh must never replace an
    // existing model just because it is missing from the latest list.
    modelChoices(names, manual || names[0] || '');
    note.textContent = !names.length ? 'No models found. Install a model in Ollama, then refresh.'
      : manual && !names.includes(manual) ? 'This model isn’t listed. Check the name or select an installed model.' : '';
  } catch {
    if (ticket !== discovery) return;
    modelChoices([], installed.value || model.value);
    note.textContent = 'Couldn’t reach Ollama. Start it, check the server address and install a model, then refresh.';
  } finally {
    if (ticket === discovery) button('refresh').disabled = false;
  }
}
button('refresh').onclick = discover;
installed.onchange = () => {
  model.value = installed.value;
  get('discovery').textContent = '';
  showManual();
  if (!installed.value) model.focus();
};
server.oninput = () => {
  discovery++;
  button('refresh').disabled = false;
  modelChoices([], installed.value || model.value);
  get('discovery').textContent = 'Refresh to see models at this address.';
};

async function listVoices() {
  try {
    const names = await api.voices();
    if (closed) return;
    const selected = system.value;
    system.replaceChildren(new Option(names.length ? 'Automatic · ' + names[0] : 'Automatic', ''), ...names.map(name => new Option(name, name)));
    if (selected && !names.includes(selected)) system.add(new Option(selected + ' (unavailable)', selected));
    system.value = selected;
    get('voices-note').textContent = names.length ? '' : 'No named voices found. Try Automatic.';
  } catch {
    if (!closed) get('voices-note').textContent = 'Couldn’t list system voices. Try Automatic.';
  }
}

function showProvider(id: string, show: boolean) {
  fieldset(id).disabled = fieldset(id).hidden = !show;
}
function showChat() {
  const agent = chat.value === 'agent';
  showProvider('agent', agent);
  showProvider('ollama', chat.value === 'ollama');
  showProvider('llm', chat.value === 'compatible');
  get('hosted-chat').hidden = chat.value !== 'heysimp';
  get('pairing').textContent = saved.paired ? 'An agent is paired. Copy a new message to use another agent.'
    : 'Paste the setup message into Codex or another agent to have it reply as your character.';
  get('chat-note').textContent = chat.value === 'heysimp' ? '' : saved.connected
    ? 'This AI receives character context and chat history. Conversations still sync with HeySimp.'
    : agent ? 'Your agent may use its own cloud service.'
    : chat.value === 'compatible' ? 'This server receives your messages and character context.'
    : 'Choose an installed model. Your Ollama server handles these messages.';
  if (chat.value === 'ollama') void discover();
  else {
    discovery++;
    button('refresh').disabled = false;
  }
  keyStatus('llm');
}
function showVoice() {
  showProvider('system', voice.value === 'system');
  showProvider('tts', voice.value === 'compatible');
  get('hosted-voice').hidden = voice.value !== 'heysimp';
  button('preview').hidden = voice.value === 'heysimp';
  get('voice-note').textContent = voice.value === 'compatible'
    ? 'This server receives spoken text. A preview sends a short sample.' : '';
  if (voice.value === 'system') void listVoices();
  keyStatus('tts');
}
chat.onchange = () => { clearKey('llm'); showChat(); };
voice.onchange = () => { clearKey('tts'); showVoice(); };
fieldset('options').oninput = () => {
  stopPreview();
  status('');
};
button('kokoro').onclick = () => {
  stopPreview();
  clearKey('tts');
  input('tts-url').value = 'http://127.0.0.1:8880/v1';
  input('tts-model').value = 'kokoro';
  input('tts-voice').value = 'af_heart';
  keyStatus('tts');
  status('Start your local Kokoro server before previewing.');
};

button('preview').onclick = async () => {
  if (audio) {
    stopPreview();
    return;
  }
  for (const field of fieldset('tts').querySelectorAll('input')) {
    if (!field.reportValidity()) return;
  }
  await action('Preparing a sample…', async () => {
    const context = new AudioContext();
    audio = context;
    const sample = await api.preview(update(true));
    if (context !== audio) return;
    const bytes = Uint8Array.from(atob(sample), ch => ch.charCodeAt(0));
    const sound = await context.decodeAudioData(bytes.buffer);
    if (context !== audio) return;
    const source = context.createBufferSource();
    source.buffer = sound;
    source.connect(context.destination);
    source.onended = () => { if (audio === context) stopPreview(); };
    source.start();
    status('');
    get('preview-label').textContent = 'Stop preview';
  });
};

button('pair').onclick = () => action('Copying…', async () => {
  await api.copyAgent();
  status('Copied. Paste into your agent and save to use it for chat.');
});
button('codex').onclick = () => action('Copying…', async () => {
  await api.copyCodex();
  status('Copied work bridge instructions. For a game, use its prompt in Modules.');
});
button('modules').onclick = () => action('Opening Modules…', async () => {
  await api.modules();
  status('');
});
get('settings').onsubmit = event => {
  event.preventDefault();
  void action('Saving…', async () => {
    button('cancel').disabled = true;
    try {
      await api.save(update());
      if (!closed) close();
    } finally {
      button('cancel').disabled = false;
    }
  });
};

async function load() {
  try {
    saved = await api.view();
    if (closed) return;
    if (!saved.connected) {
      for (const control of [chat, voice]) control.querySelector('option[value="heysimp"]')?.remove();
    }
    get('mode').textContent = saved.connected ? 'HeySimp account' : 'Local Only';
    get('mode').hidden = false;
    button('codex').hidden = get('work-note').hidden = !saved.connected;
    chat.value = saved.chat;
    voice.value = saved.voice;
    server.value = saved.ollama.url;
    modelChoices([], saved.ollama.model);
    for (const key of ['llm', 'tts'] as const) {
      input(key + '-url').value = saved[key].url;
      input(key + '-model').value = saved[key].model;
    }
    input('tts-voice').value = saved.tts.voice;
    if (saved.systemVoice) system.add(new Option(saved.systemVoice, saved.systemVoice, true, true));
    fieldset('options').hidden = fieldset('options').disabled = apply.disabled = false;
    showChat();
    showVoice();
    status('');
  } catch (error) {
    if (!closed) status(message(error), true);
  }
}
void load();
