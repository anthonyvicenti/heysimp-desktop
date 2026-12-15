/** A saved map contains rig-local IDs, never instructions or text for a prompt.
 * Rebuild rows against the actual controls at load. Only overrides carry intent. */
import { EMOTIONS } from '../voice/emotion.ts';

export const APPROVED_EXTRAS = {
  wink: 'Wink',
  blush: 'Blush',
  side_eye: 'Side eye',
  starry_eyes: 'Starry eyes',
  heart_eyes: 'Heart eyes',
  pout: 'Pout',
  glare: 'Glare',
  tears: 'Tears',
  smug: 'Smug smile',
  gasp: 'Gasp',
  thinking: 'Thinking',
  disgust: 'Disgust',
} as const;
export const PROCEDURAL_CONTROLS = ['mouth', 'blinkLeft', 'blinkRight'] as const;
const KEYS = new Set<string>([...EMOTIONS, ...Object.keys(APPROVED_EXTRAS), ...PROCEDURAL_CONTROLS]);
const SOURCES = ['preset', 'alias', 'override', 'blend', 'pose', 'rest'] as const;
export const MAX_RIG_CONTROLS = 512;

export interface RigControl {
  id: string;
  min: number;
  max: number;
  default: number;
  kind: 'expression' | 'parameter' | 'pose';
  binary?: boolean;
  /** Only for a declared preset (e.g. VRM 1.0 happy). */
  preset?: string;
  /** Model-defined lip sync and blink groups take precedence over aliases. */
  group?: 'mouth' | 'blink' | 'blinkLeft' | 'blinkRight' | 'gaze';
  /** VRM procedural overrides. */
  locksMouth?: boolean;
  locksBlink?: boolean;
}

export interface AvatarRig {
  controls: RigControl[];
  lipSync: boolean;
  blink: boolean;
  gaze: boolean;
}

export interface MappingTarget {
  id: string;
  /** Fraction from default towards max, or min for negative blends. */
  weight: number;
}
export interface MappingRow {
  source: (typeof SOURCES)[number];
  targets: MappingTarget[];
}
export interface AvatarMapping {
  version: 1;
  matcher: number;
  overrides: Record<string, MappingTarget>;
  rows: Record<string, MappingRow>;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function validControlId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 &&
    !/[\u0000-\u001f\u007f]/.test(id) && !Object.prototype.hasOwnProperty.call(Object.prototype, id) && id !== 'prototype';
}

function target(value: unknown, min: number): boolean {
  return object(value) && Object.keys(value).length === 2 && validControlId(value.id) &&
    typeof value.weight === 'number' && value.weight >= min && value.weight <= 1;
}

export function isAvatarMapping(value: unknown): value is AvatarMapping {
  return object(value) && Object.keys(value).length === 4 && value.version === 1 &&
    typeof value.matcher === 'number' && Number.isSafeInteger(value.matcher) && value.matcher > 0 &&
    object(value.overrides) && Object.entries(value.overrides).every(([key, v]) => KEYS.has(key) && target(v, 0)) &&
    object(value.rows) && Object.entries(value.rows).every(([key, row]) =>
      KEYS.has(key) && object(row) && Object.keys(row).length === 2 &&
      SOURCES.some((s) => row.source === s) && Array.isArray(row.targets) && row.targets.length <= 12 &&
      row.targets.every((item: unknown) => target(item, -1)));
}

/** Check before offering controls received across the stage bridge. */
export function isAvatarRig(value: unknown): value is AvatarRig {
  if (!object(value) || typeof value.lipSync !== 'boolean' || typeof value.blink !== 'boolean' ||
    typeof value.gaze !== 'boolean' || !Array.isArray(value.controls) || value.controls.length > MAX_RIG_CONTROLS) return false;
  const ids = new Set<string>();
  for (const c of value.controls as unknown[]) {
    if (!object(c) || !validControlId(c.id) || ids.has(c.id) ||
        (c.kind !== 'expression' && c.kind !== 'parameter' && c.kind !== 'pose') ||
        typeof c.min !== 'number' || typeof c.max !== 'number' || typeof c.default !== 'number' ||
        ![c.min, c.max, c.default].every(Number.isFinite) || c.max <= c.min || c.min > c.default || c.max < c.default ||
        (c.preset !== undefined && !validControlId(c.preset)) ||
        (c.group !== undefined && !['mouth', 'blink', 'blinkLeft', 'blinkRight', 'gaze'].some((g) => c.group === g)) ||
        [c.binary, c.locksMouth, c.locksBlink].some((b) => b !== undefined && typeof b !== 'boolean')) return false;
    ids.add(c.id);
  }
  return true;
}
