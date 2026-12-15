/**
 * Speaker-naming panel for listen-in calls in the desktop overlay renderer.
 */
import type { VoiceRow } from '../lib/ipc';

export interface VoicesPanelElements {
  root: HTMLDivElement;
  list: HTMLOListElement;
  empty: HTMLParagraphElement;
  privacy: HTMLParagraphElement;
}

export class VoicesPanel {
  private voices: VoiceRow[] = [];
  private canSave = true;
  private ready = false;
  /** The voice being named while its input is open (keeps the list from redrawing under typing). */
  private naming: number | null = null;

  constructor(
    private readonly el: VoicesPanelElements,
    private readonly onName: (id: number, name: string) => void,
  ) {}

  update(voices: VoiceRow[], canSave: boolean, ready: boolean): void {
    this.voices = voices;
    this.canSave = canSave;
    this.ready = ready;
    this.draw();
  }

  toggle(): void {
    this.el.root.hidden = !this.el.root.hidden;
    if (!this.el.root.hidden) this.draw();
    else this.naming = null;
  }

  close(): void {
    this.el.root.hidden = true;
    this.naming = null;
  }

  draw(): void {
    if (this.el.root.hidden || this.naming !== null) return;
    const rows = this.voices.map((voice) => {
      const row = document.createElement('li');
      row.className = 'voice-row';
      const top = document.createElement('div');
      top.className = 'voice-top';
      const label = document.createElement('span');
      label.className = `voice-label${voice.named ? '' : ' unnamed'}`;
      label.textContent = `${voice.label} · ${voice.lines} line${voice.lines === 1 ? '' : 's'}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'voice-name-btn';
      button.textContent = voice.named ? 'Rename' : 'Name';
      button.addEventListener('click', () => this.openNaming(row, voice));
      top.append(label, button);
      row.append(top);
      if (voice.last) {
        const last = document.createElement('span');
        last.className = 'voice-last';
        last.textContent = `“${voice.last}”`;
        row.append(last);
      }
      return row;
    });
    this.el.list.replaceChildren(...rows);
    this.el.empty.textContent = !this.ready
      ? 'Getting ready to tell voices apart (a one-time 40 MB download)…'
      : this.voices.length
        ? ''
        : 'No one heard yet. Voices show up here as people talk.';
    this.el.privacy.textContent = this.canSave
      ? 'Names you give are kept as voice prints on this computer only, so she knows them next call. Voices can be mixed up.'
      : 'Names last for this call only: this computer has no keychain to keep voice prints safe.';
  }

  private openNaming(row: HTMLElement, voice: VoiceRow): void {
    this.naming = voice.id;
    const form = document.createElement('form');
    form.className = 'voice-form';
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = `Who is ${voice.label}?`;
    input.value = voice.named ? voice.label : '';
    input.setAttribute('aria-label', `Name for ${voice.label}`);
    const save = document.createElement('button');
    save.type = 'submit';
    save.className = 'voice-save';
    save.textContent = 'Save';
    form.append(input, save);
    const done = () => {
      this.naming = null;
      this.draw();
    };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (name) {
        this.onName(voice.id, name);
        this.voices = this.voices.map((v) => (v.id === voice.id ? { ...v, label: name, named: true } : v));
      }
      done();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') done();
    });
    row.replaceChildren(form);
    input.focus();
  }
}
