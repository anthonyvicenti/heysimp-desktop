/**
 * SillyTavern-compatible character card reader and V2 JSON exporter, shared by
 * the website, phone app and desktop overlay.
 *
 * Supports PNG/APNG (`ccv3` and `chara` chunks: tEXt, zTXt, iTXt), JSON
 * (V1, V2, V3, Pygmalion), CHARX (ZIP root `card.json`) and plain text.
 * Strips HTML/scripts/unsupported macros while preserving `{{char}}`,
 * `{{user}}` and `<START>`. Platform-free: callers supply zlib/raw inflate.
 */
import {
  MAX_BACKSTORY_CHARS,
  MAX_CHARACTER_NAME_CHARS,
  MAX_PERSONALITY_CHARS,
  MAX_SHEET_CHARS,
} from '../limits.ts';
import type { CharacterDraft } from '../types.ts';
import { sheetFrom } from './persona.ts';

/** Inert character card fields. Scripts, macros and system prompt overrides have no fields here. */
export interface CardData {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  examples: string;
  alternateGreetings: string[];
}

export interface CardResult {
  data: CardData;
  warnings: string[];
  format: string;
}

export interface CardInflate {
  /** Decompress zlib-wrapped deflate bytes, throwing if output exceeds `maxOutputLength`. */
  zlib(data: Uint8Array, maxOutputLength: number): Uint8Array;
  /** Decompress raw deflate bytes, throwing if output exceeds `maxOutputLength`. */
  raw(data: Uint8Array, maxOutputLength: number): Uint8Array;
}

export const CARD_LIMITS = {
  name: 48,
  description: 12000,
  personality: 8000,
  scenario: 4000,
  firstMessage: 4000,
  examples: 10000,
  alternateGreetings: 16,
  style: 1200,
} as const;

export const MAX_CARD_BYTES = 32 * 1024 * 1024;
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_ENCODED = 3 * 1024 * 1024;
const ART_WARNING = 'Artwork and attached files were skipped.';
const SCRIPTS_WARNING = 'Scripts and extensions were excluded.';
const MARKUP_WARNING = 'Removed markup, scripts or unsupported macros. Review the remaining text before using it.';

type Row = Record<string, unknown>;

// --- pure binary helpers (no Node Buffer or DOM globals) ----------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>> 0
  );
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>> 0
  );
}

function u16le(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function latin1(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]!);
  return out;
}

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHA.length; i++) table[B64_ALPHA.charCodeAt(i)] = i;
  return table;
})();

function decodeBase64Strict(encoded: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw Error();
  const unpadded = encoded.replace(/=+$/, '');
  const rem = unpadded.length % 4;
  if (rem === 1) throw Error();
  const pad = encoded.length - unpadded.length;
  if (pad > 0 && encoded.length % 4 !== 0) throw Error();
  const outLen = Math.floor((unpadded.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let pos = 0;
  let i = 0;
  while (i + 4 <= unpadded.length) {
    const a = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    const b = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    const c = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    const d = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    out[pos++] = (v >>> 16) & 0xff;
    out[pos++] = (v >>> 8) & 0xff;
    out[pos++] = v & 0xff;
  }
  if (rem === 2) {
    const a = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    const b = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    if (b & 0x0f) throw Error();
    out[pos++] = (a << 2) | (b >>> 4);
  } else if (rem === 3) {
    const a = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    const b = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    const c = B64_LOOKUP[unpadded.charCodeAt(i++)]!;
    if (c & 0x03) throw Error();
    out[pos++] = (a << 2) | (b >>> 4);
    out[pos++] = ((b & 0x0f) << 4) | (c >>> 2);
  }
  return out;
}

// --- sanitization & normalization ---------------------------------------------------------------

function row(input: unknown): input is Row {
  return !!input && typeof input === 'object' && !Array.isArray(input);
}

function decodeText(bytes: Uint8Array, max = MAX_TEXT, encoding = 'utf-8'): string {
  if (!bytes.length || bytes.length > max) throw Error('Card text is missing or too large.');
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw Error('Could not read the character text. Try UTF-8.');
  }
}

// No HTML rendering, macro evaluation, URL resolution or supplied code. Keep
// the ordinary dialogue markers that other character editors understand.
function plain(raw: string, warnings: Set<string>): string {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/gu, '');
  let hidden = '';
  let start = 0;
  let output = '';
  for (const tag of text.matchAll(/<[a-z/!?][^<>]*>/gi)) {
    const token = tag[0];
    const index = tag.index ?? 0;
    if (!hidden) {
      output += text.slice(start, index);
      const block = /^<\s*(script|style|iframe|object)\b/i.exec(token)?.[1];
      if (block) hidden = block.toLowerCase();
      else if (/^<start>$/i.test(token)) output += '<START>';
      else if (/^<(char|bot|user)>$/i.test(token)) output += /^<user>$/i.test(token) ? '{{user}}' : '{{char}}';
      else if (/^<br\s*\/?>$|^<\/p>$/i.test(token)) output += '\n';
    } else if (/^<\s*\/\s*([a-z]+)\s*>$/i.exec(token)?.[1]?.toLowerCase() === hidden) {
      hidden = '';
    }
    start = index + token.length;
  }
  if (!hidden) output += text.slice(start);
  output = output.replace(/\{\{[^{}]*\}\}|\{\{|\}\}/g, (token) =>
    /^\{\{(char|user)\}\}$/i.test(token) ? token.toLowerCase() : '',
  );
  if (text !== output) warnings.add(MARKUP_WARNING);
  return output.trim();
}

function normalize(source: Row, warnings: Set<string>): CardData {
  function field(title: string, limit: number, ...values: unknown[]): string {
    for (const value of values) {
      if (value == null || value === '') continue;
      if (typeof value !== 'string') {
        warnings.add('Some fields were skipped because they were not plain text.');
        continue;
      }
      let text = plain(value, warnings);
      if (!text) continue;
      if (title === 'Name') text = text.replace(/\s+/g, ' ');
      if (text.length > limit) {
        warnings.add(title + ' was shortened to ' + limit + ' characters.');
        text = text.slice(0, limit).replace(/[\ud800-\udbff]$/, '').trimEnd();
      }
      return text;
    }
    return '';
  }

  const greetings = source.alternate_greetings ?? source.alternateGreetings;
  const alternateGreetings: string[] = [];
  if (Array.isArray(greetings)) {
    if (greetings.length > CARD_LIMITS.alternateGreetings) {
      warnings.add('Only the first ' + CARD_LIMITS.alternateGreetings + ' alternate greetings were imported.');
    }
    for (const item of greetings.slice(0, CARD_LIMITS.alternateGreetings)) {
      const greeting = field('An alternate greeting', CARD_LIMITS.firstMessage, item);
      if (greeting) alternateGreetings.push(greeting);
    }
  } else if (greetings != null) {
    warnings.add('Skipped an unsupported alternate greeting list.');
  }

  const data: CardData = {
    name: field('Name', CARD_LIMITS.name, source.name, source.char_name, source.character_name),
    description: field('Description', CARD_LIMITS.description, source.description, source.char_description),
    personality: field('Personality', CARD_LIMITS.personality, source.personality, source.char_persona, source.persona),
    scenario: field('Scenario', CARD_LIMITS.scenario, source.scenario, source.world_scenario),
    firstMessage: field(
      'First message',
      CARD_LIMITS.firstMessage,
      source.first_mes,
      source.firstMessage,
      source.first_message,
      source.char_greeting,
      source.greeting,
    ),
    examples: field(
      'Examples',
      CARD_LIMITS.examples,
      source.mes_example,
      source.examples,
      source.example_dialogue,
      source.example_dialog,
    ),
    alternateGreetings,
  };
  if (!data.name) throw Error('This character is missing a name.');
  if (!(data.personality || data.description || data.scenario || data.firstMessage || data.examples || alternateGreetings.length)) {
    throw Error('No usable character text was found.');
  }
  return data;
}

function exclusions(source: Row, warnings: Set<string>): void {
  const has = (...keys: string[]) =>
    keys.some((key) => {
      const value = source[key];
      return Array.isArray(value) ? value.length > 0 : row(value) ? Object.keys(value).length > 0 : !!value;
    });
  if (has('system_prompt', 'post_history_instructions', 'instructions', 'systemPrompt', 'jailbreak', 'prompt')) {
    warnings.add('System prompts and instruction fields were excluded.');
  }
  if (has('character_book', 'lorebook', 'lorebooks', 'world_info')) warnings.add('Lorebooks were excluded.');
  if (has('extensions', 'script', 'scripts', 'regex_scripts', 'tools', 'plugins')) warnings.add(SCRIPTS_WARNING);
  if (has('creator', 'creator_notes', 'creator_notes_multilingual', 'tags', 'source', 'character_version', 'group_only_greetings')) {
    warnings.add('Creator metadata, tags and group-only fields were skipped.');
  }
  if (has('assets', 'avatar', 'image')) warnings.add(ART_WARNING);
}

// --- format readers -----------------------------------------------------------------------------

function jsonCard(bytes: Uint8Array, container: string, skipped: string[] = []): CardResult {
  const text = decodeText(bytes);
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw Error('The character card contains invalid JSON.');
  }
  if (!row(root)) throw Error('Expected one character card.');
  if (
    root.spec !== undefined &&
    (typeof root.spec !== 'string' || !['chara_card_v1', 'chara_card_v2', 'chara_card_v3'].includes(root.spec))
  ) {
    throw Error('Unsupported character card format.');
  }
  const nested = row(root.data) ? root.data : undefined;
  if (!nested && (root.spec === 'chara_card_v2' || root.spec === 'chara_card_v3')) {
    throw Error('The character card is missing its data section.');
  }
  const source = nested ?? root;
  const warnings = new Set(skipped);
  exclusions(root, warnings);
  if (nested) exclusions(nested, warnings);
  const data = normalize(source, warnings);
  const version =
    root.spec === 'chara_card_v3'
      ? 'Character Card V3'
      : root.spec === 'chara_card_v2' || nested
        ? 'Character Card V2'
        : 'char_name' in source || 'char_persona' in source
          ? 'Pygmalion'
          : 'Character Card V1';
  return { data, warnings: [...warnings], format: container + ' · ' + version };
}

function textCard(bytes: Uint8Array): CardResult {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  const text = decodeText(bytes, MAX_TEXT, encoding).trim();
  if (text.includes('\0')) throw Error('Choose a plain text character file.');
  const heading = /^name:[ \t]*([^\r\n]+)(?:\r\n?|\n|$)/i.exec(text);
  const content = text.slice(heading?.[0].length ?? 0).trim();
  const source = {
    name: heading?.[1] ?? 'Imported character',
    [content.length > CARD_LIMITS.personality ? 'description' : 'personality']: content,
  };
  const warnings = new Set<string>();
  if (!heading) warnings.add('No name was supplied. Choose a character name before saving.');
  return { data: normalize(source, warnings), format: 'Plain text', warnings: [...warnings] };
}

interface Chunk {
  type: string;
  payload: Uint8Array;
  valid: boolean;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngText(chunk: Chunk, inflate?: CardInflate): Uint8Array {
  let bytes = chunk.payload;
  if (!chunk.valid || bytes.length > MAX_ENCODED) throw Error();
  if (chunk.type === 'zTXt') {
    if (bytes[0] !== 0 || !inflate) throw Error();
    bytes = inflate.zlib(bytes.subarray(1), MAX_ENCODED);
  } else if (chunk.type === 'iTXt') {
    if ((bytes[0] !== 0 && bytes[0] !== 1) || bytes[1] !== 0) throw Error();
    const language = bytes.indexOf(0, 2);
    const keyword = language >= 0 ? bytes.indexOf(0, language + 1) : -1;
    if (language < 0 || keyword < 0) throw Error();
    const text = bytes.subarray(keyword + 1);
    if (bytes[0] === 1) {
      if (!inflate) throw Error();
      bytes = inflate.zlib(text, MAX_ENCODED);
    } else {
      bytes = text;
    }
  }
  const value = decodeText(bytes, MAX_ENCODED).trim();
  if (value.startsWith('{')) return new TextEncoder().encode(value);
  return decodeBase64Strict(value.replace(/\s/g, ''));
}

function pngCard(file: Uint8Array, inflate?: CardInflate): CardResult {
  const invalid = () => Error('Invalid or incomplete PNG character card.');
  if (file.length < 8 || !PNG_MAGIC.every((b, i) => file[i] === b)) throw invalid();
  const found = new Map<string, Chunk>();
  let offset = 8;
  for (let count = 0; ; count++) {
    if (count >= 65_536 || offset + 12 > file.length) throw invalid();
    const length = u32be(file, offset);
    const type = latin1(file, offset + 4, offset + 8);
    const end = offset + 8 + length;
    if (end + 4 > file.length || (!count && (type !== 'IHDR' || length !== 13))) throw invalid();
    if (type === 'IEND') {
      if (length !== 0 || end + 4 !== file.length) throw invalid();
      break;
    }
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const bytes = file.subarray(offset + 8, end);
      const zero = bytes.subarray(0, 80).indexOf(0);
      const key = zero > 0 ? latin1(bytes, 0, zero).toLowerCase() : '';
      if (key === 'chara' || key === 'ccv3') {
        if (found.has(key)) throw Error('This PNG contains duplicate character cards.');
        found.set(key, {
          type,
          payload: bytes.subarray(zero + 1),
          valid: crc32(file.subarray(offset + 4, end)) === u32be(file, end),
        });
      }
    }
    offset = end + 4;
  }
  const skipped = [ART_WARNING];
  for (const key of ['ccv3', 'chara']) {
    const chunk = found.get(key);
    if (!chunk) continue;
    try {
      return jsonCard(pngText(chunk, inflate), 'PNG', skipped);
    } catch {
      skipped.push('The ccv3 card was unreadable. Used the older chara card instead.');
    }
  }
  throw Error('No readable character card was found in this PNG. Try exporting JSON.');
}

// CHARX is a ZIP. Read its central directory, then only the root card.json.
// No entry name becomes a filesystem path. ZIP64 and multi-volume files are unsupported.
function charxCard(file: Uint8Array, inflate?: CardInflate): CardResult {
  const invalid = () => Error('This CHARX archive is damaged or unsupported. Try a JSON export.');
  let end = file.length - 22;
  const floor = Math.max(0, end - 65_535);
  while (end >= floor && (u32le(file, end) !== 0x06054b50 || end + 22 + u16le(file, end + 20) !== file.length)) end--;
  if (end < floor) throw invalid();
  const count = u16le(file, end + 10);
  const directory = u32le(file, end + 16);
  if (
    count > 4096 ||
    u32le(file, end + 4) ||
    count !== u16le(file, end + 8) ||
    directory + u32le(file, end + 12) !== end
  ) {
    throw invalid();
  }
  let at = directory;
  let card: number | undefined;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32le(file, at) !== 0x02014b50) throw invalid();
    const nameEnd = at + 46 + u16le(file, at + 28);
    const next = nameEnd + u16le(file, at + 30) + u16le(file, at + 32);
    if (next > end) throw invalid();
    if (latin1(file, at + 46, nameEnd) === 'card.json') {
      if (card !== undefined) throw Error('This CHARX file contains duplicate character cards.');
      card = at;
    }
    at = next;
  }
  if (at !== end || card === undefined) throw Error('Expected card.json at the root of the CHARX archive.');
  const flags = u16le(file, card + 8);
  const method = u16le(file, card + 10);
  const checksum = u32le(file, card + 16);
  const packed = u32le(file, card + 20);
  const size = u32le(file, card + 24);
  const local = u32le(file, card + 42);
  if (
    !size ||
    size > MAX_TEXT ||
    (flags & ~0x080e) ||
    (method !== 0 && method !== 8) ||
    u16le(file, card + 34) ||
    local + 30 > directory ||
    u32le(file, local) !== 0x04034b50 ||
    u16le(file, local + 6) !== flags ||
    u16le(file, local + 8) !== method ||
    u16le(file, local + 26) !== 9 ||
    latin1(file, local + 30, local + 39) !== 'card.json'
  ) {
    throw invalid();
  }
  if (
    !(flags & 8) &&
    (u32le(file, local + 14) !== checksum || u32le(file, local + 18) !== packed || u32le(file, local + 22) !== size)
  ) {
    throw invalid();
  }
  const start = local + 39 + u16le(file, local + 28);
  if (start + packed > directory) throw invalid();
  const body = file.subarray(start, start + packed);
  let bytes: Uint8Array;
  try {
    if (method === 8) {
      if (!inflate) throw Error();
      bytes = inflate.raw(body, size);
    } else {
      bytes = body;
    }
  } catch {
    throw invalid();
  }
  if (bytes.length !== size || crc32(bytes) !== checksum) throw invalid();
  return jsonCard(bytes, 'CHARX', count > 1 ? [ART_WARNING, SCRIPTS_WARNING] : []);
}

export function readCard(file: Uint8Array, extension: string, inflate?: CardInflate): CardResult {
  if (!(file instanceof Uint8Array) || !file.byteLength || file.byteLength > MAX_CARD_BYTES) {
    throw Error('Choose a nonempty character card up to 32 MiB.');
  }
  switch (extension.toLowerCase().replace(/^\./, '')) {
    case 'txt':
      return textCard(file);
    case 'json':
      return jsonCard(file, 'JSON');
    case 'apng':
    case 'png':
      return pngCard(file, inflate);
    case 'charx':
      return charxCard(file, inflate);
    default:
      throw Error('Choose a PNG, JSON, CHARX or TXT character card.');
  }
}

/** Construct a fresh V2 card JSON. Never serialize the original document or private history. */
export function exportCard(data: CardData): string {
  const warnings = new Set<string>();
  const card = normalize(
    {
      name: data.name,
      description: data.description,
      personality: data.personality,
      scenario: data.scenario,
      firstMessage: data.firstMessage,
      examples: data.examples,
      alternateGreetings: data.alternateGreetings,
    },
    warnings,
  );
  if ([...warnings].some((w) => w !== MARKUP_WARNING)) {
    throw Error('Check the character fields and shorten any overlong text before exporting.');
  }
  return JSON.stringify(
    {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: {
        name: card.name,
        description: card.description,
        personality: card.personality,
        scenario: card.scenario,
        first_mes: card.firstMessage,
        mes_example: card.examples,
        alternate_greetings: card.alternateGreetings,
        creator_notes: '',
        system_prompt: '',
        post_history_instructions: '',
        creator: '',
        character_version: '',
        tags: [],
        extensions: {},
      },
    },
    null,
    2,
  );
}

// --- mapping between SillyTavern cards and HeySimp CharacterDraft -------------------------------

/** Only replace the two name tokens. Never evaluate expressions from a card. */
export function withCardNames(text: string, name: string): string {
  return text.replace(/\{\{(char|user)\}\}/gi, (_, key: string) =>
    key.toLowerCase() === 'char' ? name.trim() : 'you',
  );
}

/** Render a card into the unified persona sheet text used across desktop, web and mobile. */
export function renderCardSheet(card: CardData): string {
  const text = [
    card.personality.trim(),
    card.description.trim() && 'Background\n' + card.description.trim(),
    card.scenario.trim() && 'Setting\n' + card.scenario.trim(),
    card.firstMessage.trim() && 'Opening line\n' + card.firstMessage.trim(),
    card.examples.trim() && 'Example dialogue\n' + card.examples.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');
  return withCardNames(text, card.name);
}

/** Convert an imported SillyTavern card into a CharacterDraft for web/mobile creation & editing. */
export function draftFromCard(
  card: CardData,
  base: { voice?: string; avatar?: string } = {},
): { draft: CharacterDraft; warnings: string[] } {
  const warnings: string[] = [];
  const sheet = renderCardSheet(card);
  if (card.name.length > MAX_CHARACTER_NAME_CHARS) {
    warnings.push(`Edit the name to fit ${MAX_CHARACTER_NAME_CHARS} characters before saving.`);
  }
  if (sheet.length > MAX_SHEET_CHARS) {
    warnings.push(
      `Shorten the character sheet by ${(sheet.length - MAX_SHEET_CHARS).toLocaleString()} characters before saving.`,
    );
  }
  const draft: CharacterDraft = {
    name: card.name,
    tagline: '',
    traits: [],
    personality: card.personality.length <= MAX_PERSONALITY_CHARS ? card.personality : '',
    backstory: card.description.length <= MAX_BACKSTORY_CHARS ? card.description : '',
    speakingStyle: '',
    voice: base.voice ?? '',
    sheet,
    ...(base.avatar !== undefined ? { avatar: base.avatar } : {}),
  };
  return { draft, warnings };
}

/** Convert a HeySimp character or draft into portable V2 CardData for export. */
export function cardFromDraft(
  draft: Pick<CharacterDraft, 'name' | 'traits' | 'personality' | 'backstory' | 'speakingStyle' | 'sheet'>,
): CardData {
  const name = draft.name.trim();
  const handwritten = (draft.sheet ?? '').trim();
  if (handwritten) {
    return {
      name,
      description: '',
      personality: handwritten,
      scenario: '',
      firstMessage: '',
      examples: '',
      alternateGreetings: [],
    };
  }
  const personality = sheetFrom(
    draft.traits ?? [],
    (draft.personality ?? '').trim(),
    '',
    (draft.speakingStyle ?? '').trim(),
  );
  return {
    name,
    description: (draft.backstory ?? '').trim(),
    personality,
    scenario: '',
    firstMessage: '',
    examples: '',
    alternateGreetings: [],
  };
}
