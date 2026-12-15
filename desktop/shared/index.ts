/**
 * The phone app's own code that the desktop runs as it is: the chat core
 * (system 1: her replies, memories, voice, through the Worker and Supabase),
 * the call engine and its turn-taking, and the PC router, relay and hub client
 * (system 2). Bundled into the main process by scripts/build.mjs; none of
 * it touches React Native.
 */
export { createCore, LISTENED_CALL_LABEL, ReplyFailed, WorkerError, type Core, type Character, type Replied, type Replying, type Sentence } from '../../engine/core/index.ts';
export type { ChatMessage } from '../../engine/core/contract/chat.ts';
export { DEFAULT_CHAT_MODEL, modelFor } from '../../engine/core/chatModels.ts';
export { isEmotion } from '../../engine/core/voice/emotion.ts';
export { activeCharacter, addPreset, AVATAR_PATTERN, DEFAULT_AVATAR, speakLine } from '../../engine/core/characters/service.ts';
export { characterListFrom, presetIdOf } from '../../engine/lib/fromCore.ts';
export { CALL_LIMITS, CallEngine } from '../../engine/lib/callEngine.ts';
export { CallRunner, type CallEars, type CallFarSide, type CallRunnerOptions, type CallStage } from '../../engine/lib/callRunner.ts';
export {
  captionOf,
  type CallEffect,
  type CallEvent,
  type CallState,
  newCall,
  QUIET_TIMEOUT_MS,
  READY_TIMEOUT_MS,
  START_TIMEOUT_MS,
  step,
  waitingOnServer,
} from '../../engine/lib/callTurns.ts';
export { judgeBargeIn, theirWords } from '../../engine/lib/bargeIn.ts';
export { toBase64 } from '../../engine/lib/base64.ts';
export { DEFAULT_EMOTION, type Emotion } from '../../engine/lib/voiceProtocol.ts';
export { onlineSessions, pcContext, type PcSend, targetName } from '../../engine/lib/pcRouter.ts';
export {
  isDesktopReplyOff,
  type AgentAsk,
  type AgentEvent,
  type AgentPrefs,
  type AgentSession,
  type AgentTask,
} from '../../engine/lib/agentHub.ts';
export type { HubSnapshot } from '../../engine/lib/agentHubLive.ts';
// What the phone's screens and this computer both run on: one hub connection,
// the requests on their way to their computer, the typed turn, and the news
// from their computer that she tells.
export { EMPTY_HUB_SNAPSHOT, HubSession, type HubSessionState } from '../../engine/lib/hubSession.ts';
export { PcSends, type PcSendsState, type Turn } from '../../engine/lib/pcSends.ts';
export { TextChat, type TextChatState } from '../../engine/lib/textChat.ts';
export { PcNews, type PcNewsState } from '../../engine/lib/pcNews.ts';
export { type ConversationLine, upsertLine } from '../../engine/lib/conversation.ts';
export { wordsFor } from '../../engine/lib/problems.ts';
export * from './prompts.ts';
export { parsePro2dAvatar } from '../../engine/lib/pro2d.ts';
export { type Pro2dSender, pro2dRequests, sendPro2d } from '../../engine/lib/pro2dRequests.ts';
export { PRO2D_TIMEOUT_MS } from '../../engine/lib/pro2dTimeout.ts';
export { AvatarLibrary, replaceRetired, wearers } from '../../engine/lib/avatarLibrary.ts';
export { setAvatar, setExpressionsOff, expressionsOff } from '../../engine/core/characters/service.ts';
export { allowedExpressions, usableExpressions, type ExtraExpression } from '../../engine/core/voice/expressions.ts';
