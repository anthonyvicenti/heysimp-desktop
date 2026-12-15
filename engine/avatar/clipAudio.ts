/**
 * The arithmetic behind playing a clip of the character's voice. No browser
 * objects here, so it can be tested on its own.
 */

/** Quieter than this is silence. A speech model's lead-in is well under it; speech is far over. */
const SILENCE_PEAK = 0.004;
/** Kept in front of the first sound, so a soft start is not clipped. */
const RUN_IN_SECONDS = 0.02;

/** Assumed when the browser does not say how long sound takes to come out of the phone. */
const USUAL_OUTPUT_DELAY_SECONDS = 0.12;
/** No phone's own speaker is slower than this; a number beyond it is not believed. */
export const MAX_OUTPUT_DELAY_SECONDS = 0.5;

function positive(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * How long after sound is handed to the phone it is heard, in seconds, from
 * what the browser reports (an AudioContext's `baseLatency` and
 * `outputLatency`). Her mouth is held back by this much, or it would move
 * before the sound it belongs to.
 */
export function outputDelay(baseLatency: unknown, outputLatency: unknown): number {
  const output = positive(outputLatency);
  if (output === 0) return USUAL_OUTPUT_DELAY_SECONDS;
  return Math.min(MAX_OUTPUT_DELAY_SECONDS, positive(baseLatency) + output);
}

/** The bytes of a base64 string. Throws if it is not base64. */
export function bytesOfBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Where to start playing, in seconds, to skip the silence a speech model puts
 * in front of a clip (about half a second from Kokoro). A clip that never gets
 * loud is played from the start.
 */
export function firstSoundAt(samples: Float32Array, sampleRate: number): number {
  if (!(sampleRate > 0)) return 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    if (sample > SILENCE_PEAK || sample < -SILENCE_PEAK) {
      return Math.max(0, i / sampleRate - RUN_IN_SECONDS);
    }
  }
  return 0;
}

/** How loud a short window of sound is (root mean square): 0 is silence. */
export function loudness(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}
