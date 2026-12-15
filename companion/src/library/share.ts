import type { SetupChoice, SetupDocument, Snapshot } from '../contracts/index.ts'
import { parseSetup } from '../packs/index.ts'

export interface ShareSelection {
  readonly name: string
  readonly creator: string
  readonly fields: readonly ('role' | 'opening' | 'description' | 'personality')[]
  readonly capabilities: readonly SetupChoice[]
}

/** The host selects one character. No private snapshot record is copied wholesale. */
export function shareSetup(snapshot: Snapshot, selection: ShareSelection): SetupDocument {
  if (snapshot.characters.length !== 1) throw new Error('Select a single character to share.')
  const [person] = snapshot.characters
  const { name, creator, fields, capabilities } = selection
  return parseSetup({
    format: 'heysimp.setup', version: 1, name, creator,
    character: {
      name: person.name,
      role: fields.includes('role') ? person.role : '',
      opening: fields.includes('opening') ? person.opening : '',
      ...(fields.includes('description') && person.description !== undefined && { description: person.description }),
      ...(fields.includes('personality') && person.personality !== undefined && { personality: person.personality }),
    },
    capabilities,
  })
}

export function setupSnapshot(setup: SetupDocument): Snapshot {
  return {
    characters: [{ ...setup.character, id: 'character' }],
    scenes: [{ id: 'scene', title: setup.name, characterId: 'character', pins: [], exchanges: [] }],
  }
}
