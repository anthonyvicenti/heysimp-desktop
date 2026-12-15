import { APPROVED_EXTRAS, PROCEDURAL_CONTROLS, type AvatarMapping } from '../../../engine/core/contract/avatarMapping.ts';
import type { AvatarEntry, AvatarFormat } from '../../../engine/core/contract/avatars.ts';
import { EMOTIONS, isEmotion } from '../../../engine/core/voice/emotion.ts';
import { galleryEntries, SOURCE_LABEL } from '../../../engine/lib/avatarGallery.ts';
import { StageFace, type FaceStatus } from '../../../engine/lib/stageFace.ts';
import { madeUpVoice, TALK_PREVIEW_MS } from '../../../engine/lib/stagePreview.ts';
import type { ModelsAction, ModelsBridge, ModelsView } from '../lib/models';
import { previewActions, PreviewPortraits } from './modelGallery';
import { isModelReport, overlayEnd, stageFormats } from './stageLink';

const models = (window as unknown as { models: ModelsBridge }).models;
const origin = 'app://stage';
const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;
const input = (id: string) => element(id) as HTMLInputElement;
const frame = element('stage') as HTMLIFrameElement;
const target = element('target') as HTMLSelectElement;
const source = element('source') as HTMLSelectElement;
const manage = element('manage') as HTMLDetailsElement;
const rename = element('rename-dialog') as HTMLDialogElement;
const discard = element('discard-dialog') as HTMLDialogElement;
const stage = new StageFace();
const portraits = new PreviewPortraits();
const formatName = { vrm: 'VRM', pro2d: 'Pro2D', live2d: 'Live2D' };
let view: ModelsView | undefined;
let formats: AvatarFormat[] = [];
let selected: string | null | undefined;
let loadId: number | undefined;
let busy = false;
let request = 0;
let modified = false;
let remapping = false;
let mapping: AvatarMapping | undefined;
let stopTalking: (() => void) | undefined;
let talkTimer = 0;
let zoom = 'half';
let cue = 'happy';

const link = overlayEnd({
  toFrame: (message) => frame.contentWindow?.postMessage(message, origin),
  event(event) {
    if (event.type === 'ready') {
      formats = stageFormats(event.formats);
      stage.page((word) => {
        if (word.url === selected) {
          portraits.cancel();
          loadId = word.loadId;
          send({ type: 'tuning', emotions: {}, ...view?.preview?.asset.tuning });
          send({ ...word });
        }
      }, formats, (word) => send({ ...word }));
      send({ type: 'zoom', level: zoom });
      send({ type: 'active', active: !!view?.preview && !document.hidden });
      if (!view && !busy) refresh();
    } else if (event.type === 'portrait') {
      if (portraits.receive(event, view?.preview)) drawPortraits();
    } else if (isModelReport(event)) {
      stage.said(event);
    }
  },
});
function send(command: Record<string, unknown>) { link.send(command); }

function idle() {
  clearTimeout(talkTimer);
  stopTalking?.();
  stopTalking = undefined;
  send({ type: 'state', state: 'idle' });
  send({ type: 'emotion', emotion: 'neutral' });
  send({ type: 'expression', id: null });
}

function test(talking: boolean, key: string) {
  idle();
  if (isEmotion(key)) send({ type: 'emotion', emotion: key });
  else if (key.startsWith('blink')) send({ type: 'blink' });
  else if (key !== 'mouth') send({ type: 'expression', id: key });
  if (talking || key === 'mouth') {
    send({ type: 'state', state: 'speaking' });
    stopTalking = madeUpVoice((level) => send({ type: 'mouth', level }));
    talkTimer = window.setTimeout(idle, TALK_PREVIEW_MS);
  }
}

function note(text: string, error = false) {
  element('note').textContent = text;
  element('note').classList.toggle('error', error);
}

function refresh() { void act({ type: 'list', formats }); }
async function act(action: ModelsAction) {
  if (busy && action.type !== 'cancel') return;
  const mine = ++request;
  busy = true;
  controls();
  note(action.type === 'list' ? 'Refreshing…' : action.type === 'preview' ? 'Opening preview…' : '');
  try {
    const result = await models.act(action);
    if (request !== mine) return;
    if (!result) return note('Could not finish. Reopen Models and try again.', true);
    const current = new Map(result.entries.map((model) => [model.slug, model.revision]));
    for (const model of view?.entries ?? []) {
      if (current.get(model.slug) !== model.revision) portraits.forget(model);
    }
    view = result;
    if (!result.error && (action.type === 'save' || action.type === 'use')) {
      modified = false;
      clearFilters();
    }
    render();
    if (action.type === 'save' && !result.error) {
      element('library').querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    }
    note(result.error || result.note || '', !!result.error);
    if (!result.error && !result.picked && !result.preview && current.has(result.wearing) &&
        (action.type === 'list' || action.type === 'cancel' || action.type === 'delete')) {
      queueMicrotask(() => void act({ type: 'preview', slug: result.wearing }));
    }
  } catch {
    if (request === mine) note('Could not finish. Try again.', true);
  } finally {
    if (request === mine) { busy = false; controls(); }
  }
}

function switchTo(action: ModelsAction) {
  if (busy && action.type !== 'cancel') return;
  if (!modified) return void act(action);
  discard.onclose = () => {
    if (discard.returnValue === 'discard') void act(action);
  };
  discard.returnValue = '';
  discard.showModal();
}

function clearFilters() {
  source.value = input('search').value = '';
  element('library').scrollTop = 0;
}

const thumbnails = new Map<AvatarEntry, HTMLImageElement>();
function drawPortraits() {
  for (const [model, img] of thumbnails) {
    const data = portraits.get(model);
    if (data) img.src = data;
    else img.removeAttribute('src');
    img.hidden = !data;
  }
}

function gallery() {
  if (!view) return;
  const nav = element('library');
  const focus = (document.activeElement as HTMLElement | null)?.dataset.slug;
  const template = element('card') as HTMLTemplateElement;
  const entries = galleryEntries(view.entries, view.wearing, input('search').value)
    .filter((model) => !source.value || model.source === source.value);
  element('empty').hidden = !!entries.length;
  const fragment = document.createDocumentFragment();
  let restore: HTMLButtonElement | undefined;
  thumbnails.clear();
  for (const model of entries) {
    const card = template.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
    card.dataset.slug = model.slug;
    card.dataset.tone = String([...model.slug].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 5);
    card.setAttribute('aria-pressed', String(model.slug === view.preview?.model.slug));
    card.querySelector<HTMLElement>('.badge')!.hidden = model.slug !== view.wearing;
    card.querySelector('strong')!.textContent = model.name;
    const label = card.querySelector('small')!;
    label.textContent = model.unavailable ? 'Unavailable' : SOURCE_LABEL[model.source] + ' · ' + formatName[model.format];
    label.classList.toggle('error', !!model.unavailable);
    card.title = model.name + (model.unavailable ? ' · ' + model.unavailable : '');
    thumbnails.set(model, card.querySelector('img')!);
    card.onclick = () => preview(model.slug);
    if (focus === model.slug) restore = card;
    fragment.append(card);
  }
  drawPortraits();
  nav.replaceChildren(fragment);
  restore?.focus({ preventScroll: true });
}

function preview(slug: string) {
  if (slug !== view?.preview?.model.slug) switchTo({ type: 'preview', slug });
}

function render() {
  if (!view) return;
  const { picked, preview } = view;
  const wearing = view.entries.find((entry) => entry.slug === view?.wearing);
  button('wearing').hidden = !view.character;
  button('wearing').textContent = view.character + ' wears ' + (wearing?.name ?? 'an unavailable model');
  button('wearing').disabled = !wearing;
  element('formats').textContent = view.imports.length
    ? view.imports.map((f) => f === 'vrm' ? 'VRM' : f === 'pro2d' ? 'Pro2D ZIP' : 'Cubism ZIP').join(' · ') + ' · Up to 32 MiB'
    : 'New uploads are unavailable in this build.';
  gallery();
  element('confirm').hidden = !picked;
  if (picked) {
    element('file').textContent = picked.name + ' · ' + (picked.size / (1024 * 1024)).toFixed(2) + ' MiB';
    button('upload').textContent = view.error ? 'Retry upload' : 'Upload and preview';
  } else input('permission').checked = false;
  element('title').textContent = element('title').title = preview?.model.name ?? (picked ? 'Upload model' : 'Choose a model');
  if (selected !== preview?.url) {
    selected = preview?.url;
    portraits.cancel();
    loadId = undefined;
    idle();
    modified = remapping = false;
    mapping = undefined;
    send({ type: 'active', active: !!preview && !document.hidden });
    editing(false);
    cue = 'happy';
    (element('mapping') as HTMLDetailsElement).open = false;
    stage.set({
      wanted: !preview || preview.model.unavailable ? { kind: 'unknown' } :
        preview.url === null ? { kind: 'builtIn' } : { kind: 'model', url: preview.url, ...preview.asset },
      list: null, inView: true,
    });
  }
  showStage();
}

function controls() {
  const preview = view?.preview;
  const status = stage.getState().status;
  const actions = previewActions(preview, view?.wearing ?? '', status.phase === 'ready', modified);
  const uploading = !!(view?.picked || preview?.draft);
  element('state').textContent = view?.picked ? 'Private upload' : preview?.draft ? 'Unsaved preview'
    : actions.active ? 'In use by ' + view?.character : 'Preview';
  element('gallery').inert = uploading;
  element('library').setAttribute('aria-busy', String(busy));
  button('pick').disabled = busy || uploading || !view?.imports.length;
  button('refresh').disabled = busy || uploading;
  button('upload').disabled = busy || !input('permission').checked;
  button('cancel').hidden = !uploading;
  button('cancel').disabled = busy && !view?.picked;
  button('save').hidden = !actions.save;
  button('save').textContent = preview?.draft ? 'Save to library' : 'Save expressions';
  button('save').classList.toggle('primary', !actions.use && !preview?.draft);
  button('save').disabled = busy || remapping;
  button('use').hidden = !actions.use;
  button('use').disabled = busy || remapping;
  manage.hidden = !actions.rename && !actions.remove;
  button('rename').hidden = !actions.rename;
  button('delete').hidden = !actions.remove;
  manage.inert = busy;
  element('framing').hidden = element('tests').hidden = !actions.ready;
  if (!actions.ready) editing(false);
  element('editor').inert = busy;
  element('editor').setAttribute('aria-busy', String(remapping));
  element('mapping').hidden = !actions.customize || !mapping;
  frame.classList.toggle('waiting', !actions.ready);
  element('loading').hidden = actions.ready || !!view?.picked;
  button('retry').hidden = !preview || !!preview.model.unavailable || status.phase !== 'fallback';
}

function outcome(key: string) {
  const source = mapping?.rows[key]?.source;
  if (key === 'neutral' && source === 'rest') return 'At rest';
  if (source === 'blend' || source === 'pose') return 'Approximate';
  return !source || source === 'rest' ? 'Unavailable' : source === 'override' ? 'Custom' : 'Mapped';
}

function showStage() {
  const preview = view?.preview;
  const status = stage.getState().status;
  let text = '';
  if (preview?.model.unavailable) text = preview.model.unavailable;
  else if (preview && status.phase === 'ready') {
    const command = portraits.request(preview, loadId);
    if (command) send(command);
    mapping = status.mapping;
    const retest = remapping;
    remapping = false;
    showExpressions(status);
    if (retest) test(false, cue);
  } else if (preview) {
    portraits.cancel();
    text = status.phase === 'fallback' ? 'This preview failed. Your current model is unchanged.'
      : status.phase === 'loading' ? 'Loading ' + Math.round(status.fraction * 100) + '%' : 'Starting preview…';
  }
  element('status').textContent = text;
  controls();
}

function editing(open: boolean) {
  element('editor').hidden = !open;
  element('gallery').hidden = open;
  button('emotions').hidden = open;
}

function showExpressions(status: Extract<FaceStatus, { phase: 'ready' }>) {
  const emotions = EMOTIONS.map(outcome);
  element('summary').textContent = status.rig && mapping ? [
    status.rig.lipSync ? 'Lip sync' : 'No lip sync',
    status.rig.blink ? 'Blink' : 'No blink',
    emotions.filter((s) => s === 'Mapped' || s === 'Custom').length + ' mapped',
    emotions.filter((s) => s === 'Approximate').length + ' approximate',
  ].join(' · ') : 'Choose an expression to try it on this model.';
  const nav = element('cues');
  nav.replaceChildren();
  function group(title: string, labels: [string, string][]) {
    if (!labels.length) return;
    const heading = document.createElement('h3');
    heading.textContent = title;
    nav.append(heading);
    for (const [id, label] of labels) {
      const row = document.createElement('button');
      row.textContent = label;
      row.dataset.cue = id;
      row.onclick = () => { cue = id; edit(); test(false, id); };
      if (mapping) {
        const hint = document.createElement('small');
        hint.textContent = outcome(id);
        row.append(hint);
      }
      nav.append(row);
    }
  }
  group('Emotions', EMOTIONS.map((id) => [id, id[0]!.toUpperCase() + id.slice(1)]));
  group('Extras', mapping ? Object.entries(APPROVED_EXTRAS) : status.expressions.map(({ id, label }) => [id, label]));
  if (mapping) group('Movement', PROCEDURAL_CONTROLS.map((id) =>
    [id, id === 'mouth' ? 'Lip sync' : id === 'blinkLeft' ? 'Left blink' : 'Right blink']));
  target.replaceChildren(new Option('Automatic', ''), ...(status.rig?.controls ?? []).map((c) => new Option(c.id, c.id)));
  edit();
}

function edit() {
  for (const row of document.querySelectorAll<HTMLButtonElement>('[data-cue]')) {
    row.setAttribute('aria-pressed', String(row.dataset.cue === cue));
    if (row.dataset.cue === cue) element('cue').textContent = row.firstChild!.textContent;
  }
  const choice = mapping?.overrides[cue];
  target.value = choice?.id ?? '';
  const names = mapping?.rows[cue]?.targets.map(({ id }) => id);
  element('matched').textContent = names?.length ? 'Using ' + names.join(', ') : 'No matching control. Choose one below.';
  button('reset').disabled = !choice;
  input('strength').disabled = !choice;
  input('strength').value = String(Math.round((choice?.weight ?? 1) * 100));
  element('percent').textContent = input('strength').value + '%';
  element('toggle').hidden = !mapping || !view?.preview?.model.actions.includes('map') ||
    !!view?.preview?.draft || !Object.hasOwn(APPROVED_EXTRAS, cue);
  element('allow').textContent = 'Allow for ' + view?.character + ' · Saves immediately';
  input('enabled').checked = !view?.disabled.includes(cue);
}

function change() {
  if (!mapping || remapping) return;
  const overrides = { ...mapping.overrides };
  if (target.value) overrides[cue] = { id: target.value, weight: Number(input('strength').value) / 100 };
  else delete overrides[cue];
  mapping = { ...mapping, overrides };
  modified = true;
  remapping = true;
  stage.remap(mapping);
  controls();
}

for (const zoomButton of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
  zoomButton.onclick = () => {
    zoom = zoomButton.dataset.zoom!;
    send({ type: 'zoom', level: zoom });
    for (const other of document.querySelectorAll('[data-zoom]')) other.setAttribute('aria-pressed', String(other === zoomButton));
  };
}
button('refresh').onclick = refresh;
button('pick').onclick = () => switchTo({ type: 'pick' });
input('search').oninput = source.onchange = gallery;
button('clear').onclick = () => { clearFilters(); gallery(); input('search').focus(); };
button('wearing').onclick = () => {
  if (!view) return;
  clearFilters();
  gallery();
  preview(view.wearing);
  element('library').querySelector('button')?.focus();
};
button('upload').onclick = () => void act({ type: 'upload', permitted: true });
input('permission').onchange = controls;
button('cancel').onclick = () => switchTo({ type: 'cancel' });
for (const type of ['use', 'save'] as const) {
  button(type).onclick = () => void act({ type, ...((view?.preview?.draft || modified) && mapping ? { mapping } : {}) });
}
function closeActions() {
  manage.open = false;
  manage.querySelector('summary')?.focus();
}
manage.addEventListener('focusout', (event) => {
  if (event.relatedTarget instanceof Node && !manage.contains(event.relatedTarget)) manage.open = false;
});
document.addEventListener('click', (event) => {
  if (event.target instanceof Node && !manage.contains(event.target)) manage.open = false;
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && manage.open) closeActions();
});
button('rename').onclick = () => {
  closeActions();
  input('name').value = view?.preview?.model.name ?? '';
  button('apply-name').disabled = false;
  rename.showModal();
  input('name').select();
};
input('name').oninput = () => { button('apply-name').disabled = !input('name').value.trim(); };
input('name').onkeydown = (event) => { if (event.key === 'Enter') button('apply-name').click(); };
button('keep-name').onclick = () => rename.close();
button('apply-name').onclick = () => { rename.close(); void act({ type: 'rename', name: input('name').value }); };
button('delete').onclick = () => { closeActions(); void act({ type: 'delete' }); };
button('leave').onclick = () => discard.close('discard');
button('stay').onclick = () => discard.close();
button('retry').onclick = () => stage.retry();
button('idle').onclick = idle;
button('blink').onclick = () => send({ type: 'blink' });
button('talk').onclick = () => test(true, 'neutral');
button('emotions').onclick = () => { editing(true); button('back').focus(); test(false, cue); };
button('back').onclick = () => { editing(false); idle(); button('emotions').focus(); };
button('test').onclick = () => test(true, cue);
target.onchange = change;
input('strength').oninput = () => { element('percent').textContent = input('strength').value + '%'; };
input('strength').onchange = change;
input('enabled').onchange = () => {
  if (!view) return;
  const off = view.disabled.filter((id) => id !== cue);
  if (!input('enabled').checked) off.push(cue);
  void act({ type: 'extras', off });
};
button('reset').onclick = () => { target.value = ''; change(); };

const unsubscribe = stage.subscribe(showStage);
const stopProgress = models.progress((phase) => note(phase === 'uploading' ? 'Uploading model…'
  : phase === 'validating' ? 'Validating package…' : 'Reserving space…'));
window.addEventListener('message', (event) => {
  if (event.source === frame.contentWindow && event.origin === origin) link.heard(event.data);
});
document.addEventListener('visibilitychange', () => send({ type: 'active', active: !!view?.preview && !document.hidden }));
window.addEventListener('pagehide', () => {
  idle();
  unsubscribe();
  stopProgress();
  stage.page(null);
  portraits.clear();
  thumbnails.clear();
});
link.start();
