/** The sign-in window: Google through their browser, or email and password. */
import type { SignInBridge } from '../lib/ipc';

const bridge = (window as unknown as { signin: SignInBridge }).signin;
const googleButton = document.getElementById('google') as HTMLButtonElement;
const form = document.getElementById('password-form') as HTMLFormElement;
const email = document.getElementById('email') as HTMLInputElement;
const password = document.getElementById('password') as HTMLInputElement;
const go = document.getElementById('password-go') as HTMLButtonElement;
const note = document.getElementById('note') as HTMLParagraphElement;
const cancel = document.getElementById('cancel') as HTMLButtonElement;

googleButton.addEventListener('click', () => bridge.google());
form.addEventListener('submit', (event) => {
  event.preventDefault();
  bridge.password(email.value, password.value);
  password.value = '';
});
cancel.addEventListener('click', () => bridge.cancel());

bridge.onEvent((event) => {
  const busy = event.busy === true;
  googleButton.disabled = busy;
  go.disabled = busy;
  cancel.hidden = !busy;
  note.textContent = typeof event.note === 'string' ? event.note : '';
});
bridge.ready();
