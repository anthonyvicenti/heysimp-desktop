import assert from 'node:assert/strict';
import { test } from 'node:test';

import { briefingParts } from '../../core/memory/briefing.ts';
import type { Memory, MemoryCategory } from '../../core/types.ts';

const now = new Date('2026-12-22T12:00:00Z');
const profile = { displayName: 'Sam', about: '', timezone: 'UTC' };

const memory = (id: string, category: string, content: string): Memory => ({
  // 'self' and 'promise' are not categories yet: they arrive with the fix.
  id, characterId: 'ayaka', content, category: category as MemoryCategory, importance: 3, source: 'conversation',
  eventDate: null, createdAt: now, updatedAt: now, supersededAt: null, supersededBy: null,
});

test('what she knows about the person is told as theirs', () => {
  const parts = briefingParts(profile, [memory('m1', 'fact', 'They play drums.')], { now });
  assert.match(parts.memories, /^What you remember about them/);
  assert.match(parts.memories, /They play drums\./);
});

test(
  'her own hobby and her promise are not told as facts about the person',
  { todo: 'Memory ownership is fixed with the memory work of a later release' },
  () => {
    const parts = briefingParts(profile, [
      memory('m1', 'fact', 'They play drums.'),
      memory('m2', 'self', 'Plays piano'),
      memory('m3', 'promise', 'Will teach endgames'),
    ], { now });
    const all = Object.values(parts).filter((part) => typeof part === 'string').join('\n');
    assert.match(all, /Plays piano/, 'she still knows it');
    assert.match(all, /Will teach endgames/, 'she still knows it');
    assert.match(parts.memories, /They play drums\./);
    assert.doesNotMatch(parts.memories, /Plays piano|Will teach endgames/);
  },
);
