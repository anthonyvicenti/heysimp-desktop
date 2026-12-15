/**
 * What a `load` asks of the stage page (avatar/loads.ts): the page starts one
 * load for a character however often it is told of her.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Loads } from '../loads.ts';

const TOHRU = 'https://w.test/v1/pro2d/bundles/tohru/h1/model.json';
const AMBER = 'https://w.test/v1/pro2d/bundles/amber/h1/model.json';

test('the first word about a character starts her load, the built-in one included', () => {
  assert.equal(new Loads().ask(TOHRU), 1);
  // Null is the built-in character, not "nothing asked".
  assert.equal(new Loads().ask(null), 1);
});

test('told again of the character on her way, the page starts nothing', () => {
  const loads = new Loads();
  const id = loads.ask(TOHRU);
  assert.equal(loads.ask(TOHRU), 'coming');
  assert.equal(loads.ask(TOHRU), 'coming');
  assert.equal(loads.isCurrent(id as number), true);
});

test('told again of the character on stage, the page starts nothing', () => {
  const loads = new Loads();
  const id = loads.ask(null) as number;
  loads.drawn(id);
  assert.equal(loads.ask(null), 'shown');
  const next = loads.ask(TOHRU) as number;
  loads.drawn(next);
  assert.equal(loads.ask(TOHRU), 'shown');
});

test('another character overtakes the one on her way, whose load then draws nothing', () => {
  const loads = new Loads();
  const first = loads.ask(TOHRU) as number;
  const second = loads.ask(AMBER) as number;
  assert.notEqual(second, first);
  assert.equal(loads.isCurrent(first), false);
  assert.equal(loads.isCurrent(second), true);
  // The slow one finishing, or failing, changes nothing.
  loads.drawn(first);
  loads.failed(first);
  assert.equal(loads.isCurrent(second), true);
  assert.equal(loads.ask(AMBER), 'coming');
  loads.drawn(second);
  assert.equal(loads.ask(AMBER), 'shown');
  assert.equal(typeof loads.ask(TOHRU), 'number');
});

test('a character that could not be drawn is tried again when asked for again, and what was on stage still is', () => {
  const loads = new Loads();
  loads.drawn(loads.ask(null) as number);
  const failing = loads.ask(TOHRU) as number;
  loads.failed(failing);
  assert.equal(loads.isCurrent(failing), false);
  // The built-in one is still there: told to show her, there is nothing to do.
  assert.equal(loads.ask(null), 'shown');
  assert.equal(typeof loads.ask(TOHRU), 'number');
});

test('a first character that could not be drawn leaves the stage empty: the built-in one is then a load of its own', () => {
  const loads = new Loads();
  loads.failed(loads.ask(TOHRU) as number);
  assert.equal(typeof loads.ask(null), 'number');
});

test('a picture lost by the device is drawn afresh, unless another character is already on her way', () => {
  const loads = new Loads();
  assert.equal(loads.again(), null); // Nothing on stage to draw again.
  const first = loads.ask(TOHRU) as number;
  assert.equal(loads.again(), null); // Still on her way.
  loads.drawn(first);

  const again = loads.again();
  assert.deepEqual(again && again.model, TOHRU);
  assert.equal(loads.isCurrent(again!.id), true);
  assert.equal(loads.ask(TOHRU), 'coming');
  assert.equal(loads.again(), null); // Once is enough.
  loads.drawn(again!.id);

  loads.ask(AMBER);
  assert.equal(loads.again(), null); // Amber takes her place anyway.
});
