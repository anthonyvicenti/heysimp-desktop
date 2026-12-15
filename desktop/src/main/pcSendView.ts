/**
 * What the window shows for a request on its way to their computer.
 *
 * The sends themselves are the phone's (engine/lib/pcSends.ts), which the
 * desktop runs as it is; the window draws them as it always has, from one
 * phase and the assistant's answer. This turns the one into the other.
 *
 * Nothing of the phone's code is imported here (what is needed of a send
 * and of a task is spelled out), so the tests can reach it.
 */

import type { PcSendView } from '../lib/ipc';

export type { PcSendView };

/** What is said under a send that could not go. */
export const NOT_SENT_ANSWER = "Couldn't reach your computer.";
const MAX_ANSWER_CHARS = 400;

/** A send, as much of it as the window is told (PcSend in engine/lib/pcRouter.ts). */
interface Send {
  id: string;
  text: string;
  target: { name: string };
  phase: 'waiting' | 'sending' | 'sent' | 'not_sent' | 'offline';
  taskId?: string;
}

/** A task on the hub, as much of it as the window is told (AgentTask). */
interface Task {
  task_id: string;
  status: 'queued' | 'claimed' | 'done' | 'failed' | 'expired';
  summary?: string;
  result_text: string;
}

export function sendView(send: Send, tasks: readonly Task[]): PcSendView {
  const shown = { id: send.id, text: send.text, target: send.target.name, answer: '' };
  // The window has no Retry: one that could not go is shown as failed.
  if (send.phase === 'not_sent') return { ...shown, phase: 'failed', answer: NOT_SENT_ANSWER };
  if (send.phase !== 'sent') return { ...shown, phase: send.phase };
  // Once sent it follows its task: picked up, answered.
  const task = tasks.find((t) => t.task_id === send.taskId);
  if (!task || task.status === 'queued') return { ...shown, phase: 'sent' };
  if (task.status === 'claimed') return { ...shown, phase: 'working' };
  const answer = task.summary || task.result_text || (task.status === 'expired' ? 'Nobody picked it up.' : '');
  return { ...shown, phase: task.status === 'done' ? 'done' : 'failed', answer: answer.slice(0, MAX_ANSWER_CHARS) };
}
