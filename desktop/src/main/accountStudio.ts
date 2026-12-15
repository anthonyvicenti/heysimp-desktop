import { isDeepStrictEqual } from 'node:util';
import type { Character, Core } from '../../shared/index.ts';
import { sheetTold } from '../../../engine/core/characters/persona.ts';
import { CharacterProblem, createCharacter, updateCharacter } from '../../../engine/core/characters/service.ts';
import {
  MAX_BACKSTORY_CHARS, MAX_CHARACTER_NAME_CHARS, MAX_PERSONALITY_CHARS, MAX_SHEET_CHARS, MAX_SPEAKING_STYLE_CHARS,
} from '../../../engine/core/limits.ts';
import { StoreError } from '../../../engine/core/store/store.ts';
import type { CharacterDraft } from '../../../engine/core/types.ts';
import { blankDraft, readDraft, renderPersona, type StudioDraft } from '../lib/studio';

interface DraftCache {
  read(row: Character): StudioDraft | undefined;
  write(row: Character, draft: StudioDraft): void;
}

class StudioProblem extends Error {}

function draftFor(row: Character, cache?: DraftCache): StudioDraft {
  try {
    const cached = cache?.read(row);
    if (cached) return readDraft({ ...cached, name: row.name });
  } catch { /* The account character still works without the local editor data. */ }
  // A handwritten sheet replaces every part. Showing those parts alongside
  // the sheet would add their words a second time on the next save.
  if (row.sheet) return blankDraft(row.name, row.sheet);
  // Core traits include bonds and speech rhythms, with richer instructions
  // than the studio buttons. A preset's picks are descriptive only.
  const personality = sheetTold({ ...row, backstory: '', speakingStyle: '' });
  return { ...blankDraft(row.name, personality), description: row.backstory, style: row.speakingStyle };
}

function accountDraft(row: Character, initial: StudioDraft, draft: StudioDraft, createNew: boolean): CharacterDraft {
  if (!draft.name || draft.name.length > MAX_CHARACTER_NAME_CHARS) {
    throw new StudioProblem(`Use a name of 1–${MAX_CHARACTER_NAME_CHARS} characters.`);
  }
  const sheet = renderPersona(draft);
  if (!sheet) throw new StudioProblem('Describe your character or choose a trait.');
  if (sheet.length > MAX_SHEET_CHARS) {
    throw new StudioProblem(`Shorten the character preview to ${MAX_SHEET_CHARS} characters for your account.`);
  }
  const unchanged = renderPersona(initial) === sheet;
  const keep = !createNew || unchanged;
  // The editor may hold a whole handwritten sheet in its personality box.
  // Preserve the original mobile fields behind it, including on a rename.
  const editingSheet = !!row.sheet && row.sheet === initial.personality;
  function field(value: string, previous: string, stored: string, max: number): string {
    if (keep && (previous === value || value.length > max)) return stored;
    return value.length <= max ? value : '';
  }
  return {
    name: draft.name,
    voice: row.voice,
    // Omitting avatar on update is significant. Only a new copy needs one.
    ...(createNew ? { avatar: row.avatar } : {}),
    tagline: keep ? row.tagline : '',
    traits: keep ? row.traits : [],
    personality: keep && editingSheet ? row.personality
      : field(draft.personality, initial.personality, row.personality, MAX_PERSONALITY_CHARS),
    backstory: field(draft.description, initial.description, row.backstory, MAX_BACKSTORY_CHARS),
    speakingStyle: field(draft.style, initial.style, row.speakingStyle, MAX_SPEAKING_STYLE_CHARS),
    // Keep a simple rename following the original fields. The core also
    // removes a sheet that says exactly what the new fields already say.
    sheet: unchanged && !row.preset ? row.sheet : sheet,
  };
}

/** Bound to one editor and one account character. Selection belongs to the desktop. */
export class AccountStudio {
  private loaded?: { row: Character; draft: StudioDraft };
  private saving = false;

  constructor(
    private readonly core: Core,
    private readonly characterId: string,
    private readonly active: () => boolean,
    private readonly cache?: DraftCache,
  ) {}

  private checkActive(): void {
    if (!this.active()) throw new StudioProblem('Reopen the character from your current account.');
  }

  private async current(): Promise<Character> {
    this.checkActive();
    const { store } = this.core;
    let row: Character | null;
    try {
      row = await store.getCharacter(this.characterId);
    } catch {
      throw new StudioProblem('Could not load your character. Check your connection and try again.');
    }
    this.checkActive();
    if (!row || row.id !== this.characterId || row.archivedAt || row.userId !== store.userId) {
      throw new StudioProblem('This character is no longer available. Open another character.');
    }
    return row;
  }

  async load(): Promise<{ draft: StudioDraft; sourceName: string; canUpdate: boolean }> {
    this.checkActive();
    if (!this.loaded) {
      const row = await this.current();
      this.checkActive();
      this.loaded ??= { row: structuredClone(row), draft: draftFor(row, this.cache) };
    }
    const { row, draft } = this.loaded;
    return { draft: structuredClone(draft), sourceName: row.name, canUpdate: row.preset === null };
  }

  async save(input: StudioDraft, createNew: boolean): Promise<Character> {
    this.checkActive();
    if (!this.loaded || typeof createNew !== 'boolean') throw new StudioProblem('Reopen the character before saving.');
    if (this.saving) throw new StudioProblem('A save is already in progress.');
    const { row, draft: initial } = this.loaded;
    if (row.preset !== null && !createNew) throw new StudioProblem('Save a new copy to keep the original preset.');
    let draft: StudioDraft;
    try { draft = readDraft(input); } catch { throw new StudioProblem('Check the character fields before saving.'); }
    const changes = accountDraft(row, initial, draft, createNew);
    this.saving = true;
    try {
      // The store has no conditional character update. Compare the full
      // snapshot (including the exact database timestamp) just before writing.
      const current = await this.current();
      this.checkActive();
      if (!isDeepStrictEqual(current, row)) {
        throw new StudioProblem('This character changed elsewhere. Reopen it before saving.');
      }
      const saved = createNew ? await createCharacter(this.core.store, changes)
        : await updateCharacter(this.core.store, this.characterId, changes);
      this.checkActive();
      if (!saved || saved.userId !== this.core.store.userId || saved.archivedAt ||
        (!createNew && saved.id !== this.characterId)) {
        throw new StudioProblem('Could not confirm the save. Reopen your characters to check.');
      }
      this.loaded = createNew ? undefined : { row: structuredClone(saved), draft };
      try { this.cache?.write(saved, structuredClone(draft)); } catch {
        // The account save succeeded. Retrying could create a second copy.
      }
      return saved;
    } catch (error) {
      if (error instanceof StudioProblem) throw error;
      if (error instanceof CharacterProblem) throw new StudioProblem('Check the character fields before saving.');
      if (error instanceof StoreError && error.kind === 'too_many_characters') {
        throw new StudioProblem('Archive a character to make room for a new one.');
      }
      throw new StudioProblem('Could not confirm the save. Check your connection and reopen your characters.');
    } finally {
      this.saving = false;
    }
  }
}
