import { textCases } from './cases.ts'

for (const run of textCases) console.log(JSON.stringify(await run(true)))
