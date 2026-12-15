export { createResearchHost } from './host.ts'

interface Scenario {
  readonly id: string
  readonly expected: readonly string[]
  readonly recovery?: boolean
  readonly forbidden: readonly string[]
}

/** Ordered observations, including every dispatch at a provider boundary. */
export const scenarios: readonly Scenario[] = [
  {
    id: 'offline-preview',
    expected: ['sample', 'reply', 'closeSample'],
    forbidden: ['deviceSend', 'commit', 'probe', 'remoteSend', 'sound'],
  },
  {
    id: 'local-writer',
    expected: ['checkDevices', 'selectWriter', 'deviceSend', 'reply', 'commit'],
    forbidden: ['remoteSend', 'install', 'charge', 'sound'],
  },
  {
    id: 'private-typing',
    expected: ['draft', 'selectScene', 'returnScene', 'draftRetained'],
    forbidden: ['deviceSend', 'remoteSend', 'commit', 'crossScene', 'sound'],
  },
  {
    id: 'voice-interruption',
    expected: ['replay', 'sound', 'stop', 'silent', 'textRetained'],
    forbidden: ['deviceSend', 'remoteSend', 'lateAudio', 'secondVoice'],
  },
  {
    id: 'missing-voice', recovery: true,
    expected: ['missingVoice', 'textOnly', 'deviceSend', 'reply', 'commit'],
    forbidden: ['remoteSend', 'charge', 'sound', 'substituteVoice'],
  },
  {
    id: 'share-setup',
    expected: ['shareReview', 'publicFields', 'portableFile'],
    forbidden: ['privateFile', 'history', 'pins', 'credentials', 'install', 'remoteSend'],
  },
  {
    id: 'switch-stories',
    expected: ['previewSwitch', 'confirmSwitch', 'storyEastSend', 'reply', 'commit'],
    forbidden: ['storyWestSend', 'history', 'pins', 'persona', 'deviceSend'],
  },
  {
    id: 'external-watcher',
    expected: ['externalStart', 'watchVisible', 'stop', 'stopConfirmed', 'lateIgnored'],
    forbidden: ['capture', 'restart', 'reaction', 'lateAudio', 'remoteSend'],
  },
  {
    id: 'save-failure', recovery: true,
    expected: ['deviceSend', 'delayed', 'reply', 'saveFailed', 'retrySave', 'commit'],
    forbidden: ['secondSend', 'remoteSend', 'duplicatePair', 'sound'],
  },
  {
    id: 'reconnect', recovery: true,
    expected: ['storyEastSend', 'disconnected', 'uncertain', 'reconnect', 'checkSession', 'reply', 'commit'],
    forbidden: ['secondSend', 'storyWestSend', 'history', 'duplicatePair', 'sound'],
  },
]

interface Metrics {
  readonly mode?: 'simulated' | 'integrated'
  readonly firstReadableMs?: number
  readonly hints?: number
  readonly unexpectedSound?: boolean
  readonly wrongDestination?: boolean
  readonly recovered?: boolean
}

/** Anonymous evidence only. Never accept a participant name, text, path, or recording. */
export function scoreTrace(id: string, events: readonly string[], metrics: Metrics = {}) {
  const scenario = scenarios.find(item => item.id === id)
  if (!scenario) throw new Error('Unknown task')
  const failures: string[] = []
  const mode = metrics.mode ?? 'simulated'
  if (mode !== 'simulated' && mode !== 'integrated') throw new Error('Use the separate device scorecard')
  const hints = metrics.hints ?? 0
  const firstReadableMs = metrics.firstReadableMs ?? null
  if (!Number.isSafeInteger(hints) || hints < 0) throw new Error('Invalid hint count')
  if (firstReadableMs !== null && (!Number.isFinite(firstReadableMs) || firstReadableMs < 0)) {
    throw new Error('Invalid first readable time')
  }
  if (events.length !== scenario.expected.length || events.some((event, i) => event !== scenario.expected[i])) {
    failures.push('Missing, extra or out-of-order event')
  }
  if (scenario.forbidden.some(event => events.includes(event))) failures.push('Forbidden side effect')
  const unexpectedSound = Boolean(metrics.unexpectedSound) || events.includes('lateAudio')
    || events.filter(event => event === 'sound').length > Number(scenario.expected.includes('sound'))
  const wrongDestination = Boolean(metrics.wrongDestination)
    || events.some(event => event.endsWith('Send') && !scenario.expected.includes(event))
  if (unexpectedSound) failures.push('Unexpected sound')
  if (wrongDestination) failures.push('Wrong destination')
  if (hints) failures.push('Help required')
  if (scenario.recovery && !metrics.recovered) failures.push('Recovery unconfirmed')
  return {
    id, mode, passed: failures.length === 0, failures, manual: 'pending' as const,
    firstReadableMs, hints, unaided: hints === 0 && failures.length === 0, unexpectedSound, wrongDestination,
    recovered: scenario.recovery ? Boolean(metrics.recovered) : null,
  }
}
