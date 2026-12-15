import { oneStory, switching } from './cases.ts'

for (const run of [oneStory, switching]) console.log(JSON.stringify(await run(true)))
