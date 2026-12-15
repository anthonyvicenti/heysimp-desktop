import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import type {
  Character, Edition, Exchange, Grant, Pin, PlaybackEvent, Preferences, Recovery,
  Scene, SceneStore, Snapshot, TurnRef, WriterBinding,
} from '../contracts/index.ts'
import { moduleJournal } from './modules.ts'
import { initialize, transaction } from './schema.ts'

type Row = Record<string, SQLOutputValue>
function decode<T>(data: SQLOutputValue): T {
  if (typeof data !== 'string') throw new Error('Missing stored content')
  return JSON.parse(data) as T
}
function optional<T>(data: SQLOutputValue): T | null {
  return data === null ? null : decode<T>(data)
}
function changed(count: number | bigint) {
  if (count !== 1) throw new Error('Missing or stale record')
}

export type DesktopStore = SceneStore & { modules?: ReturnType<typeof moduleJournal> }

export function openSceneStore(path: string): DesktopStore {
  const db = new DatabaseSync(path)
  try {
    return createStore(db, initialize(db))
  } catch (error) {
    db.close()
    throw error
  }
}

function createStore(db: DatabaseSync, profileId: string): DesktopStore {
  const atomic = <T>(work: () => T) => transaction(db, work)
  const one = (sql: string, ...params: SQLInputValue[]) => {
    const value = db.prepare(sql).get(...params)
    if (!value) throw new Error('Record not found')
    return value
  }
  const update = (sql: string, ...params: SQLInputValue[]) => changed(db.prepare(sql).run(...params).changes)

  function character(id: string): Character {
    return decode(one('SELECT data FROM characters WHERE id=?', id).data)
  }
  function saveCharacter(data: Character) {
    db.prepare(`INSERT INTO characters VALUES (?,?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(data.id, JSON.stringify(data))
    db.prepare('UPDATE scenes SET revision=revision+1 WHERE character_id=?').run(data.id)
  }
  function sceneRow(id: string) {
    return one('SELECT * FROM scenes WHERE id=?', id)
  }
  function exchange(row: Row): Exchange {
    return {
      turnId: String(row.id), sequence: Number(row.sequence), speaker: String(row.speaker),
      user: String(row.user), assistant: String(row.assistant),
      writerId: row.writer_id === null ? null : String(row.writer_id),
    }
  }
  function readScene(id: string): Scene {
    const row = sceneRow(id)
    const exchanges = db.prepare(`
      SELECT t.*, u.body AS user, a.body AS assistant FROM turns t
      JOIN messages u ON u.turn_id=t.id AND u.role='user'
      JOIN messages a ON a.turn_id=t.id AND a.role='assistant'
      WHERE t.scene_id=? AND t.state='committed' ORDER BY t.sequence
    `).all(id).map(exchange)
    if (exchanges.length !== row.last_sequence) throw new Error('Incomplete scene history')
    return {
      id, title: String(row.title), character: character(String(row.character_id)),
      pins: decode<Pin[]>(row.pins), writer: optional<WriterBinding>(row.writer),
      revision: Number(row.revision), generation: Number(row.generation),
      draft: String(row.draft), exchanges,
    }
  }
  function createScene(input: { id: string; characterId: string; title: string }) {
    db.prepare('INSERT INTO scenes(id,character_id,title) VALUES (?,?,?)')
      .run(input.id, input.characterId, input.title)
    return readScene(input.id)
  }
  function preferences(): Preferences {
    return decode(one('SELECT preferences FROM profile WHERE singleton=1').preferences)
  }
  function savePreferences(data: Preferences) {
    update('UPDATE profile SET preferences=? WHERE singleton=1', JSON.stringify(data))
  }

  function reconcile(sceneId: string, turnId?: string): Recovery {
    sceneRow(sceneId)
    const row = turnId === undefined
      ? db.prepare('SELECT * FROM turns WHERE scene_id=? ORDER BY rowid DESC LIMIT 1').get(sceneId)
      : db.prepare('SELECT * FROM turns WHERE scene_id=? AND id=?').get(sceneId, turnId)
    if (!row) return { state: 'none' }
    const ref = {
      sceneId, turnId: String(row.id), generation: Number(row.generation), operationId: String(row.operation_id),
    }
    const text = String(row.user_line)
    switch (row.state) {
      case 'draft':
      case 'uncertain':
        return { state: row.state, ref, text }
      case 'staged':
        return { state: 'staged', ref, text, reply: String(row.reply) }
      case 'committed':
        return { state: 'committed', ref, exchange: exchange({ ...row, user: text, assistant: row.reply }) }
      default:
        throw new Error('Invalid turn state')
    }
  }
  function requireTurn(ref: TurnRef) {
    return one(`SELECT * FROM turns WHERE scene_id=? AND id=? AND generation=? AND operation_id=?`,
      ref.sceneId, ref.turnId, ref.generation, ref.operationId)
  }
  function requireCurrent(ref: TurnRef) {
    const scene = sceneRow(ref.sceneId)
    if (scene.generation !== ref.generation) throw new Error('Stale generation')
    const latest = reconcile(ref.sceneId)
    if (latest.state === 'none' || latest.ref.turnId !== ref.turnId) throw new Error('Stale turn')
    return requireTurn(ref)
  }
  function noStaged(sceneId: string) {
    if (reconcile(sceneId).state === 'staged') throw new Error('Save the staged reply first')
  }
  function beginTurn(ref: TurnRef, text: string) {
    const scene = sceneRow(ref.sceneId)
    if (ref.generation !== scene.generation) throw new Error('Stale generation')
    noStaged(ref.sceneId)
    const existing = reconcile(ref.sceneId, ref.turnId)
    if (existing.state !== 'none') {
      if (existing.state !== 'draft' || existing.text !== text || existing.ref.operationId === ref.operationId) {
        throw new Error('Only an unchanged unsent line can be retried')
      }
      update('DELETE FROM turns WHERE id=?', ref.turnId)
    }
    const writer = optional<WriterBinding>(scene.writer)
    db.prepare(`INSERT INTO turns(id,scene_id,generation,operation_id,state,user_line,speaker,writer_id)
      VALUES (?,?,?,?,'draft',?,?,?)`).run(ref.turnId, ref.sceneId, ref.generation, ref.operationId, text,
      character(String(scene.character_id)).name, writer?.id ?? null)
    // On retry the editor belongs to the next line, even when it repeats this one verbatim.
    if (existing.state === 'none') {
      db.prepare("UPDATE scenes SET draft='' WHERE id=? AND draft=?").run(ref.sceneId, text)
    }
  }
  function appendPair(turnId: string, user: string, assistant: string) {
    const insert = db.prepare('INSERT INTO messages(turn_id,role,body) VALUES (?,?,?)')
    insert.run(turnId, 'user', user)
    insert.run(turnId, 'assistant', assistant)
  }
  function finishTurn(ref: TurnRef): Exchange {
    const row = requireTurn(ref)
    if (row.state !== 'committed') {
      requireCurrent(ref)
      if (row.state !== 'staged') throw new Error('No staged reply')
      appendPair(ref.turnId, String(row.user_line), String(row.reply))
      update('UPDATE scenes SET revision=revision+1,last_sequence=last_sequence+1 WHERE id=?', ref.sceneId)
      update(`UPDATE turns SET state='committed',sequence=(SELECT last_sequence FROM scenes WHERE id=?)
        WHERE id=? AND state='staged'`, ref.sceneId, ref.turnId)
    }
    const result = reconcile(ref.sceneId, ref.turnId)
    if (result.state !== 'committed') throw new Error('Commit failed')
    return result.exchange
  }
  function cancelTurn(ref: TurnRef) {
    const current = requireCurrent(ref)
    update('UPDATE scenes SET generation=generation+1 WHERE id=?', ref.sceneId)
    // Only a newly reconciled reference may complete a save after cancellation.
    if (current.state === 'staged') {
      update('UPDATE turns SET generation=generation+1,operation_id=? WHERE id=?', randomUUID(), ref.turnId)
    }
  }
  function recordPlayback(event: PlaybackEvent) {
    const scene = sceneRow(event.sceneId)
    if (scene.generation !== event.generation) throw new Error('Stale playback')
    one("SELECT id FROM turns WHERE id=? AND scene_id=? AND state='committed'", event.turnId, event.sceneId)
    const previous = db.prepare('SELECT * FROM playback WHERE playback_id=? ORDER BY rowid DESC LIMIT 1')
      .get(event.playbackId)
    if (previous && (previous.status !== 'started' || previous.turn_id !== event.turnId || event.status === 'started')) return
    if (!previous && event.status === 'finished') throw new Error('Playback never started')
    db.prepare('INSERT INTO playback VALUES (?,?,?,?)')
      .run(event.turnId, event.playbackId, event.status, JSON.stringify(event))
  }

  function exportSnapshot(sceneIds: readonly string[]): Snapshot {
    const characters = new Map<string, Omit<Character, 'portrait'>>()
    const scenes = sceneIds.map(id => {
      const scene = readScene(id)
      const { portrait, ...person } = scene.character
      characters.set(person.id, person)
      return {
        id, title: scene.title, characterId: person.id, pins: scene.pins,
        exchanges: scene.exchanges.map(({ writerId, ...pair }) => pair),
      }
    })
    return { characters: [...characters.values()], scenes }
  }
  function importSnapshot(snapshot: Snapshot): readonly string[] {
    const ids = new Map<string, string>()
    for (const person of snapshot.characters) {
      const id = randomUUID()
      ids.set(person.id, id)
      saveCharacter({ ...person, id })
    }
    return snapshot.scenes.map(scene => {
      const id = randomUUID()
      const characterId = ids.get(scene.characterId)
      if (!characterId) throw new Error('Missing character reference')
      createScene({ id, characterId, title: scene.title })
      const pins = scene.pins.map(pin => ({ ...pin, id: randomUUID() }))
      update('UPDATE scenes SET pins=?,last_sequence=? WHERE id=?', JSON.stringify(pins), scene.exchanges.length, id)
      for (const [index, pair] of scene.exchanges.entries()) {
        if (pair.sequence !== index + 1) throw new Error('Invalid sequence')
        const turnId = randomUUID()
        db.prepare(`INSERT INTO turns(id,scene_id,generation,operation_id,state,user_line,reply,speaker,sequence)
          VALUES (?,?,0,?,'committed',?,?,?,?)`)
          .run(turnId, id, randomUUID(), pair.user, pair.assistant, pair.speaker, pair.sequence)
        appendPair(turnId, pair.user, pair.assistant)
      }
      return id
    })
  }

  return {
    profileId,
    close() { if (db.isOpen !== false) { try { db.close() } catch { /* already closed */ } } },
    modules: moduleJournal(db),
    listScenes: () => db.prepare('SELECT * FROM scenes ORDER BY rowid').all()
      .map(row => ({ id: String(row.id), title: String(row.title), characterId: String(row.character_id) })),
    listCharacters: () => db.prepare('SELECT data FROM characters ORDER BY rowid').all()
      .map(row => decode<Character>(row.data)),
    createScene: input => atomic(() => createScene(input)),
    readScene: id => atomic(() => readScene(id)),
    saveDraft: (id, text) => update('UPDATE scenes SET draft=? WHERE id=?', text, id),
    saveCharacter: data => atomic(() => saveCharacter(data)),
    savePins: (id, pins) => update('UPDATE scenes SET revision=revision+1,pins=? WHERE id=?', JSON.stringify(pins), id),
    archiveCharacter: id => atomic(() => saveCharacter({ ...character(id), archived: true })),
    deleteScene: id => atomic(() => {
      update('DELETE FROM scenes WHERE id=?', id)
      const { sceneId, ...rest } = preferences()
      if (sceneId === id) savePreferences(rest)
    }),
    switchWriter: (id, revision, writer) => atomic(() => {
      noStaged(id)
      update(`UPDATE scenes SET writer=?,revision=revision+1,generation=generation+1 WHERE id=? AND revision=?`,
        writer === null ? null : JSON.stringify(writer), id, revision)
      return readScene(id)
    }),
    beginTurn: (ref, text) => atomic(() => beginTurn(ref, text)),
    markDispatched: ref => atomic(() => {
      requireCurrent(ref)
      update("UPDATE turns SET state='uncertain' WHERE id=? AND state='draft'", ref.turnId)
    }),
    stageReply: (ref, reply) => atomic(() => {
      requireCurrent(ref)
      update("UPDATE turns SET state='staged',reply=? WHERE id=? AND state='uncertain'", reply, ref.turnId)
    }),
    finishTurn: ref => atomic(() => finishTurn(ref)),
    cancelTurn: ref => atomic(() => cancelTurn(ref)),
    reconcile: (id, turnId) => atomic(() => reconcile(id, turnId)),
    recordPlayback: event => atomic(() => recordPlayback(event)),
    readPlayback: id => db.prepare(`SELECT p.data FROM playback p JOIN turns t ON p.turn_id=t.id
      WHERE t.scene_id=? ORDER BY p.rowid`).all(id).map(row => decode<PlaybackEvent>(row.data)),
    readGrants: () => db.prepare('SELECT data FROM grants ORDER BY rowid').all().map(row => decode<Grant>(row.data)),
    updateGrant: grant => update(`INSERT INTO grants VALUES (?,?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data`, grant.id, JSON.stringify(grant)),
    readPreferences: preferences,
    savePreferences,
    exportSnapshot: ids => atomic(() => exportSnapshot(ids)),
    importSnapshot: data => atomic(() => importSnapshot(data)),
    stageEdition: edition => update(`INSERT INTO editions(id,staged) VALUES (?,?)
      ON CONFLICT(id) DO UPDATE SET staged=excluded.staged`, edition.moduleId, JSON.stringify(edition)),
    commitEdition: id => update(`UPDATE editions SET previous=current,current=staged,staged=NULL
      WHERE id=? AND staged IS NOT NULL`, id),
    recoverEdition(id) {
      const row = db.prepare('SELECT current, staged FROM editions WHERE id=?').get(id)
      return { current: optional<Edition>(row?.current ?? null), staged: optional<Edition>(row?.staged ?? null) }
    },
    rollbackEdition: id => update(`UPDATE editions SET
      current=CASE WHEN staged IS NULL THEN previous ELSE current END,
      previous=CASE WHEN staged IS NULL THEN NULL ELSE previous END,
      staged=NULL WHERE id=? AND (staged IS NOT NULL OR previous IS NOT NULL)`, id),
  }
}
