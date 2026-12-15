import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import type { Activity } from '../../contracts/index.ts'
import { ActivityDetailsView, ActivityIndicatorView, type ActivityIntent } from './index.ts'

function setup(t: TestContext, compact = false) {
  const dom = new JSDOM('<aside></aside><textarea>watch my screen</textarea>')
  const doc = dom.window.document
  const root = doc.querySelector('aside')!
  const actions: ActivityIntent[] = []
  const view = (compact ? ActivityIndicatorView : ActivityDetailsView)(root, a => actions.push(a))
  t.after(() => { view.dispose(); dom.window.close() })
  function draw(revision: number, status: Activity['status'], id = 'run') {
    const current: Activity = status === 'idle' ? { status } : {
      status, source: 'match', owner: 'Local watcher', runId: id, end: 'Until match end',
      destination: { kind: 'device', id: 'screen' },
    }
    view.update({ revision, activities: [current], watch: { installed: 'Match', fields: ['hp'],
      muted: true, observation: { source: 'match', runId: 'run', text: 'Last two' } } })
  }
  const find = (text: string) => [...root.querySelectorAll('button')].find(b => b.textContent === text)!
  return { root, actions, doc, draw, find, view }
}

test('only external requests can prompt approval and denial leaves the watcher idle', t => {
  const r = setup(t)
  r.draw(1, 'idle')
  assert.match(r.root.textContent, /external launcher/)
  assert.deepEqual(r.actions, [])
  r.draw(2, 'pending')
  assert.match(r.root.textContent, /Local watcher.*This PC.*Read hp/)
  r.find('Decline').click()
  r.draw(3, 'idle')
  assert.deepEqual(r.actions, [{ type: 'decline', runId: 'run' }])
  assert.equal(r.root.querySelector('button'), null)
})

test('permission does not imply running and Stop stays scoped until acknowledged', t => {
  const r = setup(t, true)
  r.draw(0, 'pending')
  r.find('Allow once').click()
  assert.doesNotMatch(r.root.textContent, /Watching/)
  r.draw(1, 'running')
  const stop = r.find('Stop watching')
  stop.focus()
  assert.equal(r.doc.activeElement, stop)
  stop.click()
  r.draw(2, 'stopping')
  assert.match(r.root.textContent, /Stopping/)
  r.draw(3, 'unconfirmed')
  assert.match(r.root.textContent, /Stop unconfirmed/)
  r.find('Retry Stop').click()
  r.draw(4, 'idle')
  assert.ok(r.root.hidden)
  assert.deepEqual(r.actions.map(a => a.type), ['allow', 'stop', 'retry'])
})

test('earlier observations and controls cannot enter a new run or rewrite a draft', t => {
  const r = setup(t)
  r.draw(1, 'running')
  const stop = r.find('Stop watching')
  assert.match(r.root.textContent, /Last two/)
  assert.ok(r.root.querySelector('[aria-live=off]'))
  r.draw(2, 'running', 'new')
  r.draw(1, 'running')
  stop.click()
  assert.doesNotMatch(r.root.textContent, /Last two/)
  assert.equal(r.doc.querySelector('textarea')!.value, 'watch my screen')
  r.view.dispose()
  r.draw(3, 'running')
  assert.equal(r.root.childElementCount, 0)
  assert.deepEqual(r.actions, [])
})
