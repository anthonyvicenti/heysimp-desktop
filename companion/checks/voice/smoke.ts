import { interruption, scorePreview, speechFailures } from './speech.ts'
import { personal } from './personal.ts'
import { checkEntries } from './bundle.ts'

for (const run of [speechFailures, interruption, personal, scorePreview]) {
  console.log(JSON.stringify(await run(true)))
}

console.log(JSON.stringify(await checkEntries()))
