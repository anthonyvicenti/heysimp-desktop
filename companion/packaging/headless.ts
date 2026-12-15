import { checkEntries } from '../checks/voice/bundle.ts'

// Only called by the inspector after verifying the artifact against a trusted local build.
console.log(JSON.stringify(await checkEntries()))
