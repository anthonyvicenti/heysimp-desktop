import { record, type adviserSession, type AdviserOptions } from './session.ts'

type Session = ReturnType<typeof adviserSession>
export type Command = { action: 'pair' | 'next' | 'stop' } | { action: 'reply'; data: Record<string, unknown> }

export function isCommand(value: unknown): value is Command {
  if (!record(value)) return false
  const fields = Object.keys(value).length
  if (value.action === 'reply') return fields === 2 && record(value.data)
  return fields === 1 && (value.action === 'pair' || value.action === 'next' || value.action === 'stop')
}

/** A short-lived process is only the transport. One desktop session still owns
 * the code, the single installation, the approval and all job leases. */
export async function runCommand(session: Session, options: AdviserOptions, peer: string, command: Command) {
  if (command.action === 'pair') {
    const result = await session.call(peer, 'activity_request', {
      installationId: options.installationId, mode: 'company',
    })
    if (!record(result) || result.status !== 'pending') throw Error('No pending request.')
    return { status: 'pairing', peer, title: options.title }
  }
  // Wait locally during the human review so an idle chat doesn't need to
  // spend repeated turns checking whether the user has approved yet.
  const reviewing = command.action === 'next' && session.state().status === 'pending'
  if (reviewing) await session.waitForApproval()
  const { status, runId } = session.state()
  if (command.action === 'stop' || status === 'ended') return { status: 'ended' }
  if (status === 'declined') return { status }
  if (!runId) return { status: 'pending' }
  if (command.action === 'reply') {
    const result = await session.shortReply(peer, command.data)
    if (!record(result) || typeof result.status !== 'string') throw Error('No reply status.')
    return { status: result.status, ...(result.status === 'accepted' && { jobId: command.data.jobId }) }
  }
  // Leave time for the agent to send an answer without keeping a terminal
  // open. Reuse the same interruptible, permission-checked queue as stdio.
  const polls = reviewing ? 1 : 3
  for (let i = 0; i < polls; i++) {
    const result = await session.call(peer, 'activity_next', { runId, waitMs: 5000 })
    if (!record(result) || typeof result.status !== 'string') throw Error('No activity status.')
    if (result.status !== 'idle') return { ...result, status: result.status }
  }
  return { status: 'idle' }
}
