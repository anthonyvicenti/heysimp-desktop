/**
 * Her, signed in on this computer: one conversation with the phone and the
 * website (system 1, the chat core), and their computer's AI sessions through
 * the hub (system 2), joined the same way as on the phone:
 *
 * - What they say goes to the PC router; when it is work for their computer
 *   it is sent to a session (after a moment to undo), and she is told so with
 *   their message, so she says she is checking with it.
 * - When a session finishes, asks something or sends an update, she says it
 *   first, in her own words (lib/pcRelay.ts), here or in live talk. Only one
 *   of their devices says each (the hub's relay claim).
 *
 * The hub connection, the sends, the typed turn and the news are the phone's
 * own (engine/lib/hubSession.ts, pcSends.ts, textChat.ts, pcNews.ts), run
 * here as they are. What is here is the desktop's: looking at their screen,
 * her voice for a line, the conversation's history, and the view the window
 * is sent.
 *
 * Everything here runs in the main process. The window is told what to show.
 */
import { randomUUID } from 'node:crypto';

import {
  activeCharacter,
  allowedExpressions,
  AvatarLibrary,
  expressionsOff,
  type ExtraExpression,
  usableExpressions,
  addPreset,
  type AgentAsk,
  type AgentSession,
  type Character,
  characterListFrom,
  type ConversationLine,
  type Core,
  createCore,
  DEFAULT_EMOTION,
  EMPTY_HUB_SNAPSHOT,
  type Emotion,
  HubSession,
  type HubSnapshot,
  isDesktopReplyOff,
  onlineSessions,
  pcContext,
  PcNews,
  type PcSend,
  PcSends,
  presetIdOf,
  speakLine,
  targetName,
  TextChat,
  toBase64,
  type Turn,
  upsertLine,
  wordsFor,
  WorkerError,
} from '../../shared/index.ts';
import type { ContextSection } from '../../shared/context.ts';
import { APPROVED_EXTRAS } from '../../../engine/core/contract/avatarMapping.ts';
import { type AvatarDetail, isUploadSlug } from '../../../engine/core/contract/avatars.ts';
import type { ModelView, OverlayView } from '../lib/ipc';
import { desktopCatalog, desktopTuning } from './avatarCatalog';
import { AvatarAssets, starterFolderMatchesRevision, starterFolderRevision } from './avatarAssets';
import { HUB_URL, WORKER_URL } from './config';
import { asksToWatch } from './mind/screenSense';
import { type PcSendView, sendView } from './pcSendView';

export type { PcSendView };

/** A send that could not go stays on screen this long: the window has no way to try it again. */
const SEND_SHOWN_MS = 10_000;
const MAX_LINES = 30;
/** She says news from their computer here only while it is in use: otherwise the phone may. */
const AWAY_SECONDS = 5 * 60;
/** How often the computer is asked how long it has been left alone. */
const ACTIVITY_CHECK_MS = 30_000;
/** What is said when an answer was refused because answering from here is off. */
const REPLY_OFF = "Replying from the desktop is switched off in the app's alert settings.";

export type CompanionView = OverlayView;

export interface Said {
  id: string;
  text: string;
  emotion: Emotion;
  expressions?: ConversationLine['expressions'];
  /** Base64 audio of her voice for it, '' for none. */
  audio: string;
}

export interface CompanionDeps {
  createWorker?: Parameters<typeof createCore>[0]['createWorker'];
  /** This person's sign-in token; null when they are not the one signed in (account.ts `tokenFor`). */
  token: (userId: string) => Promise<string | null>;
  supabase: unknown;
  onView: (view: CompanionView) => void;
  /** A live talk or listen-in keeps the character it started with. */
  inCall?: () => boolean;
  speaking?: () => boolean;
  onCharacterChanged?: () => void;
  /** Her words as she writes them (not final). */
  onWriting: (text: string) => void;
  /** A finished line of hers, with or without her voice. */
  onSaid: (said: Said) => void;
  /** Whether her voice is wanted at all just now. */
  voiceOn: () => boolean;
  /** Seconds since the computer was last used. */
  idleSeconds: () => number;
  /** She is on screen. */
  visible: () => boolean;
  /** Live talk: brings something up at their turn, if it is a good moment. */
  sayInTalk: (note: string, outcome?: (said: boolean) => void) => boolean | null;
  /** A note of hers outside the app (alert style os_toast). */
  notify: (title: string, body: string) => void;
  /** More for her prompt: what she is following (a call she is listening in on, their screen). */
  extraContext: () => readonly ContextSection[];
  /** One picture of the screen they are on, as base64 JPEG; null if it could not be taken. */
  captureScreen: () => Promise<string | null>;
  /** Something to show for a moment ("Looking at your screen…"). */
  notice: (text: string) => void;
  log?: (text: string) => void;
  /** Route a live game/module question to the active module's adviser; '' if not a module question. */
  askModule?: (message: string) => Promise<string>;
  /** A picture of their screen (base64 JPEG) described, on the vision provider (mind/providers.ts); throws when it can't be. */
  see?: (image: string, question: string, account: () => boolean, signal: AbortSignal) => Promise<string>;
  /** Says something unasked in turn with everything else she says (the core's mind/voiceOut.ts). */
  speak?: (note: string, aloud: boolean) => Promise<string | null>;
  /** Whether `app://stage/index.html` embeds `<script id="builtin-character">` for `ayaka`. Defaults to `true`. */
  builtInAvailable?: boolean;
  /** Optional local starter Pro2D folder resolver (`userData/local/starters/<slug>`). */
  starterFolder?: (slug: string) => string | null;
}

/** They asked her in chat to look at their screen (handled by pointing them to the 👀 button, never by capturing). */
export function asksToLook(message: string): boolean {
  return (
    /\b(look|looking|check|see|glance|peek)\b[^.?!]{0,30}\b(my|the|this|at)\s+(screen|monitor|display)\b/i.test(message) ||
    /\bwhat('?s| is) on (my|the) screen\b/i.test(message) ||
    /\b(can|could|do) you see (this|that|my screen|what i'?m)\b/i.test(message) ||
    /\bwhat am i looking at\b/i.test(message)
  );
}

/** One message of the conversation, for the overlay's history. */
export interface HistoryLine {
  id: string;
  who: 'you' | 'her';
  text: string;
  /** ISO time. */
  at: string;
  /** Said on a call (live talk) rather than typed. */
  call: boolean;
}

/** Messages per page of history. */
export const HISTORY_PAGE = 30;

export class Companion {
  core: Core | null = null;
  private userId = '';
  readonly avatars: AvatarAssets;
  private character: Pick<Character, 'id' | 'name' | 'voice' | 'personality' | 'speakingStyle'> | null = null;
  private model: string | null = null;
  private asset?: ModelView;
  private worn = '';
  private blocked: string[] | null = null;
  private loaded: ExtraExpression[] = [];
  private library: AvatarLibrary | null = null;
  private refreshNumber = 0;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private deferred?: ReturnType<typeof setTimeout>;
  private changing = false;
  private hub: HubSession | null = null;
  private unfollowHub: (() => void) | null = null;
  private activityTimer: NodeJS.Timeout | null = null;
  private readonly chat: TextChat;
  private readonly sends: PcSends;
  private readonly news: PcNews;
  /** The sends the window was last told of. */
  private shownSends: readonly PcSend[] = [];
  private lines: ConversationLine[] = [];
  /** A reply, or her voice for it, is under way. */
  private replying = false;
  private error = '';
  /** They stopped the reply being written: nothing about it is an error. */
  private hushed = false;
  /** Asks put away here, kept from one sign-in to the next. */
  private dismissedAsks: ReadonlySet<string> = new Set<string>();
  private readonly device = `desktop-${randomUUID().slice(0, 8)}`;
  private generation = 0;
  private sessionAbort = new AbortController();

  constructor(private readonly deps: CompanionDeps) {
    this.avatars = new AvatarAssets(undefined, {
      builtInAvailable: deps.builtInAvailable,
      log: deps.log,
    });
    this.chat = new TextChat({
      core: () => {
        if (!this.core) throw new WorkerError('unauthorized', 'not signed in');
        return this.core;
      },
      characterId: () => this.characterId ?? '',
      expressions: () => this.expressions,
      upsert: (line) => this.noteLine(line),
      // Her words as she writes them go to the window; the conversation gets the finished line.
      grow: (line) => this.deps.onWriting(line.text),
      remove: (id) => this.forgetLine(id),
      context: () => this.context(),
      onUserMessage: (message, turn) => this.noteFor(message, turn),
      answered: (turn) => this.answered(turn),
      failed: (failure) => (this.hushed ? null : problemWords(failure)),
      notice: (text) => this.deps.notice(text),
      log: deps.log,
    });
    this.sends = new PcSends({
      hub: () => this.hub,
      router: () => this.core?.worker ?? null,
      lines: () => this.lines,
      notSentShownMs: SEND_SHOWN_MS,
    });
    this.sends.subscribe(() => {
      // The time its chips are drawn for moves on too, which the window shows nothing of.
      const { sends } = this.sends.getState();
      if (sends === this.shownSends) return;
      this.shownSends = sends;
      this.push();
    });
    this.news = new PcNews({
      hub: () => this.hub,
      device: this.device,
      surface: 'desktop',
      where: () => {
        if (!this.core) return null;
        if (this.deps.sayInTalk('') !== null) return 'call';
        // Away from the computer, or her hidden: the phone may say it instead.
        return this.busy || !this.deps.visible() || this.deps.idleSeconds() > AWAY_SECONDS ? null : 'chat';
      },
      sayInCall: (note, outcome) => this.deps.sayInTalk(note, outcome) === true,
      say: (note, style) => {
        const aloud = style === 'speak';
        return this.deps.speak ? this.deps.speak(note, aloud) : this.speakUpdate(note, aloud);
      },
      notify: (words) => this.deps.notify(this.character?.name ?? 'HeySimp', words),
    });
  }

  get owner(): string { return this.userId; }

  get signedIn(): boolean {
    return this.core !== null;
  }

  get switching(): boolean {
    return this.changing;
  }

  get busy(): boolean {
    return this.replying || this.changing;
  }

  get characterId(): string | null {
    return this.character?.id ?? null;
  }

  /**
   * The conversation, as the phone shows it: up to `limit` messages before
   * `before` (a message id), or the latest, oldest first.
   */
  async history(before?: string, limit = HISTORY_PAGE): Promise<HistoryLine[]> {
    const core = this.core;
    const characterId = this.characterId;
    if (!core || !characterId) return [];
    const messages = await core.store.recentMessages(characterId, limit, before);
    if (core !== this.core || characterId !== this.characterId) return [];
    return messages
      .filter((m) => m.content.trim() !== '')
      .map((m) => ({
        id: m.id,
        who: m.role === 'user' ? 'you' : 'her',
        text: m.content,
        at: m.createdAt.toISOString(),
        call: m.channel === 'call',
      }));
  }

  editedCharacter(row: Character): void {
    if (!this.character || this.userId !== row.userId || row.id !== this.character.id) return;
    this.character = {
      id: row.id,
      name: row.name,
      voice: row.voice,
      personality: row.personality,
      speakingStyle: row.speakingStyle,
    };
    this.push();
  }

  get characterName(): string {
    return this.character?.name ?? '';
  }

  get characterPersona(): { name: string; personality?: string; speakingStyle?: string } | null {
    if (!this.character) return null;
    return {
      name: this.character.name,
      ...(this.character.personality ? { personality: this.character.personality } : {}),
      ...(this.character.speakingStyle ? { speakingStyle: this.character.speakingStyle } : {}),
    };
  }

  get voice(): string {
    return this.character?.voice ?? '';
  }

  async start(userId: string): Promise<void> {
    if (this.core && this.userId === userId) return;
    if (this.userId && this.userId !== userId) this.dismissedAsks = new Set();
    this.stop();
    const generation = ++this.generation;
    this.sessionAbort = new AbortController();
    this.userId = userId;
    this.core = createCore({
      createWorker: this.deps.createWorker,
      supabase: this.deps.supabase as never,
      userId,
      workerUrl: WORKER_URL,
      fetch: (input, init) => fetch(input, init),
      // Their own token and nobody else's: this core outlives a sign-out by
      // as long as anything it started takes (a call's notes, a reply).
      getToken: () => this.deps.token(userId),
      timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
    await this.chooseCharacter();
    if (generation !== this.generation) return;
    this.startHub(userId);
    this.refreshTimer = setInterval(() => {
      if (this.deps.visible()) void this.refreshModel();
    }, 60_000);
    this.push();
  }

  get models(): AvatarLibrary | null {
    if (!this.core) return null;
    return this.library ??= new AvatarLibrary(this.core.worker);
  }

  get expressions(): ExtraExpression[] {
    return this.blocked ? allowedExpressions(this.loaded, this.blocked) : [];
  }

  /** Never tell the LLM a name, label or tone supplied by an uploaded rig. */
  drawn(model: unknown, revision: unknown, list: unknown): void {
    if (!this.character || model !== this.model || revision !== (this.asset?.mappingRevision ?? 0)) return;
    const choices = usableExpressions(list);
    this.loaded = this.asset?.packaged
      ? Object.entries(APPROVED_EXTRAS).filter(([id]) => choices.some((c) => c.id === id)).map(([id, label]) => ({ id, label }))
      : choices;
  }

  private selectModel(core: Core, slug: string, entry?: AvatarDetail, tuning?: ModelView['tuning']): void {
    const library = this.models!;
    const starterDir = (!entry || entry.source === 'builtin' || entry.source === 'starter')
      ? (this.deps.starterFolder?.(slug) ?? null)
      : null;
    const useLocalStarter = Boolean(starterDir && starterFolderMatchesRevision(starterDir, entry?.revision));
    const localRevision = useLocalStarter ? starterFolderRevision(starterDir!) : null;
    const asset = entry ? {
      format: entry.format,
      revision: useLocalStarter && (!entry.revision || entry.revision === 'bundled') && localRevision
        ? localRevision
        : entry.revision,
      packaged: entry.source === 'uploaded',
      mappingRevision: entry.mappingRevision,
      mapping: entry.mapping ?? null,
      tuning,
    } : useLocalStarter ? {
      format: 'pro2d' as const,
      revision: localRevision ?? `local-starter-${slug}`,
      packaged: false,
      mappingRevision: 0,
      mapping: null,
      tuning,
    } : undefined;
    if (this.worn !== slug || this.asset?.revision !== asset?.revision || (useLocalStarter && !this.model)) {
      this.model = entry?.source === 'uploaded'
        ? this.avatars.selectUpload(entry, (model, signal) => library.access(model, signal))
        : useLocalStarter
          ? this.avatars.selectLocalFolder(starterDir!)
          : this.avatars.select(core.worker, slug, entry);
      this.loaded = [];
    } else if (asset?.mappingRevision !== this.asset?.mappingRevision) {
      this.loaded = [];
    }
    this.worn = slug;
    this.asset = asset;
  }

  /** An explicit local pick already has a validated preview. Install it without another catalog round trip. */
  applied(character: Character, detail: AvatarDetail, tuning?: ModelView['tuning']): void {
    const core = this.core;
    if (!core || character.id !== this.characterId || detail.slug !== character.avatar) return;
    if (this.busy || this.deps.inCall?.() || this.deps.speaking?.()) {
      void this.refreshModel();
      return;
    }
    ++this.refreshNumber;
    this.selectModel(core, character.avatar, detail, tuning);
    this.push();
  }

  /** A refresh changes only appearance, never the conversation or the PC session. */
  async refreshModel(): Promise<void> {
    const core = this.core;
    const library = this.models;
    const id = this.characterId;
    if (!core || !library || !id || this.changing) return;
    const number = ++this.refreshNumber;
    const current = () => this.core === core && number === this.refreshNumber && id === this.characterId;
    const defer = () => {
      if (!this.busy && !this.deps.inCall?.() && !this.deps.speaking?.()) return false;
      clearTimeout(this.deferred);
      this.deferred = setTimeout(() => { if (current()) void this.refreshModel(); }, 1000);
      return true;
    };
    if (defer()) return;
    try {
      const [character, catalog, blocked] = await Promise.all([
        core.store.getCharacter(id), desktopCatalog(core, library, this.sessionAbort.signal), expressionsOff(core.store, id),
      ]);
      if (!current() || !character) return;
      const slug = character.avatar;
      const entry = catalog.models.find((m) => m.slug === slug);
      const unchanged = this.worn === slug && this.asset && entry &&
        this.asset.revision === entry.revision && this.asset.mappingRevision === entry.mappingRevision;
      const detail = entry?.source !== 'uploaded' ? entry :
        unchanged ? { ...entry, mapping: this.asset?.mapping } :
          await library.detail(slug, AbortSignal.any([this.sessionAbort.signal, AbortSignal.timeout(20_000)]))
            .catch(() => ({ ...entry, mapping: null }));
      const tuning = await desktopTuning(core, detail, this.sessionAbort.signal);
      if (!current() || defer()) return;
      this.blocked = blocked;
      this.selectModel(core, slug, detail, tuning);
      this.push();
    } catch {
      // Keep a working face through an outage. A later foreground or timer retries.
    }
  }

  /** Use the phone's list, including unclaimed presets and excluding archived ones. */
  async characterChoices(): Promise<{ id: string; name: string }[]> {
    const core = this.core;
    if (!core) return [];
    const { store } = core;
    const [listed, archived] = await Promise.all([store.listCharacters(), store.listCharacters({ archived: true })]);
    if (core !== this.core) return [];
    return characterListFrom(listed, archived).characters.map(({ id, name }) => ({ id, name }));
  }

  /** On sign-in read the profile. A menu pick must be saved before changing anything on screen. */
  async chooseCharacter(id?: string): Promise<void> {
    const core = this.core;
    if (!core || this.changing) return;
    if (this.deps.inCall?.()) return this.deps.notice('End live talk and listen-in before switching characters.');
    if (this.replying) return this.deps.notice('Wait for this reply to finish before switching characters.');
    ++this.refreshNumber;
    this.changing = true;
    this.error = '';
    this.push();
    try {
      const { store } = core;
      const preset = id && presetIdOf(id);
      const next = id === undefined ? await activeCharacter(store)
        : preset ? await addPreset(store, preset) : await store.getCharacter(id);
      if (core !== this.core) return;
      if (!next) throw new Error('Character unavailable');
      if (id !== undefined) {
        const saved = await store.updateProfile({ activeCharacterId: next.id });
        if (core !== this.core) return;
        if (saved.activeCharacterId !== next.id) throw new Error('Selection was not saved');
      }
      const library = this.models!;
      const signal = AbortSignal.any([this.sessionAbort.signal, AbortSignal.timeout(20_000)]);
      const [detail, blocked] = await Promise.all([
        isUploadSlug(next.avatar)
          ? library.detail(next.avatar, signal).catch(async () => {
            const catalog = await desktopCatalog(core, library, signal).catch(() => library.getState());
            const found = catalog.models.find((item) => item.slug === next.avatar);
            return found ? { ...found, mapping: null } : undefined;
          })
          : (core.worker.avatars && next.avatar !== 'ayaka'
            ? desktopCatalog(core, library, signal).catch(() => library.getState())
            : Promise.resolve(library.getState())).then((catalog) => catalog.models.find((m) => m.slug === next.avatar)),
        expressionsOff(store, next.id).catch(() => null),
      ]);
      const tuning = await desktopTuning(core, detail, signal);
      if (core !== this.core) return;
      const switchedCharacter = Boolean(this.character && this.character.id !== next.id);
      if (switchedCharacter) {
        // The conversation changes, but the account, hub and pending PC work stay put.
        this.sessionAbort.abort();
        this.sessionAbort = new AbortController();
        this.chat.stop();
        this.lines = [];
      }
      this.blocked = blocked;
      this.selectModel(core, next.avatar, detail, tuning);
      this.character = {
        id: next.id,
        name: next.name,
        voice: next.voice,
        personality: next.personality,
        speakingStyle: next.speakingStyle,
      };
      if (switchedCharacter) {
        this.deps.onCharacterChanged?.();
      }
    } catch (failure) {
      if (core !== this.core) return;
      if (id !== undefined) this.deps.notice("Couldn't switch characters. Check your connection and try again.");
      else this.error = failure instanceof WorkerError && failure.kind === 'not_invited'
        ? 'Not invited: ask whoever sent you the app to add your address.'
        : "Couldn't load your character. Check your connection.";
    } finally {
      if (core === this.core) {
        this.changing = false;
        this.push();
        this.tick();
      }
    }
  }

  stop(): void {
    this.generation += 1;
    this.sessionAbort.abort();
    this.sessionAbort = new AbortController();
    this.chat.stop();
    this.news.stop();
    this.sends.stop();
    if (this.activityTimer) clearInterval(this.activityTimer);
    this.activityTimer = null;
    this.unfollowHub?.();
    this.unfollowHub = null;
    if (this.hub) {
      this.dismissedAsks = this.hub.getState().dismissedAskIds;
      this.hub.stop();
    }
    this.hub = null;
    ++this.refreshNumber;
    clearInterval(this.refreshTimer);
    clearTimeout(this.deferred);
    this.library?.dispose();
    this.library = null;
    this.asset = undefined;
    this.loaded = [];
    this.blocked = null;
    this.worn = '';
    this.core = null;
    this.character = null;
    this.avatars.clear();
    this.model = null;
    this.changing = false;
    this.lines = [];
    if (this.busy) this.deps.onWriting('');
    this.replying = false;
    this.error = '';
    this.push();
  }

  /** What she is shown besides the conversation: her note about their computer, then what she is following. */
  context(): ContextSection[] {
    const hub = this.hub?.getState();
    const { sessions, tasks, notes } = hub?.snapshot ?? EMPTY_HUB_SNAPSHOT;
    return [
      ...pcContext({ connected: hub?.connected ?? false, sessions, tasks, ...(notes ? { notes } : {}) }),
      ...this.deps.extraContext(),
    ];
  }

  /**
   * Everything to tell her with their message: whether it went to their
   * computer (the router), a pointer to the 👀 look button if they asked her
   * to look at or watch their screen in chat (never capturing from chat), or a
   * module adviser answer. `turn` is this sending of it, as typed chat or the
   * call made it.
   */
  noteFor(message: string, turn: Turn): Promise<string> {
    const routed = this.route(message, turn);
    const screenAsked = asksToLook(message) || asksToWatch(message);
    const alreadyWatching = this.deps.extraContext().some((section) => section.name === 'screen');
    const screenNote =
      screenAsked && !alreadyWatching
        ? '[Their screen] They asked you to look at or watch their screen in chat, which never captures the screen. Tell them briefly to click the 👀 look button to take a screenshot or start continuous watching.'
        : '';
    const moduleNote = !screenAsked && this.deps.askModule ? this.deps.askModule(message) : Promise.resolve('');
    return Promise.all([routed, screenNote, moduleNote]).then((notes) => notes.filter(Boolean).join('\n\n'));
  }

  /** Takes one picture of their screen (from the 👀 button or shortcut) and has it described; '' when it could not be. */
  async look(question: string): Promise<string> {
    const owner = this.core;
    const worker = owner?.worker;
    if (!owner || !worker) return '';
    const sameAccount = () => this.core === owner;
    const signal = this.sessionAbort.signal;
    const see =
      this.deps.see ??
      ((image: string, q: string, account: () => boolean, sig: AbortSignal) => {
        if (sig.aborted || !account()) return Promise.reject(new Error('account changed'));
        return worker.look({ image, ...(q ? { question: q.slice(0, 1000) } : {}) });
      });
    this.deps.notice('👀 Looking at your screen…');
    const image = await this.deps.captureScreen().catch(() => null);
    if (signal.aborted || !sameAccount()) return '';
    if (!image) {
      this.deps.notice("Couldn't take a picture of your screen.");
      return "[Their screen] They clicked the 👀 look button, but the picture couldn't be taken. Say so briefly.";
    }
    try {
      const description = await see(image, question, sameAccount, signal);
      if (signal.aborted || !sameAccount()) return '';
      return `[Their screen] They clicked the 👀 look button, so the app took one picture of their screen just now. What is on it:\n${description}\nAnswer them about it in your own words, as if you saw it yourself.`;
    } catch {
      if (signal.aborted || !sameAccount()) return '';
      this.deps.notice("Couldn't look at your screen just now.");
      return "[Their screen] They clicked the 👀 look button, but it couldn't be looked at just now. Say so briefly.";
    }
  }

  /** The 👀 button or shortcut: she looks, and says what she sees. */
  async lookNow(): Promise<void> {
    if (!this.core || this.busy) return;
    const note = await this.look('');
    if (note) await this.speakUpdate(note, true);
  }

  /** Has her say something to them now, about a note (listen-in). Her words, or null if she could not. */
  sayAside(note: string, aloud = true, signal?: AbortSignal): Promise<string | null> {
    return this.speakUpdate(note, aloud, signal);
  }

  /** Display and optionally speak a Focus Mode reply or module callout in her main speech bubble & real voice. */
  async speakFocusReply(
    text: string,
    emotion: Emotion = DEFAULT_EMOTION,
    opts?: { aloud?: boolean; skipIfSpeaking?: boolean },
  ): Promise<boolean> {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!clean || !this.core || !this.characterId) return false;
    if (opts?.skipIfSpeaking && (this.busy || this.deps.speaking?.())) return false;
    const generation = this.generation;
    const signal = this.sessionAbort.signal;
    const wantAudio = (opts?.aloud ?? true) && this.deps.voiceOn();
    let audio = '';
    if (wantAudio && this.voice) {
      try {
        const clip = await speakLine(this.core.worker, this.voice, clean, { feature: 'voice', emotion, signal });
        if (signal.aborted || generation !== this.generation) return false;
        if (this.deps.voiceOn()) audio = toBase64(clip.audio);
      } catch {
        audio = '';
      }
    }
    if (signal.aborted || generation !== this.generation) return false;
    if (opts?.skipIfSpeaking && this.deps.speaking?.()) return false;
    this.deps.onSaid({ id: `focus-${Date.now().toString(36)}`, text: clean, emotion, audio });
    return true;
  }

  /** Speak a short live module callout verbatim in her real voice (no extra LLM roundtrip). */
  async speakModuleLine(text: string, emotion: Emotion = DEFAULT_EMOTION): Promise<boolean> {
    return this.speakFocusReply(text, emotion, { aloud: true, skipIfSpeaking: true });
  }

  /**
   * A line of the conversation, for what the PC router is shown. A line of
   * live talk is given again under the same id as it grows (theirs as they
   * speak, hers a sentence at a time): it takes the place of what it was.
   */
  noteLine(line: ConversationLine): void {
    this.lines = upsertLine(this.lines, line, MAX_LINES);
  }

  /** A line that never went after all (a failed message, a half-said sentence she spoke over). */
  forgetLine(id: string): void {
    this.lines = this.lines.filter((line) => line.id !== id);
  }

  // --- talking to her -----------------------------------------------------------------------

  async say(text: string): Promise<void> {
    if (!text.trim() || !this.core || !this.characterId || this.busy) return;
    const generation = this.generation;
    this.replying = true;
    this.error = '';
    this.hushed = false;
    this.push();
    try {
      const hers = await this.chat.send(text);
      if (generation !== this.generation) return;
      if (hers) {
        const said = await this.prepareLine(hers, this.deps.voiceOn());
        if (said && !this.hushed && generation === this.generation) this.deps.onSaid(said);
      } else if (!this.hushed) {
        this.deps.onWriting('');
        this.error = this.chat.getState().error ?? '';
      }
    } finally {
      if (generation === this.generation) {
        this.replying = false;
        this.push();
        this.tick();
      }
    }
  }

  /** Stop a reply being written. */
  hush(): void {
    this.hushed = true;
    this.chat.hush();
  }

  /** Prepare a caption and its optional audio without publishing either. */
  private async prepareLine(line: ConversationLine, aloud: boolean, signal = this.sessionAbort.signal): Promise<Said | null> {
    if (signal.aborted) return null;
    const generation = this.generation;
    const text = line.text.trim();
    const emotion = line.emotion ?? DEFAULT_EMOTION;
    let audio = '';
    if (aloud && this.core && this.voice) {
      try {
        const clip = await speakLine(this.core.worker, this.voice, text, { feature: 'voice', emotion, signal });
        if (!signal.aborted) audio = toBase64(clip.audio);
      } catch {
        audio = ''; // Her words are up in writing.
      }
    }
    if (generation !== this.generation || signal.aborted) return null;
    return { id: line.id, text, emotion, audio, ...(line.expressions?.length ? { expressions: line.expressions } : {}) };
  }

  // --- the PC router -------------------------------------------------------------------------

  /**
   * Is this work for their computer? Resolves with a note for her prompt
   * ('' when it stays chat) once decided, or '' after ROUTE_WAIT_MS. Which
   * request it is, is said by its turn and not by its words (the phone's
   * lib/pcSends.ts).
   */
  route(message: string, turn: Turn): Promise<string> {
    return this.sends.route(message, turn);
  }

  /**
   * A turn of theirs has its answer: her reply to it was written, or heard in
   * a call. This window has no Retry: one that could not be sent is tried
   * again, under its id, when the message that got no reply is sent again as
   * it was, or what they said is said again before she answers. Asked for
   * afresh after her reply, it is a new request.
   */
  answered(turn: Turn): void {
    this.sends.answered(turn);
  }

  undoSend(id: string): void {
    const send = this.sends.getState().sends.find((s) => s.id === id);
    if (send?.phase === 'waiting') this.sends.undo(id);
  }

  // --- the hub -----------------------------------------------------------------------------------

  private startHub(userId: string): void {
    const hub = new HubSession({
      baseUrl: HUB_URL,
      screen: 'desktop',
      getToken: () => this.deps.token(userId),
      fetchImpl: (input, init) => fetch(input, init),
      initial: { dismissedAskIds: this.dismissedAsks },
    });
    this.hub = hub;
    this.unfollowHub = hub.subscribe(() => {
      this.sends.hubChanged();
      this.push();
      this.tick();
    });
    hub.start();
    // The hub holds the phone's pushes back while this computer is in use, so
    // it is told how long it has been left alone. Coming back to it may also
    // be the moment for news that waited.
    hub.reportActivity(this.deps.idleSeconds());
    this.activityTimer = setInterval(() => {
      hub.reportActivity(this.deps.idleSeconds());
      this.tick();
    }, ACTIVITY_CHECK_MS);
  }

  async answerAsk(askId: string, answer: string): Promise<void> {
    const hub = this.hub;
    if (!hub) return;
    try {
      await hub.replyAsk(askId, answer, 'desktop');
    } catch (failure) {
      // Switched off in their settings is nothing to try again.
      this.error = isDesktopReplyOff(failure) ? REPLY_OFF : "Couldn't send your answer. Try again.";
    }
    this.push();
  }

  dismissAsk(askId: string): void {
    this.hub?.dismissAsk(askId);
    this.push();
  }

  // --- news from their computer, in her words --------------------------------------------------

  /** Say the next piece of news, if now is the moment. Called whenever anything changes. */
  tick(): void {
    this.news.tick();
  }

  /** She says something first, about a note. Her words, or null if she could not just now. */
  private async speakUpdate(note: string, aloud: boolean, watch?: AbortSignal): Promise<string | null> {
    if (!this.core || !this.characterId || this.busy || watch?.aborted) return null;
    const generation = this.generation;
    const signal = watch ? AbortSignal.any([watch, this.sessionAbort.signal]) : this.sessionAbort.signal;
    const clear = () => {
      if (generation === this.generation) this.deps.onWriting('');
    };
    signal.addEventListener('abort', clear, { once: true });
    this.replying = true;
    this.push();
    try {
      const hers = await this.chat.speakUpdate(note, signal, async (line) => {
        const said = await this.prepareLine(line, aloud && this.deps.voiceOn(), signal);
        if (!said) return null;
        return () => {
          signal.removeEventListener('abort', clear);
          this.deps.onSaid(said);
        };
      });
      if (!hers && !signal.aborted) clear();
      return hers?.text.trim() ?? null;
    } finally {
      signal.removeEventListener('abort', clear);
      if (generation === this.generation) {
        this.replying = false;
        this.push();
      }
    }
  }

  // --- what the window shows ----------------------------------------------------------------------

  push(): void {
    const hub = this.hub?.getState();
    const snapshot = hub?.snapshot ?? EMPTY_HUB_SNAPSHOT;
    const dismissed = hub?.dismissedAskIds ?? this.dismissedAsks;
    const online = new Set(onlineSessions(snapshot.sessions).map((s) => s.session_id));
    const sessions = [...snapshot.sessions]
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 12)
      .map((s: AgentSession) => ({ id: s.session_id, name: targetName(s), state: s.state, online: online.has(s.session_id) }));
    const ask = snapshot.asks.find((a: AgentAsk) => a.status === 'waiting' && !dismissed.has(a.ask_id));
    const asker = ask ? snapshot.sessions.find((s) => s.session_id === ask.session_id) : undefined;
    this.deps.onView({
      signedIn: this.core !== null,
      name: '',
      character: this.character?.name ?? '',
      characterId: this.characterId,
      model: this.model,
      ...(this.asset ? { asset: this.asset } : {}),
      switching: this.changing,
      busy: this.busy,
      sessions,
      ask: ask
        ? { id: ask.ask_id, who: asker ? targetName(asker) : ask.agent, question: ask.question, choices: ask.choices }
        : null,
      sends: this.sends.getState().sends.map((send) => sendView(send, snapshot.tasks)),
      noticed: latestNote(snapshot.notes),
      error: this.error,
    });
  }
}

function latestNote(notes: HubSnapshot['notes']): string {
  const last = notes?.[notes.length - 1];
  if (!last || Date.now() - last.created_at > 30 * 60_000) return '';
  return `${last.source || 'Your computer'} noticed: ${last.text}`.slice(0, 300);
}

function problemWords(failure: unknown): string {
  const fallback = failure instanceof Error && failure.message ? failure.message : 'Something went wrong. Try again.';
  return wordsFor(failure, fallback);
}
