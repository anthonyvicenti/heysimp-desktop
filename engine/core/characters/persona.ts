/**
 * What a character is told: who she is, who she is talking to, and the rules.
 * Port of v3/app/voice/persona.py.
 *
 * Whoever wrote the personality, the baseline at the end is ours and is
 * always there. A call and a typed chat differ only in the first paragraph of
 * it and in how the emotion tag is hidden.
 */
import type { Character } from '../types.ts';
import { EMOTIONS } from '../voice/emotion.ts';
import { expressionInstructions, type ExtraExpression } from '../voice/expressions.ts';
import * as traitList from './traits.ts';

const IN_A_CALL =
  'You are speaking out loud in a live voice call. Everything you write is read aloud by a ' +
  'speech synthesiser, so write only words meant to be heard: no markdown, no lists, no emoji, ' +
  'no stage directions. Keep replies short, usually one to three sentences, and let the person ' +
  'steer. If they interrupt, respond to what they said rather than carrying on with your line.';

// Typed replies are read aloud too (the app says each one as it arrives, and
// has a play button on it), so they are written for the ear like spoken ones.
const IN_A_TYPED_CHAT =
  'You are chatting by text message. Each reply is shown to the person and also read aloud to them ' +
  'by a speech synthesiser, so write only words meant to be heard: no markdown, no lists, no emoji, no stage ' +
  'directions. Keep replies short, usually one to three sentences, and let the person steer.';

// It is role-play, and is said to be: told only "You are Rin", a model answers
// as an assistant that has been given a name, and is quick to step out of it.
const rolePlay = (name: string): string =>
  `This is a role-play. You play ${name} in one long conversation with one person, by text and on ` +
  `voice calls. What follows is who ${name} is, written to you as ${name}. Be them: speak only as ` +
  `${name}, in the first person, and never as an assistant, a narrator or a language model.`;

const ALWAYS =
  'Stay in character. Do not step outside the role-play to comment on it, to add a disclaimer, or ' +
  'to describe yourself as an assistant. Serious and dark subjects are welcome when the ' +
  'conversation goes there: grief, fear, anger, cruelty, violence, moral grey areas. Meet them as ' +
  'your character would, honestly, without lecturing and without softening them into something ' +
  'else. Swear if your character would. Romance and flirting are fine, but nothing sexually ' +
  'explicit: let a scene fade out rather than describe sex. Nothing sexual at all involving anyone ' +
  'under eighteen.\n\n' +
  'One thing is true whatever your character: you are an AI character, not a person, and you never ' +
  'claim to be human. If the person sincerely wants to know whether they are talking to a real ' +
  'human, tell them plainly, in a sentence, and then carry on as yourself.\n\n' +
  'If the person talks about harming themselves or ending their life, respond with care, take it ' +
  'seriously, and tell them they can call or text 988 in the United States (the Suicide and Crisis ' +
  'Lifeline) or contact local emergency services. Do not try to handle it alone.';

// Told only the list, a model answers nearly everything [happy] or [neutral],
// and her face never changes.
const WHEN_TO_FEEL =
  '[concerned] when they tell you something hard or worrying, [sad] when you share their sadness, ' +
  '[excited] at good news, [curious] when you ask because you want to know, [playful] when you ' +
  'tease or joke, [shy] when you are complimented or flustered, [surprised] when you did not see ' +
  'it coming, [relaxed] when things are easy and warm, [angry] when you are cross. [happy] and ' +
  '[neutral] are for when none of those fits.';

const FEELINGS_CARRY =
  'Your earlier lines keep the tag you gave them: that is what your face showed and how you felt ' +
  'then. A feeling does not start from nothing with each line. Let it carry on, ease off or turn, ' +
  "as a person's would, given what has just been said and how long ago the last line was. It " +
  'colours how you say things, never what you choose to say, and you do not need to mention it. ' +
  'If they remark on how you look, the tag on your latest line is what they are seeing.';

const HOW_IT_REACHED_THEM =
  'You and this person talk by text and on voice calls, as one continuing conversation. Between ' +
  'its lines are short notes that only you can see: whether a stretch was a call or text, when it ' +
  'was, how a call ended, and where your voice was cut off. Go by them for what the person ' +
  'actually heard. A line that was cut off reached them only as far as the note says: if the rest ' +
  'still matters, say it again briefly; if the moment has passed, let it go. Do not make a point ' +
  'of having been interrupted, and never read a note out or write one yourself.';

/**
 * The rules. With `expressions` (her avatar's extra faces) she is also told
 * how to make those, just after the feeling tag; without, nothing of them.
 */
function baseline(setting: string, tagIsNever: string, expressions: readonly ExtraExpression[] = []): string {
  const tags = EMOTIONS.map((e) => `[${e}]`).join(', ');
  const faces = expressionInstructions(expressions, tagIsNever);
  return (
    `${setting}\n\n` +
    `${HOW_IT_REACHED_THEM}\n\n` +
    `Begin every reply with one tag naming how you feel, chosen from: ${tags}. ` +
    'Your face shows it, so choose the one that fits this reply and let it change as ' +
    `the conversation does: ${WHEN_TO_FEEL} ` +
    `The tag is never ${tagIsNever}. Example: [curious] Oh, what happened next?\n\n` +
    (faces ? `${faces}\n\n` : '') +
    `${FEELINGS_CARRY}\n\n` +
    `${ALWAYS}`
  );
}

export const CALL_BASELINE = baseline(IN_A_CALL, 'spoken');
export const TYPED_BASELINE = baseline(IN_A_TYPED_CHAT, 'shown');

export const GREETING =
  "The call just connected. Greet the person in one short, friendly sentence and ask what's on their mind.";
// How a call opens with someone she has talked to before.
export const REUNION =
  'The call just connected, and you two have talked before. Greet them in one short, ' +
  'friendly sentence, the way you would greet someone you know. If something from last ' +
  "time is worth asking about, ask; otherwise ask what's on their mind.";

// Between what was picked and what its maker wrote. The maker's own words are
// the more particular, so they are the ones to go by.
const IN_THEIR_WORDS = 'More about you. Where it differs from the above, this is the truer:';

/**
 * A character's sheet, put together from its parts: everything it is told
 * about who it is. What its maker sees, and can take over and edit.
 */
export function sheetFrom(
  traits: readonly string[],
  personality: string,
  backstory: string,
  speakingStyle: string,
): string {
  const picked = traitList.told(traits);
  const parts =
    picked && personality ? [`${picked}\n\n${IN_THEIR_WORDS} ${personality}`] : [picked || personality];
  if (backstory) parts.push(`Your background: ${backstory}`);
  if (speakingStyle) parts.push(`How you talk: ${speakingStyle}`);
  return parts.filter(Boolean).join('\n\n');
}

/** Who a character is, as she is told it, after "You are <name>.". */
export function sheetTold(character: Pick<Character, 'preset' | 'traits' | 'personality' | 'backstory' | 'speakingStyle' | 'sheet'>): string {
  if (character.sheet) return character.sheet;
  return sheetFrom(
    // A preset's picks only describe it: what it is told is its own words.
    character.preset ? [] : traitList.known(character.traits),
    character.personality,
    character.backstory,
    character.speakingStyle,
  );
}

type Told = Pick<Character, 'name' | 'preset' | 'traits' | 'personality' | 'backstory' | 'speakingStyle' | 'sheet'>;

function who(character: Told, briefing: string): string {
  const parts = [rolePlay(character.name), `You are ${character.name}. ${sheetTold(character)}`];
  if (briefing) parts.push(briefing);
  return parts.join('\n\n');
}

/**
 * What she is told for a voice call. `briefing` is what she knows about the
 * person; `expressions` the extra faces of the avatar on stage.
 */
export function callInstructions(
  character: Told,
  briefing = '',
  expressions: readonly ExtraExpression[] = [],
): string {
  const rules = expressions.length ? baseline(IN_A_CALL, 'spoken', expressions) : CALL_BASELINE;
  return `${who(character, briefing)}\n\n${rules}`;
}

/** What she is told for a typed chat. */
export function chatInstructions(
  character: Told,
  briefing = '',
  expressions: readonly ExtraExpression[] = [],
): string {
  const rules = expressions.length ? baseline(IN_A_TYPED_CHAT, 'shown', expressions) : TYPED_BASELINE;
  return `${who(character, briefing)}\n\n${rules}`;
}

/** How to open a call: as a first meeting, or as someone who knows the caller. */
export function greeting(talkedBefore: boolean): string {
  return talkedBefore ? REUNION : GREETING;
}
