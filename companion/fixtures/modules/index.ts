import type {
  ActivitySnapshot, AdviserJob, AdviserPort, AdviserReply, InstalledModule, ModuleReview, ReleaseRecord, RunView,
} from '../../src/contracts/index.ts'
import { proof } from './signed.ts'

export const release: ReleaseRecord = JSON.parse(proof.payload)
export const installed: InstalledModule = {
  ...release, installationId: 'first', origin: 'catalog',
  title: 'One more round', summary: 'Cheer for a close finish.', example: 'A close finish', remix: 'with-credit',
  access: {
    inputs: ['sample', 'image', 'window'], fields: ['phase', 'players', 'hp', 'armor'],
    rows: ['shop', 'warband', 'hand', 'opponent'],
    references: ['battlegrounds.cards', 'battlegrounds.patch', 'battlegrounds.trends'],
  },
}
export const copy: InstalledModule = { ...installed, origin: 'local', installationId: 'second' }
export const update: ModuleReview = {
  ...copy, edition: '1.1.0', operation: 'update', reviewId: 'new', digest: 'a'.repeat(64),
  access: { ...copy.access, fields: [...copy.access.fields, 'turn'] }, changes: ['Reads turn'],
}
export const before: ActivitySnapshot = {
  snapshotId: 'shop3', revision: 8, facts: { players: 2, hp: 1, armor: 0 }, rows: { warband: ['Elm', null, 'Oak'] },
}
export const corrected: ActivitySnapshot = {
  ...before, revision: 9, rows: { warband: ['Elm', 'golden Elm', 'Oak'] },
}
export const run: RunView = {
  installationId: installed.installationId, runId: 'run7', source: 'Scripted replay', input: 'sample',
  mode: 'company', muted: true, status: 'running', snapshot: corrected,
}
const ref = {
  protocol: 1, runId: run.runId, jobId: 'j4', snapshotId: before.snapshotId, revision: before.revision, questionId: 'q1',
} as const
export const question: AdviserJob = {
  ...ref, kind: 'question', replyTo: 'final-two', remainingMs: 12000, question: 'Why was that so close?', facts: before.facts,
}
export const late: AdviserReply = {
  ...ref, kind: 'answer', text: 'You made the final two with one health left and no armor.',
}
export const lateAdviser: AdviserPort = { async answer() { return late } }
