import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { exportProject, packDraft } from '../creator-kit/author.ts'
import { compileModule, packByteLimit, PackError } from '../src/packs/index.ts'
import { replayModule } from '../src/activities/evidence.ts'

function print(message) { writeSync(1, message + '\n') }
function printError(message) { writeSync(2, message + '\n') }

function read(path) {
  // Windows has no O_NOFOLLOW, so refuse links before opening too.
  if (!lstatSync(path).isFile()) throw new PackError('$', 'Choose a regular JSON file up to 256 KiB.')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > packByteLimit) throw new PackError('$', 'Choose a regular JSON file up to 256 KiB.')
    const buffer = Buffer.alloc(stat.size + 1)
    let size = 0
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size)
      if (!count) break
      size += count
    }
    if (size !== stat.size) throw new PackError('$', 'The file changed during reading. Save it and try again.')
    return buffer.subarray(0, size)
  } finally {
    closeSync(fd)
  }
}

function run() {
  const [command, project, ...rest] = process.argv.slice(2)
  if (!project || rest.length || !['init', 'check', 'replay', 'pack'].includes(command)) {
    throw Error('Use npm run module -- init|check|replay|pack PROJECT')
  }
  const folder = resolve(project)
  if (command === 'init') {
    const template = compileModule(read(new URL('../examples/match/module.json', import.meta.url)))
    const document = {
      ...template.document, publisherId: 'local.creator', moduleId: 'remix-' + randomUUID().slice(0, 8),
      derivedFrom: { qualifiedId: template.qualifiedId, edition: template.document.edition, credit: template.document.title },
    }
    exportProject(folder, { draftId: 'new', revision: 0, document })
    print('Created module.json, GUIDE.md, BRIEF.md, examples.json and schema.json.')
    return
  }
  if (!lstatSync(folder).isDirectory()) throw Error('Choose a project directory without symbolic links.')
  const plan = compileModule(read(join(folder, 'module.json')))
  print(plan.qualifiedId + ' · ' + plan.document.edition + ' · ' + plan.access.inputs.join(', '))
  if (command === 'check') return
  if (command === 'replay') {
    const trace = replayModule(plan)
    for (const step of trace) {
      print(`examples[${step.example}].steps[${step.step}].expect · ${step.ok ? 'OK' : 'FAIL'} · ${step.reason}`)
    }
    if (trace.some(step => !step.ok)) packDraft(plan.document)
    return
  }
  const packed = packDraft(plan.document)
  const output = folder + '.heymod'
  const temporary = output + '.' + randomUUID()
  writeFileSync(temporary, packed, { flag: 'wx', mode: 0o600 })
  renameSync(temporary, output)
  print('Packed ' + packed.length + ' bytes into ' + output)
}

try { run() } catch (error) {
  printError(error.code === 'EEXIST' ? 'Choose a new folder. No existing project was replaced.' : error.message)
  process.exitCode = 1
}
