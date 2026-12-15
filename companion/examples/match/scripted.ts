/** Explicitly injected test ports only. The public .heymod contains no code. */
import type { AdviserPort, Candidate, ModulePlan, SourceFrame } from '../../src/contracts/modules.ts'
import type { DeliverActivity } from '../../src/audio/activity.ts'
import { sampleAnswer } from '../../src/activities/module.ts'

export const playerGoal = 'I just want to make top four.'
type Binding = Pick<SourceFrame, 'runId' | 'sourceId' | 'generation'>

/** Read once, in order, using the public invented facts. No frames or image dependencies. */
export function sampleReader(plan: ModulePlan, source: Binding, example = 0) {
  const steps = plan.document.examples[example]?.steps
  if (!steps || steps.length > 256) throw Error('Select one available example.')
  let position = 0
  return {
    next(signal: AbortSignal): Candidate | undefined {
      if (signal.aborted || position === steps.length) return
      const { facts, rows, atMs } = steps[position++]
      return { ...source, sequence: position, facts, rows, atMs }
    },
    close() { position = steps.length },
  }
}

/** Optional delay lets a harness reproduce an adviser finishing after Stop. */
export function matchAdviser(plan: ModulePlan, delay?: Promise<void>): AdviserPort {
  return {
    async answer(job, signal) {
      signal.throwIfAborted()
      if (delay) await delay
      const reply = sampleAnswer(plan, job, plan.document.recipe.rules[0].id)
      if (job.kind !== 'question' || !/\b(why|done|close)\b/i.test(job.question)) return reply
      const { hp, players, armor } = job.facts
      if (hp == null || players == null) return {
        ...reply, kind: 'insufficient', text: 'I couldn’t read both health and player count. Can you correct the reading?',
      }
      const reason = players === 2 && hp === 1
        ? 'You were in the final two with just one health' + (armor === 0 ? ' and no armor' : '') + '.'
        : 'I saw ' + players + ' players left and ' + hp + ' health.'
      return { ...reply, text: reason + (job.goal ? ' You said “' + job.goal + '”' : '') }
    },
  }
}

/** Count virtual starts and terminal states without retaining speech content. */
export function silentVoice(delay?: Promise<void>) {
  let started = 0
  let finished = 0
  let stopped = 0
  const deliver: DeliverActivity = async (line, signal) => {
    if (signal.aborted || !line.valid()) return
    started++
    const cancel = () => { stopped++ }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      if (delay) await delay
      if (!signal.aborted && line.valid()) finished++
    } finally { signal.removeEventListener('abort', cancel) }
  }
  return { deliver, counts: () => ({ started, stopped, finished }) }
}
