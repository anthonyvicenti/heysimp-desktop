import { createActivity, type Intake } from '../../src/activities/index.ts'
import type { Activity } from '../../src/contracts/index.ts'
import { launch, request, type Launcher } from './index.ts'

type Outcome = 'finish' | 'stop' | 'disconnect'

/** P5 fixture consumer. I4 routes the same frames through its connector first. */
export async function replay(kind: Launcher, approved: boolean, outcome: Outcome = 'finish') {
  const pending = request(kind, { source: 'board', runId: 'match-' + kind })
  const states: Activity['status'][] = [pending.status]
  const intake: Intake[] = []
  const delivered: string[] = []
  const controller = new AbortController()
  let now = 0
  let resolveReply: ((text: string) => void) | undefined
  let connected = true
  const activity = createActivity({
    now: () => now,
    allowed: () => approved,
    publish: state => states.push(state.status),
    // All deliveries and Stop occur before the first pending reaction or run deadline.
    schedule: () => () => {},
    update: () => new Promise(resolve => { resolveReply = resolve }),
    deliver: (_, text) => delivered.push(text),
  })
  const started = activity.start({ ...pending, expiresAt: 100 }, () => ({
    runId: pending.runId,
    async stop() {
      controller.abort()
      return connected ? 'confirmed' : 'unconfirmed'
    },
  }))
  if (started) {
    try {
      const frames = await launch(kind, { ...pending, approved, signal: controller.signal })
      for (const { atMs, event } of frames) {
        now = atMs
        if (event.id === 'ended' && outcome !== 'finish') {
          connected = outcome !== 'disconnect'
          await activity.stop(pending.runId)
          now = 40
          resolveReply?.('Too late')
          await Promise.resolve()
          intake.push(activity.receive(event))
          break
        }
        intake.push(activity.receive(event))
        if (outcome === 'finish' && intake.at(-1) === 'duplicate') {
          now = 18
          resolveReply?.('Final two at 1 HP. Hang on!')
          await Promise.resolve()
        }
      }
    } catch (error) {
      connected = false
      throw error
    } finally {
      if (activity.state().status === 'running') await activity.stop(pending.runId)
    }
  }
  return { pending, started, states, intake, delivered, status: activity.state().status }
}

if (import.meta.main) {
  const [kind, flag, outcome = 'finish', ...extra] = process.argv.slice(2)
  if ((kind !== 'astra' && kind !== 'claude') || (flag !== undefined && flag !== '--approve')
    || !['finish', 'stop', 'disconnect'].includes(outcome) || extra.length) {
    throw new Error('Use astra or claude followed by optional --approve [finish|stop|disconnect]')
  }
  console.log(JSON.stringify(await replay(kind, flag === '--approve', outcome as Outcome), null, 2))
}
