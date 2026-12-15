import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_SENT_ANSWER, sendView } from '../src/main/pcSendView';

type Send = Parameters<typeof sendView>[0];
type Task = Parameters<typeof sendView>[1][number];

function send(phase: Send['phase'], taskId?: string): Send {
  return { id: 'pc-1', text: 'rerun the tests', target: { name: 'Claude · heysimp' }, phase, ...(taskId ? { taskId } : {}) };
}

function task(status: Task['status'], more: Partial<Task> = {}): Task {
  return { task_id: 't1', status, result_text: '', ...more };
}

test('before it goes, a send is shown as it is: waiting to be undone, sending, or nowhere to go', () => {
  assert.deepEqual(sendView(send('waiting'), []), {
    id: 'pc-1',
    text: 'rerun the tests',
    target: 'Claude · heysimp',
    phase: 'waiting',
    answer: '',
  });
  assert.equal(sendView(send('sending'), []).phase, 'sending');
  assert.equal(sendView(send('offline'), []).phase, 'offline');
});

test('one that could not be sent is shown as failed, with why', () => {
  const view = sendView(send('not_sent'), [task('done', { summary: 'not this one' })]);
  assert.deepEqual([view.phase, view.answer], ['failed', NOT_SENT_ANSWER]);
});

test('once sent it follows its task: sent, picked up, answered', () => {
  assert.equal(sendView(send('sent', 't1'), []).phase, 'sent', 'the task is not listed yet');
  assert.equal(sendView(send('sent', 't1'), [task('queued')]).phase, 'sent');
  assert.equal(sendView(send('sent', 't1'), [task('claimed')]).phase, 'working');
  const done = sendView(send('sent', 't1'), [task('done', { summary: 'All 40 pass.', result_text: 'long output' })]);
  assert.deepEqual([done.phase, done.answer], ['done', 'All 40 pass.']);
});

test('the answer is the summary, or else what the assistant wrote, cut short', () => {
  const view = sendView(send('sent', 't1'), [task('done', { result_text: 'x'.repeat(900) })]);
  assert.equal(view.answer.length, 400);
});

test('a task that failed or was never picked up is a failed send', () => {
  const failed = sendView(send('sent', 't1'), [task('failed', { result_text: 'tests are broken' })]);
  assert.deepEqual([failed.phase, failed.answer], ['failed', 'tests are broken']);
  const expired = sendView(send('sent', 't1'), [task('expired')]);
  assert.deepEqual([expired.phase, expired.answer], ['failed', 'Nobody picked it up.']);
  assert.equal(sendView(send('sent', 't1'), [task('failed')]).answer, '', 'nothing is made up for a failure that said nothing');
});

test('only its own task counts', () => {
  const other = { ...task('done', { summary: 'someone else' }), task_id: 't2' };
  assert.equal(sendView(send('sent', 't1'), [other]).phase, 'sent');
});
