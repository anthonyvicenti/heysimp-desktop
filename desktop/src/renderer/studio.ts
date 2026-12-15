import { blankDraft, LIMITS, renderPersona, SWITCHES, TRAITS, type Look, type StudioDraft, type StudioView } from '../lib/studio';

const api = window.studio;
const get = (id: string) => document.getElementById(id)!;
const button = (id: string) => get(id) as HTMLButtonElement;
const input = (id: string) => get(id) as HTMLInputElement;
const text = (id: string) => get(id) as HTMLTextAreaElement;
const select = (id: string) => get(id) as HTMLSelectElement;
const editor = get('editor') as HTMLFieldSetElement;
const name = input('name');
const destination = select('destination');
const greeting = text('greeting');
const picker = select('greetings');
const advanced = get('advanced') as HTMLDetailsElement;
const fields = ['description', 'personality', 'style', 'scenario', 'examples'] as const;
const flags = Object.keys(SWITCHES) as (keyof typeof SWITCHES)[];

let view: StudioView;
let greetings: string[] = [];
let selected = 0;
type Snapshot = { draft: StudioDraft; destination: string };
let previous: Snapshot | undefined;
let beforeNew: Snapshot | undefined;
let suggestion = '';
let busy = false;
let closed = false;

function status(message: string, error = false) {
  get('notice').textContent = message;
  get('notice').toggleAttribute('data-error', error);
}

function failure(error: unknown): string {
  const detail = error && typeof error === 'object' && 'message' in error ? error.message : undefined;
  const message = typeof detail === 'string' ? detail.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : '';
  return message || 'Couldn’t complete that request. Please try again.';
}

function close() {
  closed = true;
  api.close();
}
button('cancel').onclick = close;
window.addEventListener('pagehide', () => { closed = true; }, { once: true });
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || button('cancel').disabled) return;
  if (suggestion) dismiss();
  else close();
});

// Keep the list stable while editing. Promote the selected greeting when the
// draft crosses the bridge, leaving the old opener in its place.
function read(): StudioDraft {
  const draft = blankDraft(name.value.trim(), '');
  for (const field of fields) draft[field] = text(field).value;
  draft.look = select('look').value as Look;
  draft.traits = TRAITS.filter(trait => button('trait-' + trait).ariaPressed === 'true');
  for (const flag of flags) draft.switches[flag] = input(flag).checked;
  draft.firstMessage = greeting.value;
  const rest = greetings.slice();
  if (selected) rest[selected] = greetings[0]!;
  draft.alternateGreetings = rest.slice(1).filter(line => line.trim());
  return draft;
}

function greetingLabel(line: string, index: number) {
  const words = line.trim().replace(/\s+/g, ' ');
  return 'Greeting ' + (index + 1) + (words ? ' · ' + words.slice(0, 42) + (words.length > 42 ? '…' : '') : '');
}
function chooseGreeting(index: number) {
  selected = index;
  picker.replaceChildren(...greetings.map((line, i) => new Option(greetingLabel(line, i), String(i))));
  picker.selectedIndex = index;
  greeting.value = greetings[index]!;
  button('remove').disabled = greetings.length === 1;
  button('add').disabled = greetings.length > LIMITS.alternateGreetings;
}

function fill(draft: StudioDraft) {
  name.value = draft.name;
  select('look').value = draft.look;
  for (const field of fields) text(field).value = draft[field];
  for (const trait of TRAITS) button('trait-' + trait).ariaPressed = String(draft.traits.includes(trait));
  for (const flag of flags) input(flag).checked = draft.switches[flag];
  greetings = [draft.firstMessage, ...draft.alternateGreetings];
  chooseGreeting(0);
}

function count(length: number, max: number) {
  return length.toLocaleString() + ' / ' + max.toLocaleString();
}

function refresh() {
  const draft = read();
  const prompt = renderPersona(draft);
  const over = prompt.length > view.maxChars;
  const longName = draft.name.length > view.maxName;
  const create = view.connected && destination.value === 'new';
  name.setAttribute('aria-invalid', String(longName));
  get('initial').textContent = Array.from(draft.name)[0]?.toUpperCase() ?? '✦';
  get('trait-count').textContent = draft.traits.length ? draft.traits.length + ' selected' : 'Pick any';
  for (const field of fields) get(field + '-count').textContent = count(draft[field].length, LIMITS[field]);
  get('greeting-count').textContent = count(draft.firstMessage.length, LIMITS.firstMessage);
  get('prompt').textContent = prompt;
  for (const id of ['prompt-count', 'total']) {
    get(id).textContent = count(prompt.length, view.maxChars) + ' characters';
    get(id).toggleAttribute('data-error', over);
  }

  const deciding = Boolean(suggestion);
  editor.disabled = busy;
  text('personality').readOnly = deciding;
  button('undo').disabled = button('assist').disabled = deciding;
  button('fresh').disabled = busy || deciding || !!previous;
  button('fresh').title = beforeNew ? 'Return to your previous draft' : 'Start with an empty character';
  get('fresh-label').textContent = beforeNew ? 'Undo new' : 'New';
  button('fresh').querySelector('svg')!.toggleAttribute('hidden', !!beforeNew);
  button('import').disabled = button('export').disabled = destination.disabled = busy || deciding;
  button('save').disabled = busy || deciding || longName || over || !draft.name || !prompt;
  button('save').textContent = create ? 'Create character' : 'Save character';
  if (busy) return;
  if (longName) status('Shorten the name to ' + view.maxName + ' characters before saving.', true);
  else if (over) status('Shorten the prompt by ' + (prompt.length - view.maxChars).toLocaleString() +
    ' characters. Review the background, greetings and examples in Advanced.', true);
  else if (deciding) status('Review the suggestion before saving.');
  else if (!draft.name) status('Give your character a name and pick a trait or describe them.');
  else if (!prompt) status('Choose a trait or describe your character.');
  else if ((previous || beforeNew) && !create) status('Saving replaces the current character’s personality and settings.');
  else status('');
}

function dismiss() {
  suggestion = '';
  get('suggestion').hidden = true;
  get('proposed').textContent = '';
  refresh();
  button('assist').focus();
}

async function action(label: string, perform: () => Promise<void>) {
  if (busy || closed || suggestion) return;
  busy = true;
  refresh();
  status(label);
  let result = '';
  try {
    await perform();
  } catch (error) {
    result = failure(error);
  } finally {
    busy = false;
    if (!closed) {
      refresh();
      if (result) status(result, true);
    }
  }
}

for (const trait of TRAITS) {
  const pick = document.createElement('button');
  pick.id = 'trait-' + trait;
  pick.textContent = trait;
  pick.onclick = () => {
    pick.ariaPressed = String(pick.ariaPressed !== 'true');
    refresh();
  };
  get('traits').append(pick);
}
for (const flag of flags) {
  const label = document.createElement('label');
  label.textContent = SWITCHES[flag];
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.setAttribute('role', 'switch');
  toggle.id = flag;
  label.append(toggle);
  get('behavior').append(label);
}

editor.oninput = event => {
  if (event.target === greeting) {
    greetings[selected] = greeting.value;
    picker.options[selected]!.text = greetingLabel(greeting.value, selected);
  }
  refresh();
};
destination.onchange = refresh;
picker.onchange = () => {
  chooseGreeting(picker.selectedIndex);
  refresh();
};
button('add').onclick = () => {
  if (greetings.length > LIMITS.alternateGreetings) return;
  greetings.push('');
  chooseGreeting(greetings.length - 1);
  greeting.focus();
  refresh();
};
button('remove').onclick = () => {
  if (greetings.length < 2) return;
  greetings.splice(selected, 1);
  chooseGreeting(Math.min(selected, greetings.length - 1));
  picker.focus();
  refresh();
};

button('fresh').onclick = () => {
  if (beforeNew) {
    fill(beforeNew.draft);
    destination.value = beforeNew.destination;
    beforeNew = undefined;
  } else {
    beforeNew = { draft: read(), destination: destination.value };
    fill({ ...blankDraft('', ''), look: beforeNew.draft.look });
    destination.value = view.connected ? 'new' : 'current';
  }
  advanced.open = false;
  document.querySelector('main')!.scrollTop = 0;
  refresh();
  name.focus();
};

button('import').onclick = async () => {
  await action('Opening card…', async () => {
    const imported = await api.importCard();
    if (!imported || closed) return;
    previous ??= { draft: read(), destination: destination.value };
    fill(imported.draft);
    destination.value = view.connected ? 'new' : 'current';
    get('import-title').textContent = imported.format + ' draft';
    const warnings = [...imported.warnings];
    if (!view.connected) warnings.unshift('Saving replaces your current local character settings.');
    if (imported.draft.name.length > view.maxName) warnings.unshift('Edit the name to fit ' + view.maxName + ' characters.');
    get('warnings').replaceChildren(...warnings.map(warning => {
      const li = document.createElement('li');
      li.textContent = warning;
      return li;
    }));
    get('imported').hidden = false;
    advanced.open = false;
    document.querySelector('main')!.scrollTop = 0;
  });
};
button('undo').onclick = () => {
  if (!previous) return;
  fill(previous.draft);
  destination.value = previous.destination;
  previous = undefined;
  get('imported').hidden = true;
  refresh();
  name.focus();
};
button('export').onclick = async () => {
  let written = false;
  await action('Preparing V2 card…', async () => { written = await api.exportCard(read()); });
  if (written && !closed) status('Exported a V2 character card. Your draft is still open.');
};
button('assist').onclick = async () => {
  await action('Writing a personality suggestion…', async () => {
    const proposal = (await api.assist(read())).trim();
    if (closed) return;
    if (!proposal || proposal.length > LIMITS.personality) throw Error('Try a shorter personality or a different AI.');
    suggestion = proposal;
    get('proposed').textContent = proposal;
    get('suggestion').hidden = false;
  });
  if (suggestion) get('suggestion-title').focus();
};
button('dismiss').onclick = dismiss;
button('accept').onclick = () => {
  text('personality').value = suggestion;
  dismiss();
  text('personality').focus();
};
button('save').onclick = async () => {
  await action('Saving your character…', async () => {
    button('cancel').disabled = true;
    try {
      await api.save(read(), view.connected && destination.value === 'new');
      if (!closed) close();
    } finally {
      button('cancel').disabled = false;
    }
  });
};

async function load() {
  try {
    view = await api.view();
    if (closed) return;
    name.maxLength = view.maxName;
    for (const field of fields) text(field).maxLength = LIMITS[field];
    greeting.maxLength = LIMITS.firstMessage;
    get('looks').hidden = view.connected;
    get('mode').textContent = view.connected ? 'HeySimp' : 'Local Only';
    destination.hidden = !view.connected;
    if (view.connected && !view.canUpdate) destination.options[0]!.remove();
    else destination.options[0]!.textContent = 'Update ' + view.sourceName;
    get('assist-note').textContent = view.provider + ' will suggest a rewrite for you to review. Usage charges may apply.';
    get('greeting-note').textContent = view.connected
      ? 'The selected greeting guides the AI’s opening line.' : 'The selected greeting appears at the top of your chat.';
    fill(view.draft);
    editor.hidden = false;
    refresh();
  } catch (error) { if (!closed) status(failure(error), true); }
}
void load();
