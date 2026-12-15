import { inflateRawSync, inflateSync } from 'node:zlib';
import {
  CARD_LIMITS,
  exportCard,
  MAX_CARD_BYTES,
  readCard as readSharedCard,
  type CardData,
  type CardInflate,
  type CardResult,
} from '../../../engine/core/characters/card.ts';

export { CARD_LIMITS, exportCard, MAX_CARD_BYTES, type CardData };

const nodeInflate: CardInflate = {
  zlib: (data, maxOutputLength) => inflateSync(data, { maxOutputLength }),
  raw: (data, maxOutputLength) => inflateRawSync(data, { maxOutputLength }),
};

export function readCard(file: Uint8Array, extension: string): CardResult {
  return readSharedCard(file, extension, nodeInflate);
}
