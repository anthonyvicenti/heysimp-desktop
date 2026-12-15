import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Addressing, FOLLOW_UP_MS, namedIn, namedLoosely, NEXT_LINE_MS, soundsLikeStop } from '../src/main/addressing';

function rig(onCall = true) {
  const clock = { now: 1_000_000, onCall };
  const addressing = new Addressing({ gated: () => clock.onCall, name: () => 'Nova Starling', now: () => clock.now });
  return { clock, addressing };
}

test('her name is found, misheard a little or split in two', () => {
  assert.equal(namedIn('Nova, what time is it', 'Nova Starling'), true);
  assert.equal(namedIn('hey nova', 'Nova'), true);
  assert.equal(namedIn("what's Nova's take on this", 'Nova'), true);
  assert.equal(namedIn('no va can you check', 'Nova'), true);
  assert.equal(namedIn('Noba, are you there', 'Nova'), true);
  assert.equal(namedIn('Zoe help me', 'Zoë'), true);
});

test('words that only look like her name are not her name', () => {
  assert.equal(namedIn('I bought a new car', 'Nova'), false);
  assert.equal(namedIn('nope not today', 'Nova'), false);
  // Short names must be exact.
  assert.equal(namedIn('the ivy league', 'Ivy'), true);
  assert.equal(namedIn('I have to go', 'Ivy'), false);
});

test('without a call, everything said is for her', () => {
  const { addressing } = rig(false);
  assert.equal(addressing.take('pass me the chips', true), true);
  assert.equal(addressing.ears, 'all');
});

test('on a call, a line without her name is for the friends', () => {
  const { addressing } = rig();
  assert.equal(addressing.take('dude did you see that', false), false);
  assert.equal(addressing.take('dude did you see that play', true), false);
  assert.equal(addressing.ears, 'name');
});

test('on a call, her name makes the whole line hers, even said partway through', () => {
  const { addressing } = rig();
  assert.equal(addressing.take('okay so', false), false);
  assert.equal(addressing.take('okay so Nova', false), true);
  assert.equal(addressing.take('okay so Nova what was the score', true), true);
  // The next line starts over.
  assert.equal(addressing.take('anyway guys', true), false);
});

test('after she answers a line with her name, one follow-up needs no name', async () => {
  const { clock, addressing } = rig();
  assert.equal(addressing.take('Nova what is the weather', true), true);
  addressing.herTurnEnded();
  assert.equal(addressing.ears, 'open');
  assert.equal(addressing.take('and tomorrow', true), true);
  // Her answer to the follow-up opens nothing: her name again.
  addressing.herTurnEnded();
  assert.equal(addressing.take('ok cool guys back to the game', true), false);
  // And a follow-up must start soon after she answers.
  assert.equal(addressing.take('Nova one more thing', true), true);
  addressing.herTurnEnded();
  clock.now += FOLLOW_UP_MS + 1;
  assert.equal(addressing.take('lol yeah', true), false);
});

test('her greeting, or her turn without a clear line before it, opens nothing', () => {
  const { addressing } = rig();
  // Live talk starting: she says hello and listens.
  addressing.herTurnEnded();
  assert.equal(addressing.ears, 'name');
  assert.equal(addressing.take('yo who is on the other team', true), false);
});

test('talking on to friends after she answers cannot keep her answering, even when the call is not heard', () => {
  const { addressing } = rig();
  assert.equal(addressing.take('Nova whats the time', true), true);
  addressing.herTurnEnded();
  let answered = 0;
  for (const line of ['bro that was insane', 'nah you push left', 'wait who has the ball', 'go go go']) {
    if (addressing.take(line, true)) {
      answered += 1;
      addressing.herTurnEnded();
    }
  }
  assert.ok(answered <= 1, `she answered ${answered} lines meant for friends`);
});

test('when someone on the call talks, the follow-up window closes', () => {
  const { addressing } = rig();
  addressing.take('Nova are you there', true);
  addressing.herTurnEnded();
  addressing.othersSpoke();
  assert.equal(addressing.take('yeah I am coming', true), false);
});

test('the shortcut makes the next line hers', () => {
  const { clock, addressing } = rig();
  addressing.nextLine();
  assert.equal(addressing.take('remind me to call mom', true), true);
  addressing.nextLine();
  clock.now += NEXT_LINE_MS + 1;
  assert.equal(addressing.take('remind me to call mom', true), false);
});

test('a line already hers stays hers if the friends talk in the middle of it', () => {
  const { addressing } = rig();
  addressing.take('Nova hi', true);
  addressing.herTurnEnded();
  assert.equal(addressing.take('and also', false), true);
  addressing.othersSpoke();
  assert.equal(addressing.take('and also can you check the weather', true), true);
});

test('on a call, talking over her only stops her for her name or a stop word', () => {
  const { addressing } = rig();
  assert.equal(addressing.stops('yo pass me that'), false);
  assert.equal(addressing.stops('Nova hold up'), true);
  assert.equal(addressing.stops('wait wait'), true);
  assert.equal(soundsLikeStop('okay stop'), true);
  assert.equal(rig(false).addressing.stops('yo pass me that'), true);
});

test('a name heard badly is caught loosely, across words, but not just any word', () => {
  assert.equal(namedLoosely('hey no of a can you look', 'Nova'), true);
  assert.equal(namedLoosely("I've he what's up", 'Ivy'), true);
  assert.equal(namedLoosely('push mid I am going top', 'Nova'), false);
  assert.equal(namedLoosely('Seraphina look at this', 'Serafina'), true);
});

