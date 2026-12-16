import { createHash, randomUUID } from 'node:crypto'
import type {
  InstalledModule, ModulePlan, ModuleReview, ModuleSummary, ModulesView, ReleaseRecord, SceneStore, SignedRecord,
} from '../contracts/index.ts'
import { compileModule, compareEditions, packByteLimit } from '../packs/index.ts'
import type { DesktopStore } from '../storage/index.ts'
import type { StoredEdition, StoredInstallation } from '../storage/modules.ts'

type Journal = NonNullable<DesktopStore['modules']>
interface Options {
  /** Simulate an interruption between the two durable writes. */
  afterStage?(): void
}
interface Pending {
  review: ModuleReview
  expected?: string
  expectedQualifiedId?: string
  connectorSha256?: string | null
  next: StoredEdition
  bytes?: Uint8Array
  recheck?(): boolean
}


function describe(plan: ModulePlan, bytes: Uint8Array, proof?: SignedRecord): StoredEdition {
  const { document, qualifiedId, access } = plan
  const { title, summary, edition, examples, remix } = document
  const digest = createHash('sha256').update(bytes).digest('hex')
  const size = bytes.length
  if (proof) {
    const record: ReleaseRecord = JSON.parse(proof.payload)
    if (record.version !== 1 || record.digest !== digest || record.size !== size
      || record.qualifiedId !== qualifiedId || record.edition !== edition || record.publisherId !== document.publisherId
      || !Array.isArray(record.hostVersions) || record.hostVersions.length !== 1 || record.hostVersions[0] !== 2) {
      throw Error('The reviewed file does not match the verified release.')
    }
  }
  return {
    summary: {
      qualifiedId, digest, size, title, summary, edition, access, remix: remix ?? 'closed',
      example: examples[0].name, origin: proof ? 'catalog' : 'local',
    },
    ...(proof && { proof: structuredClone(proof) }),
  }
}

function changes(before: ModuleSummary, after: ModuleSummary) {
  const lines = [`Edition ${before.edition} → ${after.edition}. Review the new behavior before starting.`]
  if (before.qualifiedId !== after.qualifiedId) {
    lines.push(`Publisher ID ${before.qualifiedId} → ${after.qualifiedId}.`)
  }
  for (const key of ['inputs', 'fields', 'rows', 'references'] as const) {
    const old = new Set<string>(before.access[key])
    const next = new Set<string>(after.access[key])
    for (const field of next) if (!old.has(field)) lines.push(`New ${key} · ${field}`)
    for (const field of old) if (!next.has(field)) lines.push(`Removed ${key} · ${field}`)
  }
  return lines
}

function create(journal: Journal, options: Options) {
  let pending: Pending | undefined
  let confirmed: { reviewId: string; installationId: string } | undefined
  const pins = new Set<string>()

  function get(id: string): StoredInstallation {
    const row = journal.list().find(item => item.installationId === id)
    if (!row) throw Error('This copy is no longer installed.')
    return row
  }

  function permitted(digest: string) {
    const reason = journal.registry.revoked(digest)
    if (reason) throw Error('This edition was revoked. ' + reason)
  }

  function check(edition: StoredEdition, bytes: Uint8Array = journal.read(edition.summary.digest)) {
    permitted(edition.summary.digest)
    const plan = compileModule(bytes)
    const expected = describe(plan, bytes, edition.proof)
    if (JSON.stringify(edition) !== JSON.stringify(expected)) throw Error('Module bytes or identity changed.')
    return plan
  }

  function begin(next: StoredEdition, operation: ModuleReview['operation'], current?: StoredInstallation,
    bytes?: Uint8Array, recheck?: () => boolean, connectorSha256?: string | null) {
    if (pending) throw Error('Finish the current module review first.')
    const review: ModuleReview = {
      ...next.summary, operation, reviewId: randomUUID(), installationId: current?.installationId ?? randomUUID(),
      changes: operation === 'remove' ? ['Removes both editions. Characters, drafts and conversations stay here.']
        : current ? changes(current.current.summary, next.summary) : [],
    }
    pending = {
      review, next, expected: current?.current.summary.digest,
      expectedQualifiedId: current?.current.summary.qualifiedId,
      connectorSha256, bytes, recheck,
    }
    return structuredClone(review)
  }

  function preview(input: Uint8Array, target?: string, proof?: SignedRecord, recheck?: () => boolean,
    opts?: { allowIdentityMigration?: boolean; connectorSha256?: string | null }) {
    if (!(input instanceof Uint8Array) || input.length > packByteLimit) throw Error('Choose a file up to 256 KiB.')
    const bytes = new Uint8Array(input)
    const next = describe(compileModule(bytes), bytes, proof)
    const { origin, digest, qualifiedId, edition } = next.summary
    permitted(digest)
    if (proof && !recheck?.()) throw Error('This release is no longer available.')
    const previous = target !== undefined ? get(target) : undefined
    if (previous) {
      const old = previous.current.summary
      const sameIdentity = old.qualifiedId === qualifiedId
      const allowedMigration = opts?.allowIdentityMigration === true && old.origin === 'local' && origin === 'local'
      if (old.origin !== origin || (!sameIdentity && !allowedMigration) || compareEditions(edition, old.edition) <= 0) {
        throw Error('Choose a newer edition of this module from the same source.')
      }
    }
    const exists = journal.list().some(({ installationId, current, previous: prior }) => installationId !== target
      && current.summary.origin === origin && (origin === 'catalog'
        ? current.summary.qualifiedId === qualifiedId
        : current.summary.digest === digest || prior?.summary.digest === digest))
    if (exists) throw Error('Already installed. Choose the installed copy to update or roll back.')
    return begin(next, previous ? 'update' : 'install', previous, bytes, recheck, opts?.connectorSha256)
  }

  function manage(id: string, operation: 'rollback' | 'remove') {
    if (pins.has(id)) throw Error('Stop this activity before changing it.')
    const saved = get(id)
    if (operation === 'remove') return begin(saved.current, operation, saved)
    if (!saved.previous) throw Error('There is no earlier edition to restore.')
    const bytes = journal.read(saved.previous.summary.digest)
    check(saved.previous, bytes)
    return begin(saved.previous, operation, saved, bytes)
  }

  function requireReview(reviewId: string) {
    if (!pending || pending.review.reviewId !== reviewId) throw Error('Review this module again.')
    return pending
  }
  function inspect(reviewId: string) {
    const { next, bytes } = requireReview(reviewId)
    return check(next, bytes)
  }

  function confirm(reviewId: string): string {
    if (confirmed?.reviewId === reviewId) return confirmed.installationId
    const { review, expected, expectedQualifiedId, connectorSha256, next, bytes, recheck } = requireReview(reviewId)
    const id = review.installationId!
    if (expected !== undefined && get(id).current.summary.digest !== expected) throw Error('Review the latest edition.')
    if (review.operation !== 'update' && pins.has(id)) throw Error('Stop this activity before changing it.')
    if (review.operation === 'remove') {
      journal.remove(id, expected!)
    } else {
      if (!bytes) throw Error('Select this file again.')
      if (recheck && !recheck()) throw Error('This release is no longer available.')
      check(next, bytes)
      journal.stage(id, reviewId, next.summary.digest, bytes)
      options.afterStage?.()
      requireReview(reviewId)
      if (recheck && !recheck()) throw Error('This release is no longer available.')
      journal.commit(
        id, reviewId, expected, next, review.operation === 'rollback',
        saved => check(next, saved), expectedQualifiedId, connectorSha256,
      )
    }
    pending = undefined
    confirmed = { reviewId, installationId: id }
    return id
  }

  function pin(installationId: string) {
    if (pins.has(installationId)) throw Error('Finish the current activity first.')
    const { current } = get(installationId)
    const plan = check(current)
    const { digest } = current.summary
    pins.add(installationId)
    let active = true
    return {
      plan, digest,
      valid: () => active && !journal.registry.revoked(digest),
      release() {
        if (active) pins.delete(installationId)
        active = false
      },
    }
  }

  function readBytes(installationId: string): Uint8Array {
    return new Uint8Array(journal.read(get(installationId).current.summary.digest))
  }

  function previousSummary(installationId: string): (ModuleSummary & { connectorSha256?: string | null }) | undefined {
    const row = get(installationId)
    if (!row.previous) return undefined
    return {
      ...structuredClone(row.previous.summary),
      ...(row.previousConnectorSha256 !== undefined ? { connectorSha256: row.previousConnectorSha256 } : {}),
    }
  }

  function setConnectorSha(
    installationId: string,
    digest: string,
    connectorSha256: string | null,
    previous?: { digest: string; connectorSha256: string | null },
  ) {
    journal.setConnectorSha(installationId, digest, connectorSha256, previous)
  }

  return {
    recovered: journal.recovered,
    registry: journal.registry, drafts: journal.drafts,
    preview: (bytes: Uint8Array, target?: string, opts?: { allowIdentityMigration?: boolean; connectorSha256?: string | null }) =>
      preview(bytes, target, undefined, undefined, opts),
    // Only the trusted main-process distribution adapter can supply a verified proof and fresh availability.
    previewVerified(bytes: Uint8Array, proof: SignedRecord, recheck: () => boolean, target?: string) {
      if (!proof || !recheck) throw Error('A verified release is required.')
      return preview(bytes, target, proof, recheck)
    },
    review: manage, inspect, confirm, pin, readBytes, previousSummary, setConnectorSha,
    cancel(reviewId: string) {
      requireReview(reviewId)
      pending = undefined
    },
    state(): ModulesView {
      const installed: InstalledModule[] = journal.list().map(({ installationId, current, previous, connectorSha256 }) => ({
        ...current.summary, installationId,
        ...(connectorSha256 !== undefined ? { connectorSha256 } : {}),
        previousEdition: previous && !journal.registry.revoked(previous.summary.digest) ? previous.summary.edition : undefined,
        revoked: journal.registry.revoked(current.summary.digest),
      }))
      return { installed, ...(pending && { review: structuredClone(pending.review) }) }
    },
  }
}

export type ModuleLibrary = ReturnType<typeof create>
const libraries = new WeakMap<Journal, ModuleLibrary>()

export function hasModuleStorage(store: SceneStore): store is DesktopStore & { modules: Journal } {
  return 'modules' in store && !!store.modules
}

export function openModuleLibrary(store: SceneStore, options: Options = {}): ModuleLibrary {
  if (!hasModuleStorage(store)) throw Error('This profile does not support activity modules.')
  const existing = libraries.get(store.modules)
  if (existing) return existing
  const library = create(store.modules, options)
  libraries.set(store.modules, library)
  return library
}
