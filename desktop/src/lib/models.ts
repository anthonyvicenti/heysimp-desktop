import type { AvatarEntry, AvatarFormat, AvatarMapping } from '../../../engine/core/contract/avatars.ts';
import type { ModelView } from './ipc';

export interface SelectionView {
  model: AvatarEntry;
  asset: ModelView;
  url: string | null;
  draft: boolean;
}

export interface ModelsView {
  character: string;
  wearing: string;
  disabled: string[];
  entries: AvatarEntry[];
  imports: AvatarFormat[];
  picked?: { name: string; size: number };
  preview?: SelectionView;
  note?: string;
  error?: string;
}

export type ModelsAction =
  | { type: 'list'; formats: AvatarFormat[] }
  | { type: 'preview'; slug: string }
  | { type: 'pick' | 'cancel' }
  | { type: 'upload'; permitted: true }
  | { type: 'save' | 'use'; mapping?: AvatarMapping }
  | { type: 'rename'; name: string }
  | { type: 'delete' }
  | { type: 'extras'; off: string[] };

export interface ModelsBridge {
  act(action: ModelsAction): Promise<ModelsView | null>;
  progress(listener: (phase: string) => void): () => void;
}
