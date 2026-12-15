import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

// Independent additive schema. Keep the original profile readable by the previous desktop.
const peerSchema = `
  CREATE TABLE IF NOT EXISTS peer_operations_v1 (
    operation TEXT PRIMARY KEY,
    turn TEXT UNIQUE NOT NULL,
    binding TEXT NOT NULL,
    local_id TEXT UNIQUE NOT NULL,
    admitted INTEGER NOT NULL,
    canceled INTEGER DEFAULT 0 NOT NULL,
    received INTEGER DEFAULT 0 NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS peer_admissions_v1 ON peer_operations_v1(admitted);
`

const schema = `
  CREATE TABLE profile (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    id TEXT NOT NULL UNIQUE,
    preferences TEXT NOT NULL
  ) STRICT;
  CREATE TABLE characters (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
  CREATE TABLE scenes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    character_id TEXT NOT NULL REFERENCES characters(id),
    pins TEXT NOT NULL DEFAULT '[]',
    writer TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    generation INTEGER NOT NULL DEFAULT 0,
    draft TEXT NOT NULL DEFAULT '',
    last_sequence INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX character_scenes ON scenes(character_id);
  CREATE TABLE turns (
    id TEXT PRIMARY KEY,
    scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
    generation INTEGER NOT NULL,
    operation_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK(state IN ('draft','uncertain','staged','committed')),
    user_line TEXT NOT NULL,
    reply TEXT,
    speaker TEXT NOT NULL,
    writer_id TEXT,
    sequence INTEGER,
    UNIQUE(scene_id, sequence)
  ) STRICT;
  CREATE INDEX scene_turns ON turns(scene_id);
  CREATE TABLE messages (
    turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    body TEXT NOT NULL,
    PRIMARY KEY(turn_id,role)
  ) STRICT;
  CREATE TABLE playback (
    turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
    playback_id TEXT NOT NULL,
    status TEXT NOT NULL,
    data TEXT NOT NULL,
    UNIQUE(playback_id,status)
  ) STRICT;
  CREATE INDEX turn_playback ON playback(turn_id);
  CREATE TABLE grants (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
  CREATE TABLE editions (id TEXT PRIMARY KEY, current TEXT, staged TEXT, previous TEXT) STRICT;
  PRAGMA user_version = 1;
`

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction !== false) {
      try { db.exec('ROLLBACK') } catch { /* already rolled back */ }
    }
    throw error
  }
}

export function initialize(db: DatabaseSync): string {
  db.exec('PRAGMA foreign_keys = ON')
  return transaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    if (version === 0) {
      if (db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) throw new Error('Unrecognized database')
      db.exec(schema)
      const initial = { localOnly: true, voice: { mode: 'off' } }
      db.prepare('INSERT INTO profile VALUES (1, ?, ?)').run(randomUUID(), JSON.stringify(initial))
    } else if (version !== 1) {
      throw new Error('Unsupported database version')
    }
    db.exec(peerSchema)
    const id = db.prepare('SELECT id FROM profile WHERE singleton = 1').get()?.id
    if (typeof id !== 'string') throw new Error('Missing profile')
    return id
  })
}
