/**
 * Where the desktop app talks to: the same places as the phone and the
 * website, read from the one file they all share (engine/endpoints.json).
 * All public: the Supabase key is the project's publishable key
 * (row level security guards every row), the one the website ships too.
 * Each can be overridden from the environment for a test setup.
 */
import endpoints from '../../../engine/endpoints.json';

const env = (name: string, fallback: string): string => (process.env[name] ?? '').trim() || fallback;

/** System 1: her replies, voice and spending. */
export const WORKER_URL = env('HEYSIMP_WORKER_URL', endpoints.workerUrl).replace(/\/+$/, '');
/** System 2: the hub that links their computer's AI sessions. */
export const HUB_URL = env('HEYSIMP_HUB_URL', endpoints.hubUrl).replace(/\/+$/, '');
export const SUPABASE_URL = env('HEYSIMP_SUPABASE_URL', endpoints.supabaseUrl).replace(/\/+$/, '');
export const SUPABASE_PUBLISHABLE_KEY = env('HEYSIMP_SUPABASE_KEY', endpoints.supabasePublishableKey);
/** The website, for what is done there (characters, voices, settings). */
export const WEB_URL = env('HEYSIMP_WEB_URL', endpoints.webUrl).replace(/\/+$/, '');
