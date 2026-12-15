// The mobile and desktop tsconfigs target different module systems. Check both
// structural contracts together without adding mobile to the Electron bundle.
import ts from 'typescript'
import { resolve } from 'node:path'
const entry = resolve(import.meta.dirname, 'stage-conformance.ts').replaceAll('\\', '/')
const options = {
  noEmit: true, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023,
  moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true,
  strict: true, skipLibCheck: true,
  types: ['node'],
  typeRoots: [resolve(import.meta.dirname, '../../node_modules/@types')],
}
const host = ts.createCompilerHost(options)
const read = host.readFile.bind(host)
const fileExists = host.fileExists.bind(host)
host.fileExists = name => name.replaceAll('\\', '/') === entry || fileExists(name)
host.readFile = name => name.replaceAll('\\', '/') !== entry ? read(name) : `
import type { StageCommand, StageEvent } from '../../../engine/avatar/protocol.ts'
import { stageSignal, stagePose } from './stage.ts'
declare const event: ReturnType<typeof stageSignal>
declare const command: ReturnType<typeof stagePose>
const playback: StageEvent = event
const pose: StageCommand = command
`
const program = ts.createProgram([entry], options, host)
const errors = ts.getPreEmitDiagnostics(program)
if (errors.length) throw Error(ts.formatDiagnostics(errors, host))
console.log('Activity playback and pose conform to the engine stage protocol.')
