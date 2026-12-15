import type { DatabaseSync } from 'node:sqlite'
import type { ModuleDraft, ModuleSummary, RegistryIndex, SignedRecord } from '../contracts/modules.ts'
import { transaction } from './schema.ts'

// Additive migration. A v1 desktop can still open scenes, without interpreting any v2 tables.
const migration = `
  CREATE TABLE IF NOT EXISTS module_blobs (
    digest TEXT PRIMARY KEY, bytes BLOB NOT NULL,
    size INTEGER NOT NULL CHECK(size=length(bytes) AND size BETWEEN 1 AND 262144)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS module_sources (
    installation_id TEXT PRIMARY KEY, qualified_id TEXT NOT NULL, origin TEXT NOT NULL,
    digest TEXT NOT NULL REFERENCES module_blobs(digest), current TEXT NOT NULL,
    previous_digest TEXT REFERENCES module_blobs(digest), previous TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS module_current ON module_sources(digest);
  CREATE INDEX IF NOT EXISTS module_previous ON module_sources(previous_digest);
  CREATE UNIQUE INDEX IF NOT EXISTS local_copy ON module_sources(digest) WHERE origin='local';
  CREATE UNIQUE INDEX IF NOT EXISTS released_module ON module_sources(qualified_id) WHERE origin='catalog';
  CREATE TABLE IF NOT EXISTS module_stages (
    installation_id TEXT PRIMARY KEY, token TEXT NOT NULL, digest TEXT NOT NULL REFERENCES module_blobs(digest)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS module_staged ON module_stages(digest);
  CREATE TABLE IF NOT EXISTS module_drafts (
    draft_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, public_document TEXT NOT NULL, parent_digest TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS registry_state (
    origin TEXT PRIMARY KEY, sequence INTEGER NOT NULL, checked_at INTEGER NOT NULL, signed_index TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS module_revocations (digest TEXT PRIMARY KEY, reason TEXT NOT NULL) STRICT;
`

export interface StoredEdition {
  summary: ModuleSummary
  proof?: SignedRecord
}
export interface StoredInstallation {
  installationId: string
  current: StoredEdition
  previous?: StoredEdition
}
export interface RegistryState {
  sequence: number
  checkedAt: number
  signedIndex: SignedRecord
}

function requireWrite(count: number | bigint) {
  if (count !== 1) throw Error('This item changed. Review the latest version.')
}

export function moduleJournal(db: DatabaseSync) {
  function prune() {
    db.exec(`DELETE FROM module_blobs WHERE digest NOT IN (
      SELECT digest FROM module_sources UNION SELECT previous_digest FROM module_sources WHERE previous_digest IS NOT NULL
      UNION SELECT digest FROM module_stages)`)
  }
  const recovered = transaction(db, () => {
    db.exec(migration)
    const incomplete = db.prepare('SELECT installation_id FROM module_stages').all()
    db.exec('DELETE FROM module_stages')
    prune()
    return incomplete.map(row => String(row.installation_id))
  })

  function list(): StoredInstallation[] {
    return db.prepare('SELECT * FROM module_sources ORDER BY rowid').all().map(row => {
      const current: StoredEdition = JSON.parse(String(row.current))
      const previous: StoredEdition | undefined = row.previous ? JSON.parse(String(row.previous)) : undefined
      if (current.summary.digest !== row.digest || current.summary.qualifiedId !== row.qualified_id
        || current.summary.origin !== row.origin || (previous?.summary.digest ?? null) !== row.previous_digest) {
        throw Error('Saved module information is inconsistent.')
      }
      return { installationId: String(row.installation_id), current, previous }
    })
  }
  function read(digest: string) {
    const row = db.prepare('SELECT bytes FROM module_blobs WHERE digest=?').get(digest)
    if (!(row?.bytes instanceof Uint8Array)) throw Error('Missing module file. Choose the original file again.')
    return row.bytes
  }

  const registry = {
    read(origin: string): RegistryState | undefined {
      const row = db.prepare('SELECT * FROM registry_state WHERE origin=?').get(origin)
      if (!row) return
      return { sequence: Number(row.sequence), checkedAt: Number(row.checked_at), signedIndex: JSON.parse(String(row.signed_index)) }
    },
    /** Accept only after distribution verifies the signed index. Omitting a digest never restores it. */
    save(origin: string, state: RegistryState, revocations: RegistryIndex['revocations']) {
      transaction(db, () => {
        const previous = registry.read(origin)
        if (!Number.isSafeInteger(state.sequence) || state.sequence < 0 || !Number.isSafeInteger(state.checkedAt)
          || (previous && (state.sequence < previous.sequence || (state.sequence === previous.sequence
            && state.signedIndex.payload !== previous.signedIndex.payload)))) throw Error('Stale catalog revision.')
        db.prepare('INSERT OR REPLACE INTO registry_state VALUES (?,?,?,?)')
          .run(origin, state.sequence, state.checkedAt, JSON.stringify(state.signedIndex))
        const save = db.prepare('INSERT OR REPLACE INTO module_revocations VALUES (?,?)')
        for (const { digest, reason } of revocations) save.run(digest, reason || 'This edition was revoked.')
      })
    },
    revoked(digest: string): string | undefined {
      const row = db.prepare('SELECT reason FROM module_revocations WHERE digest=?').get(digest)
      return row ? String(row.reason) : undefined
    },
  }

  const drafts = {
    read(draftId: string): ModuleDraft | undefined {
      const row = db.prepare('SELECT * FROM module_drafts WHERE draft_id=?').get(draftId)
      if (!row) return
      return {
        draftId, revision: Number(row.revision), document: JSON.parse(String(row.public_document)),
        ...(row.parent_digest && { parentDigest: String(row.parent_digest) }),
      }
    },
    list(): ModuleDraft[] {
      return db.prepare('SELECT draft_id FROM module_drafts ORDER BY rowid DESC').all()
        .map(row => drafts.read(String(row.draft_id))!)
    },
    save(draft: ModuleDraft): ModuleDraft {
      const data = JSON.stringify(draft.document)
      if (!data || Buffer.byteLength(data) > 262144 || !draft.draftId || !Number.isSafeInteger(draft.revision)
        || draft.revision < 0) throw Error('Choose a valid draft up to 256 KiB.')
      return transaction(db, () => {
        if (draft.revision === 0) {
          requireWrite(db.prepare('INSERT OR IGNORE INTO module_drafts VALUES (?,1,?,?)')
            .run(draft.draftId, data, draft.parentDigest ?? null).changes)
        } else {
          requireWrite(db.prepare(`UPDATE module_drafts SET public_document=?, revision=revision+1
            WHERE draft_id=? AND revision=?`).run(data, draft.draftId, draft.revision).changes)
        }
        return drafts.read(draft.draftId)!
      })
    },
  }

  function stage(id: string, token: string, digest: string, bytes: Uint8Array) {
    transaction(db, () => {
      db.prepare('INSERT INTO module_blobs VALUES (?,?,?) ON CONFLICT(digest) DO NOTHING')
        .run(digest, bytes, bytes.length)
      db.prepare('INSERT OR REPLACE INTO module_stages VALUES (?,?,?)').run(id, token, digest)
    })
  }
  function commit(id: string, token: string, expected: string | undefined, next: StoredEdition,
    rollback: boolean, verify: (bytes: Uint8Array) => void, expectedQualifiedId?: string) {
    transaction(db, () => {
      const { digest, origin, qualifiedId } = next.summary
      requireWrite(db.prepare('DELETE FROM module_stages WHERE installation_id=? AND token=? AND digest=?')
        .run(id, token, digest).changes)
      if (registry.revoked(digest)) throw Error('This edition was revoked.')
      verify(read(digest))
      const data = JSON.stringify(next)
      if (!expected) {
        db.prepare('INSERT INTO module_sources VALUES (?,?,?,?,?,NULL,NULL)').run(id, qualifiedId, origin, digest, data)
      } else if (rollback) {
        requireWrite(db.prepare(`UPDATE module_sources SET qualified_id=?,digest=previous_digest,current=previous,
          previous_digest=NULL,previous=NULL WHERE installation_id=? AND digest=? AND previous_digest=?`)
          .run(qualifiedId, id, expected, digest).changes)
      } else {
        requireWrite(db.prepare(`UPDATE module_sources SET previous_digest=digest,previous=current,qualified_id=?,digest=?,current=?
          WHERE installation_id=? AND digest=? AND qualified_id=? AND origin=?`)
          .run(qualifiedId, digest, data, id, expected, expectedQualifiedId ?? qualifiedId, origin).changes)
      }
      prune()
    })
  }
  function remove(id: string, expected: string) {
    transaction(db, () => {
      requireWrite(db.prepare('DELETE FROM module_sources WHERE installation_id=? AND digest=?').run(id, expected).changes)
      db.prepare('DELETE FROM module_stages WHERE installation_id=?').run(id)
      prune()
    })
  }
  return { recovered, list, read, stage, commit, remove, drafts, registry }
}
