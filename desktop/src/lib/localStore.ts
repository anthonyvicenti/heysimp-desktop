/**
 * Platform-free Local Mode data contracts, starter body definitions, and
 * preset character seeding. Safe to import from main, preload, and renderer
 * bundles (zero Node or Electron imports).
 */
import { PRESETS, type Preset } from '../../../engine/core/characters/presets.ts';
import { AVATAR_LIMITS } from '../../../engine/core/contract/avatars.ts';
import type { Look, StudioDraft } from './studio';

export interface StarterBody {
  readonly slug: 'ayaka' | 'hina' | 'rin' | 'yui' | 'rei';
  readonly name: string;
  readonly look: Look;
  readonly tagline: string;
  readonly builtin: boolean;
  readonly pocketVoice: string;
}

export const STARTER_BODIES: readonly StarterBody[] = [
  { slug: 'ayaka', name: 'Ayaka', look: 'Nova', tagline: 'Warm, unhurried, and quietly looks out for you', builtin: true, pocketVoice: 'pocket18m-fantine' },
  { slug: 'hina', name: 'Hina', look: 'Riley', tagline: 'Full of spark, loud about what she loves', builtin: false, pocketVoice: 'pocket18m-eve' },
  { slug: 'rin', name: 'Rin', look: 'Sage', tagline: 'Talks tough, acts unfazed, cares more than she admits', builtin: false, pocketVoice: 'pocket18m-jane' },
  { slug: 'yui', name: 'Yui', look: 'Luna', tagline: 'Sweet, devoted, and watches you a little too closely', builtin: false, pocketVoice: 'pocket18m-alba' },
  { slug: 'rei', name: 'Rei', look: 'Sage', tagline: 'Cool, concise, and quietly on your side', builtin: false, pocketVoice: 'pocket18m-anna' },
] as const;

/** Pocket 18M. A character made before this became the default keeps the voice it has. */
export const NEW_CHARACTER_VOICE_ID = 'pocket18m-fantine';
export const DEFAULT_LOCAL_CHARACTER_ID = 'ayaka';
export const MAX_LOCAL_HISTORY = 200;

const STARTER_SLUGS: ReadonlySet<string> = new Set(STARTER_BODIES.map((body) => body.slug));
const STARTER_ORDER: readonly string[] = STARTER_BODIES.map((body) => body.slug);

export function isStarterBody(slug: string): boolean {
  return STARTER_SLUGS.has(slug);
}

export function starterBodyBySlug(slug: string): StarterBody | undefined {
  return STARTER_BODIES.find((body) => body.slug === slug);
}

export interface LocalCharacterRecord {
  id: string;
  preset: string | null;
  name: string;
  tagline: string;
  personality: string;
  backstory: string;
  speakingStyle: string;
  avatar: string;
  voice: string;
  traits: string[];
  studio?: StudioDraft;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LocalModelRecord {
  slug: string;
  name: string;
  format: 'vrm' | 'pro2d';
  storage?: 'package' | 'folder';
  filename: string;
  size: number;
  revision: string;
  createdAt: string;
}

export interface LocalChatRecord {
  id: string;
  characterId: string;
  who: 'you' | 'her';
  text: string;
  at: string;
  call: boolean;
}

export class LocalModelProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalModelProblem';
  }
}

/** Validate a local avatar file against the shared size and format contract. */
export function checkLocalModelFile(file: { name: string; size: number }): 'vrm' | 'zip' | 'folder' {
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > AVATAR_LIMITS.bytes) {
    throw new LocalModelProblem('Choose a nonempty file up to 32 MiB.');
  }
  if (/\.vrm$/i.test(file.name)) return 'vrm';
  if (/\.(zip|pro2d)$/i.test(file.name)) return 'zip';
  if (/^model\.json$/i.test(file.name)) return 'folder';
  if (/\.(png|webp|jpe?g)$/i.test(file.name)) {
    throw new LocalModelProblem('Choose From photo to make an avatar from a picture.');
  }
  if (/\.(gltf|glb)$/i.test(file.name)) {
    throw new LocalModelProblem('Export a self-contained VRM with a humanoid rig and embedded textures.');
  }
  throw new LocalModelProblem('Choose a .vrm, .pro2d / .zip Pro2D bundle, or an unpacked Pro2D model.json.');
}

function recordFromPreset(preset: Preset, stamp: string): LocalCharacterRecord {
  const starterVoice = starterBodyBySlug(preset.id)?.pocketVoice;
  return {
    id: preset.id,
    preset: preset.id,
    name: preset.name,
    tagline: preset.tagline,
    personality: preset.personality,
    backstory: preset.backstory,
    speakingStyle: preset.speakingStyle,
    avatar: preset.avatar,
    voice: starterVoice ?? preset.voice,
    traits: [...preset.traits],
    archived: false,
    createdAt: stamp,
    updatedAt: stamp,
  };
}

/**
 * Seed the default Local Mode character roster from the shared presets
 * (`Ayaka`, `Hina`, `Rin`, `Yui`, `Rei`), placing Ayaka first.
 */
export function defaultLocalCharacters(now: string = new Date().toISOString()): LocalCharacterRecord[] {
  const byId = new Map<string, Preset>(PRESETS.map((preset) => [preset.id, preset]));
  const ordered: Preset[] = [];
  for (const slug of STARTER_ORDER) {
    const found = byId.get(slug);
    if (found) ordered.push(found);
  }
  for (const preset of PRESETS) {
    if (!STARTER_SLUGS.has(preset.id)) ordered.push(preset);
  }
  return ordered.map((preset) => recordFromPreset(preset, now));
}
