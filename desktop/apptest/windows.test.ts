/** Clicks through the app's windows the way a person would. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { rmSync } from 'node:fs';

import { ScriptedModel, TestApp, until, withApp } from './harness';

let model: ScriptedModel;
before(async () => { model = await ScriptedModel.start((text) => (text.includes('colour') ? 'I like violet best.' : 'Hello there, nice to see you.')); });
after(() => model.close());

test('typing a message gets a reply, and both are in the chat history', () => withApp('typing', { model }, async ({ overlay }) => {
  await overlay.locator('#dock-type').click();
  await overlay.locator('#say').fill('Which colour do you like?');
  await overlay.locator('#send').click();
  await overlay.locator('#caption').filter({ hasText: 'violet' }).waitFor();
  assert.equal(model.asked.at(-1)?.text, 'Which colour do you like?');
  await overlay.locator('#history-toggle').click();
  await overlay.locator('.history-line.you', { hasText: 'Which colour' }).waitFor();
  await overlay.locator('.history-line.her', { hasText: 'violet' }).waitFor();
  await overlay.locator('#history-close').click();
  await overlay.locator('#history').waitFor({ state: 'hidden' });
  await overlay.locator('#say').press('Escape');
  await overlay.locator('#talk-bar').waitFor({ state: 'hidden' });
}));

test('a model that stopped shows a message, and chat works again once it is back', () => withApp('broken-model', { model }, async (app) => {
  model.broken = true;
  try {
    await app.say('Are you there?');
    await app.overlay.locator('#notice').filter({ hasText: /did not reply|Check that it is running/ }).waitFor();
  } finally {
    model.broken = false;
  }
  await app.say('How about now?');
  await app.overlay.locator('#caption').filter({ hasText: 'nice to see you' }).waitFor();
}));

test('every Settings tab opens its own page', () => withApp('tabs', { model }, async (app) => {
  const settings = await app.settings();
  // Without speech software the app shows its setup card first.
  if (await settings.locator('#panel-local-setup').isVisible()) await settings.locator('#local-quick-more').click();
  for (const tab of ['overview', 'personality', 'look', 'voice', 'modules', 'engine']) {
    await settings.locator(`#tab-${tab}`).click();
    await settings.locator(`#panel-${tab}`).waitFor({ state: 'visible' });
    assert.equal(await settings.locator('.panel:visible').count(), 1, `${tab} shows one page`);
  }
  await settings.locator('#done-btn').click();
  await until('Settings to close', () => !app.electron.windows().some((page) => page.url().endsWith('/settings.html')));
}));

test('a new character can be made, is used in chat, and is still there after a restart', async () => {
  const first = await TestApp.open({ model });
  try {
    const settings = await first.settings();
    await settings.locator('#new-char-btn').click();
    await settings.locator('#new-char-name').fill('Marigold');
    await settings.locator('#new-char-personality').fill('A calm gardener who loves tomatoes');
    await settings.locator('#new-char-create').click();
    await first.overlay.locator('#character-name').filter({ hasText: 'Marigold' }).waitFor();
    await first.say('Hello');
    const asked = await until('the message to reach the model', () => model.asked.at(-1)?.text === 'Hello' && model.asked.at(-1));
    const prompt = asked.messages.map((message) => message.content).join('\n');
    assert.match(prompt, /Marigold/);
    assert.match(prompt, /tomatoes/);
    await first.overlay.locator('#caption').filter({ hasText: 'nice to see you' }).waitFor();
    await first.close(true);
    const again = await TestApp.open({ model, profile: first.profile });
    try {
      await again.overlay.locator('#character-name').filter({ hasText: 'Marigold' }).waitFor();
    } finally {
      await again.close(true);
    }
  } finally {
    await first.close(true);
    rmSync(first.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('the voice button and the size buttons do what they say', () => withApp('buttons', { model }, async (app) => {
  const mute = app.overlay.locator('#dock-mute');
  assert.equal(await mute.textContent(), '🔊');
  await mute.click();
  await app.overlay.locator('#dock-mute', { hasText: '🔇' }).waitFor();
  const settings = await app.settings();
  if (await settings.locator('#panel-local-setup').isVisible()) await settings.locator('#local-quick-more').click();
  await settings.locator('#tab-voice').click();
  assert.equal(await settings.locator('#voice-enabled').isChecked(), false, 'Settings agrees the voice is off');
  await settings.locator('#tab-look').click();
  const height = (): Promise<number> => app.electron.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith('/overlay.html'))!.getBounds().height);
  const before = await height();
  await settings.locator('#size-pills button', { hasText: '75%' }).click();
  await until('the overlay to shrink', async () => await height() < before);
}));
