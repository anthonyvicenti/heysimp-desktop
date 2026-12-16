import type { Destination } from './routes.ts'

/** Portable, data-only v2 file. Missing observations are unknown, never zero. */
export type Fact = number | boolean | string
export type Facts = Readonly<Record<string, Fact | null>>
export type Rows = Readonly<Record<string, readonly (string | null)[]>>
export type ReaderInput = 'sample' | 'image' | 'window' | 'connector'
interface FieldPresentation {
  /** Optional short human-friendly label for HUD chips and summaries. */
  readonly label?: string
  /** Optional HUD ordering priority (1..32, lower appears first). */
  readonly hudPriority?: number
  /** True for ticking/volatile fields (such as countdown timers) that should not interrupt callouts. */
  readonly volatile?: boolean
}
export type FieldSpec =
  | (FieldPresentation & { readonly type: 'integer' | 'number'; readonly min: number; readonly max: number })
  | (FieldPresentation & { readonly type: 'boolean' | 'text' })
  | (FieldPresentation & { readonly type: 'choice'; readonly values: readonly string[] })
export interface ReaderTarget {
  /** Human-friendly name of the game or app this module watches, e.g. "League of Legends" or "Blender". */
  readonly name: string
  /** Case-insensitive window title substrings used to auto-detect the open game or app. */
  readonly windows?: readonly string[]
  /** Short setup hint shown before picking a window. */
  readonly hint?: string
}
export type ReaderSetting =
  | { readonly id: string; readonly type: 'boolean'; readonly label: string; readonly description?: string; readonly default?: boolean }
  | { readonly id: string; readonly type: 'text'; readonly label: string; readonly description?: string; readonly default?: string }
  | { readonly id: string; readonly type: 'path'; readonly label: string; readonly description?: string; readonly default?: string }
  | { readonly id: string; readonly type: 'number'; readonly label: string; readonly description?: string; readonly min?: number; readonly max?: number; readonly default?: number }
  | { readonly id: string; readonly type: 'choice'; readonly label: string; readonly description?: string; readonly values: readonly string[]; readonly default?: string }
export interface ReaderSpec {
  readonly kind: 'visual' | 'facts'
  readonly version: 1
  readonly inputs: readonly ReaderInput[]
  readonly fields: Readonly<Record<string, FieldSpec>>
  readonly rows?: readonly { readonly id: string; readonly when?: string; readonly hint: string }[]
  readonly target?: ReaderTarget
  /** Optional user-configurable settings passed to a standalone connector via start.config. */
  readonly settings?: readonly ReaderSetting[]
}
export type Predicate =
  | { readonly field: string; readonly op: 'changed' }
  | { readonly field: string; readonly op: 'eq' | 'neq'; readonly value: Fact }
  | { readonly field: string; readonly op: 'gt' | 'gte' | 'lt' | 'lte' | 'crossDownTo' | 'crossBelow' | 'crossAbove'; readonly value: number }
export interface RecipeRule {
  readonly id: string
  readonly all?: readonly Predicate[]
  readonly any?: readonly Predicate[]
  readonly frequency: 'oncePerRun' | 'oncePerMatch' | 'perOccurrence'
  readonly cooldownMs?: number
  readonly ttlMs: number
  /** Optional adviser reply timeout in ms (1000..30000), separate from observation ttlMs. */
  readonly replyTimeoutMs?: number
  readonly sampleLine: string
}
export interface RoundBoundary {
  readonly field: string
  readonly value: Fact
}
export interface Recipe {
  readonly reader: ReaderSpec
  readonly context: string
  readonly feedback: string
  readonly references?: readonly string[]
  /** Controls when an external adviser speaks unasked: 'rules' (default) or 'changes' (ongoing commentary). */
  readonly proactive?: 'rules' | 'changes'
  /** Optional desired session length in minutes (5..480) for timed runs. */
  readonly sessionMinutes?: number
  /** Optional default adviser reply timeout in ms (1000..30000) for rule callouts. */
  readonly replyTimeoutMs?: number
  /** Optional boundary declaring when a round/match ends so oncePerMatch rules re-arm on the next round. */
  readonly roundEnd?: RoundBoundary
  readonly rules: readonly RecipeRule[]
}
export interface SampleStep {
  readonly atMs: number
  readonly facts: Facts
  readonly rows?: Rows
  readonly expect: readonly string[]
}
export interface ModuleV2 {
  readonly format: 'heysimp.module'
  readonly version: 2
  readonly publisherId: string
  readonly moduleId: string
  readonly edition: string
  readonly hostVersions: readonly [2]
  /** Optional minimum HeySimp Desktop semver required by newer schema features in this module. */
  readonly minAppVersion?: string
  readonly capabilities: readonly ['activity']
  readonly remix?: 'closed' | 'with-credit'
  readonly derivedFrom?: { readonly qualifiedId: string; readonly edition: string; readonly credit: string }
  readonly title: string
  readonly summary: string
  readonly recipe: Recipe
  readonly examples: readonly { readonly name: string; readonly steps: readonly SampleStep[] }[]
}

export interface ModuleDiagnostic {
  readonly path: string
  readonly code: 'invalid' | 'unsupported' | 'limit' | 'missing' | 'mismatch'
  readonly message: string
  readonly remedy: string
}
export interface EffectiveAccess {
  readonly inputs: readonly ReaderInput[]
  readonly fields: readonly string[]
  readonly rows: readonly string[]
  readonly references: readonly string[]
}
export interface ModulePlan {
  readonly qualifiedId: string
  readonly document: ModuleV2
  readonly access: EffectiveAccess
}

/** This is a declaration. No declaration or installation conveys a grant. */
export type ActivityOperation = 'capture' | 'images' | 'facts' | 'questions' | 'research' | 'persona'
  | 'microphone' | 'voice' | 'playback'
export interface ActivityRoute {
  readonly operation: ActivityOperation
  readonly destination: Destination
  readonly fields: readonly string[]
}
// A session grant exists only inside the host and dies with the approved run.
// The signal is never supplied by module data or passed to the renderer.
export type ActivityGrant = ActivityRoute & {
  readonly runId: string
  readonly revoked: boolean
} & ({ readonly expiresAt: number; readonly untilDisconnect?: never }
  | { readonly untilDisconnect: AbortSignal; readonly expiresAt?: never })

export interface ReleaseRecord {
  readonly version: 1
  readonly publisherId: string
  readonly qualifiedId: string
  readonly edition: string
  readonly hostVersions: readonly number[]
  readonly size: number
  readonly digest: string
}
export interface SignedRecord {
  /** Exact signed UTF-8 JSON string. Signature is Ed25519, encoded as base64. */
  readonly payload: string
  readonly keyId: string
  readonly signature: string
}
export interface RegistryEntry extends ReleaseRecord {
  readonly title: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly changelog: string
}
export interface RegistryIndex {
  readonly version: 1
  readonly sequence: number
  readonly expiresAt: number
  readonly entries: readonly RegistryEntry[]
  readonly revocations: readonly { readonly digest: string; readonly reason: string }[]
}
export interface RegistryPort {
  index(signal: AbortSignal): Promise<SignedRecord>
  release(qualifiedId: string, edition: string, signal: AbortSignal): Promise<SignedRecord>
  file(digest: string, signal: AbortSignal): Promise<Uint8Array>
}
export type InstallSource = { readonly origin: 'local' } | { readonly origin: 'catalog'; readonly proof: SignedRecord }
export interface ModuleDraft {
  readonly draftId: string
  readonly revision: number
  readonly document: ModuleV2
  readonly parentDigest?: string
}
export interface DraftPort {
  read(draftId: string): ModuleDraft | undefined
  save(draft: ModuleDraft): ModuleDraft
}

export interface SourceFrame {
  readonly runId: string
  readonly sourceId: string
  readonly generation: number
  readonly sequence: number
  readonly atMs: number
}
export interface Candidate extends SourceFrame {
  readonly facts: Facts
  readonly rows?: Rows
  readonly confidence?: Readonly<Record<string, number>>
  readonly transient?: boolean
}
export interface ActivitySnapshot {
  readonly snapshotId: string
  readonly revision: number
  readonly facts: Facts
  readonly rows: Rows
}
export interface VisionPort {
  read(frame: SourceFrame, crop: Uint8Array, reader: ReaderSpec, signal: AbortSignal): Promise<Candidate>
}
interface JobRef {
  readonly protocol: 1
  readonly runId: string
  readonly jobId: string
  readonly snapshotId: string
  readonly revision: number
}
export type AdviserJob = JobRef & {
  readonly remainingMs: number
  readonly facts: Facts
  readonly rows?: Rows
  readonly references?: readonly string[]
  readonly context?: string
  /** Optional live connector metadata with its own budget separate from recipe.context. */
  readonly extraContext?: string
  readonly goal?: string
} & (
  | { readonly kind: 'question'; readonly questionId: string; readonly question: string; readonly replyTo?: string }
  | {
      readonly kind: 'reaction'
      readonly occurrenceId: string
      readonly ruleId?: string
      readonly ruleIds?: readonly string[]
      readonly sampleLine?: string
    }
)
export type AdviserReply = JobRef & {
  readonly kind: 'answer' | 'insufficient'
  readonly questionId?: string
  readonly text: string
}
export interface AdviserPort {
  corrected?(): void
  answer(job: AdviserJob, signal: AbortSignal): Promise<AdviserReply>
}

export interface ModuleSummary {
  readonly qualifiedId: string
  readonly title: string
  readonly summary: string
  readonly edition: string
  readonly origin: InstallSource['origin']
  readonly digest: string
  readonly size: number
  readonly access: EffectiveAccess
  readonly example: string
  readonly needs?: readonly string[]
  readonly remix?: ModuleV2['remix']
}
export interface ConnectorInfo {
  readonly name: string
  readonly size: number
  readonly sha256: string
  readonly source?: string
  readonly devFolder?: boolean
}
export interface InstalledModule extends ModuleSummary {
  readonly installationId: string
  readonly previousEdition?: string
  readonly revoked?: string
  readonly connector?: ConnectorInfo
  /** Approved connector SHA-256 pinned in SQLite (`null` = data-only, `undefined` = legacy row). */
  readonly connectorSha256?: string | null
  readonly originRepo?: string
}
export interface ModuleReview extends ModuleSummary {
  readonly reviewId: string
  readonly operation: 'install' | 'update' | 'remove' | 'rollback'
  readonly installationId?: string
  readonly changes?: readonly string[]
  readonly connector?: ConnectorInfo
}
export type ActivityMode = 'active' | 'company' | 'quiet' | 'review'
export interface OverlayRun {
  readonly runId: string
  readonly disconnected?: true
  readonly source: string
  readonly mode: ActivityMode
  readonly muted: boolean
  readonly captionsOnly?: boolean
  readonly caption?: string
  readonly step?: number
  readonly total?: number
  readonly status: 'pending' | 'running' | 'unconfirmed' | 'review' | 'stopped'
}
export interface OverlayView {
  readonly revision: number
  readonly name: string
  readonly portrait?: string
  readonly speaking: boolean
  readonly run?: OverlayRun
}
export interface RunView extends OverlayRun {
  readonly installationId: string
  readonly input: ReaderInput
  readonly goal?: string
  readonly lastSeen?: Rows
  readonly fieldTypes?: Readonly<Record<string, FieldSpec['type']>>
  readonly snapshot?: ActivitySnapshot
  readonly reason?: string
  readonly panel?: 'ask' | 'correct'
  readonly pinned?: ActivitySnapshot
  readonly question?: string
  readonly busy?: boolean
  readonly routes?: readonly ActivityRoute[]
  readonly limits?: string
  readonly references?: readonly string[]
  readonly highlights?: readonly string[]
  /** Local details for the currently displayed reading. Never sent to the overlay. */
  readonly notes?: readonly string[]
  readonly canChoosePicture?: boolean
  readonly adviserLabel?: string
  readonly externalAdviser?: boolean
  readonly offline?: boolean
  readonly framesRead?: number
  /** True when the current snapshot matches the module's declared recipe.roundEnd boundary. */
  readonly roundEnded?: boolean
  /** Ordered field keys for HUD display, derived from the module's reader fields and hudPriority. */
  readonly factOrder?: readonly string[]
  /** Optional per-field display labels declared in recipe.reader.fields. */
  readonly factLabels?: Readonly<Record<string, string>>
}
export interface ModulesView {
  readonly installed: readonly InstalledModule[]
  readonly review?: ModuleReview
  readonly run?: RunView
  readonly notice?: string
}

interface EvidenceRef {
  readonly runId: string
  readonly snapshotId: string
  readonly revision: number
}
export type ModuleAction =
  | { type: 'import' }
  | { type: 'importFolder' }
  | { type: 'installGithub'; repo: string }
  | { type: 'install' | 'cancel' | 'preview'; reviewId: string }
  | { type: 'replay' | 'start' | 'update' | 'checkUpdate' | 'rollback' | 'remove' | 'reloadDev'; installationId: string }
  | { type: 'allow'; runId: string; goal: string; mode: ActivityMode }
  | { type: 'decline' | 'askOpen' | 'correctOpen' | 'closePanel' | 'stop' | 'revoke' | 'next' | 'retry' | 'dismissStop' | 'finish'; runId: string }
  | { type: 'mode'; runId: string; mode: ActivityMode }
  | { type: 'mute'; runId: string; muted: boolean }
  | (EvidenceRef & { type: 'ask'; question: string })
  | (EvidenceRef & { type: 'correct'; row: string; slot: number; value: string | null })
  | (EvidenceRef & { type: 'correctFact'; field: string; value: Fact | null })
