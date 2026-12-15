import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { Session } from '@supabase/supabase-js';

import { tokenOf } from '../src/main/account';

/** A session as far as a token lookup reads it. */
const session = (userId: string, token: string) => ({ access_token: token, user: { id: userId } }) as Pick<Session, 'access_token' | 'user'>;

test('a token is given to the person whose session it is', () => {
  assert.equal(tokenOf(session('person-a', 'token-a'), 'person-a'), 'token-a');
});

test("someone else's session gives no token: work started for one account is never sent on as the next", () => {
  // A signed out and B signed in while something of A's was still on its way.
  assert.equal(tokenOf(session('person-b', 'token-b'), 'person-a'), null);
});

test('with nobody signed in there is no token', () => {
  assert.equal(tokenOf(null, 'person-a'), null);
});

// Wiring: her core and her hub connection are made for one account, and each
// asks for that account's token by name, never for "whoever is signed in".
test('her core and her hub connection each ask for the token of the account they were made for', () => {
  const source = (file: string) => readFileSync(path.join(process.cwd(), 'src', 'main', file), 'utf8');
  const companion = source('companion.ts');
  assert.equal(companion.match(/getToken: \(\) => this\.deps\.token\(userId\)/g)?.length, 2);
  assert.doesNotMatch(companion, /getToken: this\.deps\.token\b/);
  assert.match(source('main.ts'), /token: \(userId\) => account\.tokenFor\(userId\)/);
});
