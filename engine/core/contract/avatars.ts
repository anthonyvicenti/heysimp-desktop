/** A catalog record never contains credentials, grants or local file references. */
import type { AvatarMapping } from './avatarMapping.ts';
export { isAvatarMapping as validAvatarMapping } from './avatarMapping.ts';
export type { AvatarMapping, AvatarRig } from './avatarMapping.ts';

export const AVATAR_FORMATS = ['vrm', 'pro2d', 'live2d'] as const;
export type AvatarFormat = typeof AVATAR_FORMATS[number];
export const AVATAR_SOURCES = ['builtin', 'starter', 'generated', 'uploaded'] as const;
export type AvatarSource = typeof AVATAR_SOURCES[number];
export type AvatarAction = 'preview' | 'apply' | 'rename' | 'delete' | 'map' | 'edit' | 'tune' | 'versions';
export const AVATAR_LIMITS = {
  bytes: 32 * 1024 * 1024, expanded: 64 * 1024 * 1024, files: 400,
  edge: 4096, pixels: 24_000_000, name: 64,
} as const;
export function isUploadSlug(value: unknown): value is string {
  return typeof value === 'string' && /^u_[a-f0-9]{32}$/.test(value);
}
export interface AvatarEntry {
  slug: string;
  name: string;
  format: AvatarFormat;
  source: AvatarSource;
  revision: string;
  size: number;
  actions: AvatarAction[];
  mappingRevision: number;
  /** A relative public builder path for legacy models only. */
  modelPath?: string;
  unavailable?: string;
}
export interface AvatarDetail extends AvatarEntry {
  mapping?: AvatarMapping | null;
}
export interface AvatarCatalog {
  models: AvatarEntry[];
  imports: AvatarFormat[];
}
export interface AvatarReserve {
  requestId: string;
  name: string;
  size: number;
  kind: 'vrm' | 'zip';
  permitted: true;
}
export interface AvatarImport {
  id: string;
  state: 'reserved' | 'uploading' | 'valid' | 'failed' | 'saved';
  model?: AvatarDetail;
  error?: string;
}
export interface AvatarPatch {
  revision: string;
  name?: string;
  mapping?: AvatarMapping;
  expectedMappingRevision?: number;
}
export interface AvatarAccess { slug: string; revision: string }
export interface AvatarGrant { grant: string }
