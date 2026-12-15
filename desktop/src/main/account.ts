/**
 * Their HeySimp account on this computer: the same Supabase sign-in as the
 * phone and the website, held in this (main) process only. The windows never
 * see a token.
 *
 * Google sign-in goes through their own browser (Google refuses sign-in inside
 * an app's window) and comes back to a one-time address on this computer
 * (127.0.0.1, a fixed port), as desktop apps do. The code it brings is no use
 * without the verifier kept here (PKCE). Email and password work too.
 *
 * The session is kept sealed by the system keychain (Electron safeStorage).
 * Without a keychain it is kept in memory only: signed in until the app quits.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';

import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config';

export interface Sealer {
  available(): boolean;
  seal(plain: string): Buffer;
  open(sealed: Buffer): string;
}

/** Where Google sign-in comes back to. Each must be on Supabase's redirect URLs. */
export const SIGN_IN_PORTS = [47613, 47614, 47615] as const;
export const SIGN_IN_PATH = '/auth/callback';
/** They have this long to finish in the browser. */
const SIGN_IN_WAIT_MS = 5 * 60_000;

export class SignInProblem extends Error {}

/** A key-value store for supabase-js, sealed on disk, or in memory without a keychain. */
class SealedStorage {
  private values: Record<string, string> = {};

  constructor(
    private readonly file: string,
    private readonly sealer: Sealer,
  ) {
    if (!sealer.available() || !existsSync(file)) return;
    try {
      const parsed = JSON.parse(sealer.open(readFileSync(file))) as unknown;
      if (parsed && typeof parsed === 'object') this.values = parsed as Record<string, string>;
    } catch {
      this.values = {}; // Sealed by another keychain, or damaged: signed out.
    }
  }

  getItem = (key: string): string | null => this.values[key] ?? null;

  setItem = (key: string, value: string): void => {
    this.values[key] = value;
    this.save();
  };

  removeItem = (key: string): void => {
    delete this.values[key];
    this.save();
  };

  private save(): void {
    if (!this.sealer.available()) return;
    mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, this.sealer.seal(JSON.stringify(this.values)), { mode: 0o600 });
    renameSync(temp, this.file);
  }
}

const DONE_PAGE = `<!doctype html><meta charset="utf-8"><title>HeySimp</title>
<body style="font-family:system-ui;background:#17141f;color:#f4f0ff;display:grid;place-items:center;height:90vh">
<div style="text-align:center"><h2>You're signed in</h2><p>You can close this tab and go back to her.</p></div>`;
const FAILED_PAGE = `<!doctype html><meta charset="utf-8"><title>HeySimp</title>
<body style="font-family:system-ui;background:#17141f;color:#f4f0ff;display:grid;place-items:center;height:90vh">
<div style="text-align:center"><h2>Sign-in didn't finish</h2><p>Close this tab and try again from the app.</p></div>`;

/**
 * The access token of a session, if it is this person's: null with nobody
 * signed in, and null when it is someone else's. The token and whose it is
 * are read from the one session, so the answer is never one person's token
 * under another's name.
 */
export function tokenOf(session: Pick<Session, 'access_token' | 'user'> | null, userId: string): string | null {
  return session && session.user.id === userId ? session.access_token : null;
}

export class Account {
  readonly supabase: SupabaseClient;
  private waiting: { server: http.Server; timer: NodeJS.Timeout; reject: (e: Error) => void } | null = null;

  constructor(file: string, sealer: Sealer) {
    const storage = new SealedStorage(file, sealer);
    this.supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        storage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
        flowType: 'pkce',
      },
    });
  }

  async session(): Promise<Session | null> {
    const { data } = await this.supabase.auth.getSession();
    return data.session;
  }

  /**
   * This person's access token, refreshed when due; null when they are not
   * the one signed in (signed out, or someone else has signed in since).
   * Whatever was started for one account asks for its own token by name, so
   * work that outlives a sign-out (a call's notes, a reply on its way) is
   * never sent on as whoever signed in next.
   */
  async tokenFor(userId: string): Promise<string | null> {
    return tokenOf(await this.session(), userId);
  }

  /** Told of every sign-in and sign-out (and token refresh). Returns how to stop. */
  onChange(listener: (session: Session | null, signedIn: boolean) => void): () => void {
    const { data } = this.supabase.auth.onAuthStateChange((event, session) => listener(session, event === 'SIGNED_IN'));
    return () => data.subscription.unsubscribe();
  }

  async signInWithPassword(email: string, password: string): Promise<void> {
    const { error } = await this.supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw new SignInProblem(error.message);
  }

  /**
   * Opens Google in their browser (`open`), and resolves once they are signed
   * in here. Rejects if they do not finish in time, or it is cancelled.
   */
  async signInWithGoogle(open: (url: string) => Promise<void>): Promise<void> {
    this.cancelSignIn();
    const { server, port } = await listenOnFirstFreePort();
    const redirectTo = `http://127.0.0.1:${port}${SIGN_IN_PATH}`;
    const code = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new SignInProblem('Sign-in took too long. Try again.')), SIGN_IN_WAIT_MS);
      this.waiting = { server, timer, reject };
      server.on('request', (request, response) => {
        let url: URL;
        try {
          url = new URL(request.url ?? '/', redirectTo);
        } catch {
          response.writeHead(400).end();
          return;
        }
        if (url.pathname !== SIGN_IN_PATH) {
          response.writeHead(404).end();
          return;
        }
        const got = url.searchParams.get('code');
        const problem = url.searchParams.get('error_description') ?? url.searchParams.get('error');
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(got ? DONE_PAGE : FAILED_PAGE);
        if (got) resolve(got);
        else reject(new SignInProblem(problem ?? 'Google did not sign you in.'));
      });
    });
    try {
      const { data, error } = await this.supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo, skipBrowserRedirect: true },
      });
      if (error || !data.url) throw new SignInProblem(error?.message ?? 'Google sign-in could not start.');
      await open(data.url);
      const { error: exchange } = await this.supabase.auth.exchangeCodeForSession(await code);
      if (exchange) throw new SignInProblem(exchange.message);
    } finally {
      this.stopWaiting();
    }
  }

  cancelSignIn(): void {
    this.waiting?.reject(new SignInProblem('Cancelled.'));
    this.stopWaiting();
  }

  async signOut(): Promise<void> {
    this.cancelSignIn();
    // Signs this computer out only; the phone stays signed in.
    await this.supabase.auth.signOut({ scope: 'local' });
  }

  private stopWaiting(): void {
    const waiting = this.waiting;
    this.waiting = null;
    if (!waiting) return;
    clearTimeout(waiting.timer);
    waiting.server.close();
    waiting.server.closeAllConnections();
  }
}

async function listenOnFirstFreePort(): Promise<{ server: http.Server; port: number }> {
  for (const port of SIGN_IN_PORTS) {
    const server = http.createServer();
    const ok = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (ok) return { server, port };
    server.close();
  }
  throw new SignInProblem('Another app is using the sign-in ports on this computer. Close it and try again.');
}
