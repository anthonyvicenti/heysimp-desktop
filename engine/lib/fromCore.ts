/**
 * The core's records as the screens know them.
 *
 * The screens work with their own shapes (lib/companion.ts and
 * lib/conversation.ts). The core keeps the same things in its shapes
 * (core/types.ts); this is the one place that turns one into the other.
 *
 * Pure, so it is tested without a phone.
 */
import { CHAT_MODELS, DEFAULT_CHAT_MODEL } from '../core/chatModels.ts';
import type { Drafted } from '../core/characters/draft.ts';
import { PRESETS, type Preset } from '../core/characters/presets.ts';
import { GROUPS } from '../core/characters/traits.ts';
import { DEFAULT_VOICE, describeVoice, ownVoice, STOCK_VOICES } from '../core/characters/voices.ts';
import { MAX_CHARACTERS_PER_USER, MAX_OWN_VOICES } from '../core/limits.ts';
import { emotionOf } from '../core/voice/emotion.ts';
import type {
  Character as CoreCharacter,
  CharacterDraft as CoreDraft,
  Memory as CoreMemory,
  Message,
  Profile,
} from '../core/types.ts';
import type { ClonedVoice } from '../core/worker/client.ts';
import {
  type ArchivedCharacter,
  type Character,
  type CharacterDraft,
  type CharacterList,
  type ChatModelList,
  type Me,
  type Memory,
  MEMORY_CATEGORIES,
  type MemoryCategory,
  type TraitGroup,
  type VoiceList,
} from './companion.ts';
import type { ConversationLine } from './conversation.ts';
import { DEFAULT_EMOTION } from './voiceProtocol.ts';

/** A preset not yet on their list is shown under this id until it is picked. */
export const PRESET_PREFIX = 'preset:';
/** How many voices of their own one person can keep (the Worker's limit). */
export { MAX_OWN_VOICES };
/** How long a recording to make a voice from has to be, and how much of it is used. */
export const MIN_SAMPLE_SECONDS = 20;
export const MAX_SAMPLE_SECONDS = 180;
/** How much of what a memory replaced is shown with it. */
const MAX_BEFORE_SHOWN = 3;

export function isPresetEntry(id: string): boolean {
  return id.startsWith(PRESET_PREFIX);
}

export function presetIdOf(id: string): string | null {
  return isPresetEntry(id) ? id.slice(PRESET_PREFIX.length) : null;
}

/** The profile as the screens know it. */
export function meFrom(profile: Profile): Me {
  return {
    userId: profile.userId,
    displayName: profile.displayName,
    about: profile.about,
    timezone: profile.timezone,
    activeCharacterId: profile.activeCharacterId ?? '',
    onboarded: profile.onboardedAt !== null,
    chatModel: profile.chatModel,
  };
}

/** One of theirs. One added from a preset is shown as the app's own, as the presets always were. */
export function characterFrom(character: CoreCharacter): Character {
  return {
    id: character.id,
    name: character.name,
    tagline: character.tagline,
    traits: [...character.traits],
    personality: character.personality,
    backstory: character.backstory,
    speakingStyle: character.speakingStyle,
    voice: character.voice,
    avatar: character.avatar || 'ayaka',
    updatedAtRaw: character.updatedAtRaw ?? character.updatedAt.toISOString(),
    sheet: character.sheet,
    builtIn: character.preset !== null,
  };
}

/** A preset they have not added yet, to pick. Picking it makes it theirs (`characters.addPreset`). */
export function presetEntry(preset: Preset): Character {
  return {
    id: `${PRESET_PREFIX}${preset.id}`,
    name: preset.name,
    tagline: preset.tagline,
    traits: [...preset.traits],
    personality: preset.personality,
    backstory: preset.backstory,
    speakingStyle: preset.speakingStyle,
    voice: preset.voice,
    avatar: preset.avatar,
    sheet: '',
    builtIn: true,
  };
}

/** The trait groups to pick from, as the screens show them. */
export function traitGroups(): TraitGroup[] {
  return GROUPS.map((group) => ({
    id: group.id,
    max: group.max,
    traits: group.traits.map((trait) => ({ id: trait.id, label: trait.label, about: trait.about })),
  }));
}

/**
 * Their list: the characters they have, then the presets they have neither
 * added nor archived. `maxOwn` leaves room for the presets already added, so
 * the screens' "how many more" is what the store allows.
 */
export function characterListFrom(
  listed: readonly CoreCharacter[],
  archived: readonly CoreCharacter[],
): CharacterList {
  const had = new Set([...listed, ...archived].map((c) => c.preset).filter((p): p is string => p !== null));
  const presetsOnList = listed.filter((c) => c.preset !== null).length;
  return {
    characters: [
      ...listed.map(characterFrom),
      ...PRESETS.filter((preset) => !had.has(preset.id)).map(presetEntry),
    ],
    maxOwn: Math.max(0, MAX_CHARACTERS_PER_USER - presetsOnList),
    traitGroups: traitGroups(),
    archived: archived.length,
  };
}

export function archivedFrom(archived: readonly CoreCharacter[]): ArchivedCharacter[] {
  return archived.map((c) => ({ id: c.id, name: c.name, tagline: c.tagline }));
}

/** A draft from the screens, as the core takes it. */
export function draftToCore(draft: CharacterDraft): CoreDraft {
  return {
    name: draft.name,
    tagline: draft.tagline,
    traits: [...draft.traits],
    personality: draft.personality,
    backstory: draft.backstory,
    speakingStyle: draft.speakingStyle,
    voice: draft.voice,
    sheet: draft.sheet,
    // The screens that write a character leave their face alone: none named
    // keeps the one they wear (a new one starts as Ayaka).
    ...(draft.avatar ? { avatar: draft.avatar } : {}),
  };
}

/** A character the core wrote, as a draft for the screens. Their sheet starts afresh. */
export function draftFromWritten(written: Drafted): CharacterDraft {
  return {
    name: written.name,
    tagline: written.tagline,
    traits: [...written.traits],
    personality: written.personality,
    backstory: written.backstory,
    speakingStyle: written.speakingStyle,
    voice: written.voice,
    sheet: '',
  };
}

/** The voices on offer: the stock ones, Americans first, and the ones they made. */
export function voiceListFrom(cloned: readonly ClonedVoice[]): VoiceList {
  return {
    voices: STOCK_VOICES.map((voice) => ({
      id: voice.id,
      name: voice.name,
      description: describeVoice(voice),
      group: `${voice.accent} ${voice.gender === 'female' ? 'women' : 'men'}`,
      sound: voice.sound,
    })),
    defaultVoice: DEFAULT_VOICE,
    yours: cloned.map((voice) => ({
      id: ownVoice(voice.id),
      name: voice.name,
      status: voice.status,
      problem: voice.problem,
    })),
    canMake: true,
    maxYours: MAX_OWN_VOICES,
    minSeconds: MIN_SAMPLE_SECONDS,
    maxSeconds: MAX_SAMPLE_SECONDS,
  };
}

function categoryOf(value: string): MemoryCategory {
  return (MEMORY_CATEGORIES as readonly string[]).includes(value) ? (value as MemoryCategory) : 'fact';
}

/**
 * What a character remembers, each with what it took the place of (most
 * recent first, a few at most).
 */
export function memoriesFrom(current: readonly CoreMemory[], past: readonly CoreMemory[]): Memory[] {
  const replaced = new Map<string, CoreMemory[]>();
  for (const was of past) {
    if (!was.supersededBy) continue;
    const list = replaced.get(was.supersededBy) ?? [];
    list.push(was);
    replaced.set(was.supersededBy, list);
  }
  const before = (id: string): string[] => {
    const out: string[] = [];
    const seen = new Set<string>([id]);
    let frontier = [id];
    while (frontier.length && out.length < MAX_BEFORE_SHOWN) {
      const next: CoreMemory[] = frontier.flatMap((at) => replaced.get(at) ?? []);
      next.sort((a, b) => (b.supersededAt?.getTime() ?? 0) - (a.supersededAt?.getTime() ?? 0));
      frontier = [];
      for (const was of next) {
        if (seen.has(was.id) || out.length >= MAX_BEFORE_SHOWN) continue;
        seen.add(was.id);
        out.push(was.content);
        frontier.push(was.id);
      }
    }
    return out;
  };
  return current.map((memory) => ({
    id: memory.id,
    content: memory.content,
    category: categoryOf(memory.category),
    importance: Math.min(5, Math.max(1, Math.round(memory.importance))),
    writtenByYou: memory.source === 'user',
    before: before(memory.id),
  }));
}

/** A stored feeling as one of hers, or undefined when it is not one (the core's check). */
export { emotionOf };

/** A stored line of the conversation as a line on screen. */
export function lineFrom(message: Message): ConversationLine {
  const line: ConversationLine = {
    id: message.id,
    speaker: message.role === 'user' ? 'user' : 'agent',
    text: message.content,
  };
  const emotion = emotionOf(message.emotion);
  if (message.role === 'assistant') line.emotion = emotion ?? DEFAULT_EMOTION;
  return line;
}

/** The chat models to choose from, the ones most used for role-play first. */
export function chatModelList(): ChatModelList {
  return {
    canChoose: CHAT_MODELS.length > 1,
    usual: DEFAULT_CHAT_MODEL,
    models: CHAT_MODELS.map((model) => ({
      id: model.id,
      name: model.name,
      about: model.about,
      inputCents: model.inputCents,
      outputCents: model.outputCents,
    })),
  };
}
