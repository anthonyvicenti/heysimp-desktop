/** What Local Mode asks a vision model when she looks at the screen, and how much of the answer she says. */
import type { LocalLlmMessage } from './localLlm';

/** Room for two spoken sentences, so a model that rambles stops early. */
export const LOOK_MAX_TOKENS = 90;
const MAX_SENTENCES = 2;

export function lookMessages(persona: { name: string; personality: string }, image: string): LocalLlmMessage[] {
  return [
    {
      role: 'system',
      content: `You are ${persona.name}. ${persona.personality}\nReact to the user's screen the way you would to a friend beside you, in one or two short spoken sentences, and mention something specific you can read or see. Then stop: no advice, no follow-up question, no markdown.`,
    },
    { role: 'user', content: 'Take a look at my screen and tell me what you notice.', images: [image] },
  ];
}

/** The first two whole sentences, without the marks a voice would stumble on. */
export function lookReply(reply: string): string {
  const clean = reply.replace(/[*`_#]+/g, '').replace(/\s+/g, ' ').replace(/\s[.…]+(?=\s|$)/g, '').trim();
  const sentences = clean.split(/(?<=[.!?…]["”’)]?)\s+(?=[\p{Lu}\d"“¿¡])/u);
  const kept = sentences.slice(0, MAX_SENTENCES);
  // Cut off by the token limit: drop the unfinished one if a whole one is left.
  if (kept.length > 1 && !/[.!?…]["”’)]?$/.test(kept.at(-1) ?? '')) kept.pop();
  return kept.join(' ');
}
