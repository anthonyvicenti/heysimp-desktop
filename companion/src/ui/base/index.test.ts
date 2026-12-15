import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { button, field, preserveFocus } from './index.ts'

test('controls have a visible name, render plain text and cannot submit a form', t => {
  const { window } = new JSDOM()
  t.after(() => window.close())
  const doc = window.document
  const input = doc.createElement('textarea')
  const label = field('Your message', input)
  let clicks = 0
  const send = button(doc, '<Send>', () => clicks++)
  doc.body.append(label, send)
  assert.equal(input.labels[0], label)
  assert.equal(send.type, 'button')
  assert.equal(send.children.length, 0)
  send.disabled = true
  send.click()
  assert.equal(clicks, 0)
  send.disabled = false
  send.click()
  assert.equal(clicks, 1)
})

test('a redraw keeps the selection without taking focus from outside', t => {
  const { window } = new JSDOM()
  t.after(() => window.close())
  const doc = window.document
  const root = doc.createElement('div')
  const other = doc.createElement('button')
  doc.body.append(root, other)
  const draw = () => {
    const input = doc.createElement('input')
    input.dataset.focus = 'draft'
    input.value = 'Lighthouse'
    root.replaceChildren(input)
    return input
  }
  const input = draw()
  input.focus()
  input.setSelectionRange(1, 5)
  preserveFocus(root, draw)
  const next = root.querySelector('input')
  assert.ok(next)
  assert.equal(doc.activeElement, next)
  assert.equal(next.selectionStart, 1)
  assert.equal(next.selectionEnd, 5)
  other.focus()
  preserveFocus(root, draw)
  assert.equal(doc.activeElement, other)
})
