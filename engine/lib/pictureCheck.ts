/**
 * What happens to a picked picture, said as soon as it is picked. Only a
 * picture under 128 px on its shorter side, or a blank one, is stopped
 * (`pictureProblem`). One that fails the builder's own intake rules below is
 * still taken: it is first redrawn in a standard pose, and a friendly note
 * says so (`willRedraw`, `PICTURE_REDRAW_NOTE`).
 *
 * The Pro2D builder's intake rules, as `intakeProblem` checks them:
 *
 * - its shorter side at least 512 px;
 * - its width / height within 0.45..1.65 (one character, portrait to a little wide);
 * - not blank (the spread of its pixels, on white, at least 12);
 * - a picture that may have see-through parts (PNG, WebP) whose shorter side
 *   is under 512 but longer side 700 or more is first put on a white canvas:
 *   tall ones `max(512, round(h * 0.75))` wide, wide ones `max(512, round(w * 0.75))`
 *   high. That canvas is what is checked.
 *
 * Whether a picture has see-through parts is the file's to say; the phone goes
 * by its type, and the Worker (which reads the file) has the last word.
 *
 * Also how a failed build, or the Worker's `image_size` refusal, is said.
 */

export const MIN_SIDE = 512;
export const ASPECT_MIN = 0.45;
export const ASPECT_MAX = 1.65;
/** A see-through cutout this long on its longer side is padded instead of refused. */
export const PAD_LONG_MIN = 700;
export const PAD_RATIO = 0.75;
/** The builder's flatness limit (pixel standard deviation, 0..255). */
export const BLANK_STD = 12;
/**
 * The phone measures the spread on a smaller copy, which reads a little
 * lower: it only calls a picture blank below this.
 */
export const BLANK_STD_SEEN = 10;
/**
 * The Worker's sanity minimum: a picture under this on its shorter side shows
 * too little to use. Anything at or above it is taken (redrawn first if need be).
 */
export const SANITY_MIN_SIDE = 128;
/** A reference picture (tweak, expression, answer): the same sanity minimum. */
export const REFERENCE_MIN_SIDE = SANITY_MIN_SIDE;

export const PICTURE_HINT =
  'Any picture of one character works. Clear, full-body pictures come out closest to the original.';
/** Said, without stopping anything, for a picture that is redrawn in a standard pose first. */
export const PICTURE_REDRAW_NOTE = "We'll redraw this in a standard pose first; it takes a little longer.";
export const PICTURE_NOT_MADE = "It couldn't be made from that picture. Try another one.";
/** The builder could not redraw the picture this time (9 Dec 2026: it gave up too early). */
export const REDRAW_FAILED =
  "Redrawing your picture didn't work this time. Try again with the same picture, or a larger, clearer one.";

export interface PictureFacts {
  width: number;
  height: number;
  /** PNG or WebP: it may have see-through parts. */
  hasAlpha: boolean;
  /** The spread of its pixels on white, as the phone measured it. Unknown: not checked. */
  pixelStd?: number | null;
}

export type PictureProblem =
  | { kind: 'small'; width: number; height: number }
  | { kind: 'wide'; width: number; height: number }
  | { kind: 'tall'; width: number; height: number }
  | { kind: 'blank'; width: number; height: number };

/** Python's round(): halves go to the even neighbour, as the builder rounds. */
export function pyRound(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** The size the builder checks: the picture's own, or the white canvas a tall or wide cutout is put on. */
export function intakeSize({ width, height, hasAlpha }: Omit<PictureFacts, 'pixelStd'>): {
  width: number;
  height: number;
  padded: boolean;
} {
  if (hasAlpha && Math.min(width, height) < MIN_SIDE && Math.max(width, height) >= PAD_LONG_MIN) {
    const w = width < height ? Math.max(MIN_SIDE, pyRound(height * PAD_RATIO)) : width;
    const h = height < width ? Math.max(MIN_SIDE, pyRound(width * PAD_RATIO)) : height;
    return { width: w, height: h, padded: w !== width || h !== height };
  }
  return { width, height, padded: false };
}

/**
 * What the builder's full intake rules would fail the picture on, first thing
 * first; null when it passes them as it is. Not a refusal any more: a picture
 * that fails on size or shape is first redrawn in a standard pose
 * (`willRedraw`). The numbers are the picture's own, as the person knows it.
 */
export function intakeProblem(facts: PictureFacts): PictureProblem | null {
  const { width, height } = facts;
  if (!(width > 0) || !(height > 0)) return null; // Not measured: the Worker decides.
  const checked = intakeSize(facts);
  if (Math.min(checked.width, checked.height) < MIN_SIDE) return { kind: 'small', width, height };
  const aspect = checked.width / Math.max(1, checked.height);
  if (aspect < ASPECT_MIN) return { kind: 'tall', width, height };
  if (aspect > ASPECT_MAX) return { kind: 'wide', width, height };
  if (typeof facts.pixelStd === 'number' && facts.pixelStd < BLANK_STD_SEEN) {
    return { kind: 'blank', width, height };
  }
  return null;
}

/**
 * What stops the picture being used at all: under 128 px on its shorter side
 * (the Worker's sanity minimum), or blank. Null when it can be used, redrawn
 * first or not. Unmeasured: null, and the Worker decides.
 */
export function pictureProblem(facts: PictureFacts): PictureProblem | null {
  const { width, height } = facts;
  if (!(width > 0) || !(height > 0)) return null;
  if (Math.min(width, height) < SANITY_MIN_SIDE) return { kind: 'small', width, height };
  if (typeof facts.pixelStd === 'number' && facts.pixelStd < BLANK_STD_SEEN) {
    return { kind: 'blank', width, height };
  }
  return null;
}

/** Usable, but outside the builder's size or shape rules: it is redrawn in a standard pose first. */
export function willRedraw(facts: PictureFacts): boolean {
  if (pictureProblem(facts)) return false;
  const kind = intakeProblem(facts)?.kind;
  return kind === 'small' || kind === 'wide' || kind === 'tall';
}

/** A picture longer than this, or bigger than SHRINK_BYTES, is made smaller in the picker before it is sent. */
export const SHRINK_LONG = 2048;
export const SHRINK_BYTES = 4 * 1024 * 1024;
/** A shrunk picture without see-through parts is sent as JPEG at this quality. */
export const SHRINK_JPEG_QUALITY = 0.9;

/**
 * The size a picked picture is sent at: its long side down to 2048 when longer
 * (or kept, if only its bytes are many, to be sent as JPEG), never taking its
 * short side under 512. Null: sent as it is. Mirrored, line for line, by
 * `shrinkTo` in the picker page (components/ImagePickerButton.tsx); a test
 * holds them to the same answers.
 */
export function shrinkTo(width: number, height: number, bytes: number): { width: number; height: number } | null {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (!(long > 0) || !(short > 0)) return null;
  if (long <= SHRINK_LONG && bytes <= SHRINK_BYTES) return null;
  let s = Math.min(1, SHRINK_LONG / long);
  if (short * s < MIN_SIDE) s = Math.min(1, MIN_SIDE / short);
  return { width: Math.round(width * s), height: Math.round(height * s) };
}

/** PNG and WebP may have see-through parts; JPEG and anything unknown are taken to have none. */
export function mayHaveAlpha(mime: string | null | undefined): boolean {
  return /^image\/(png|webp)\b/i.test(mime ?? '');
}

/** A picked picture, as the picker gives it (size 0 or missing: it could not be measured). */
export interface PickedPicture {
  mime: string;
  width?: number;
  height?: number;
  pixelStd?: number | null;
}

const factsOf = (picture: PickedPicture): PictureFacts => ({
  width: picture.width ?? 0,
  height: picture.height ?? 0,
  hasAlpha: mayHaveAlpha(picture.mime),
  pixelStd: picture.pixelStd ?? null,
});

/** The photo for a new avatar: what stops it being used (under 128 px, blank), or null. */
export function photoProblem(picture: PickedPicture): PictureProblem | null {
  return pictureProblem(factsOf(picture));
}

/** The photo for a new avatar is redrawn in a standard pose first: the note to show, else null. */
export function photoNote(picture: PickedPicture): string | null {
  return willRedraw(factsOf(picture)) ? PICTURE_REDRAW_NOTE : null;
}

/** A reference picture too small to show anything. */
export function referenceProblem({ width = 0, height = 0 }: { width?: number; height?: number }): PictureProblem | null {
  if (!(width > 0) || !(height > 0)) return null;
  return Math.min(width, height) < REFERENCE_MIN_SIDE ? { kind: 'small', width, height } : null;
}

/** What is said about it, with its size. */
export function pictureProblemWords(problem: PictureProblem, minSide: number = SANITY_MIN_SIDE): string {
  const size = `${problem.width}×${problem.height}`;
  switch (problem.kind) {
    case 'small':
      return `This picture is ${size}. Use one at least ${minSide} pixels on its shorter side.`;
    case 'wide':
      return `This picture is very wide (${size}). Use a portrait or square picture of one character.`;
    case 'tall':
      return `This picture is very tall and narrow (${size}). Use a portrait or square picture of one character.`;
    case 'blank':
      return 'This picture looks blank. Use a picture of one character.';
  }
}

function sizeOf(width: unknown, height: unknown): { width: number; height: number } | null {
  const w = Number(width);
  const h = Number(height);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { width: Math.round(w), height: Math.round(h) } : null;
}

/**
 * The Worker's `image_size` refusal (its width, height and the rule broken),
 * said the same way. Its rule decides the words when it names one; else the
 * size does.
 */
export function refusedPictureWords(refusal: {
  width?: unknown;
  height?: unknown;
  rule?: unknown;
  minSide?: unknown;
}): string | null {
  const size = sizeOf(refusal.width, refusal.height);
  if (!size) return null;
  const minSide = Number(refusal.minSide) > 0 ? Math.round(Number(refusal.minSide)) : SANITY_MIN_SIDE;
  const rule = typeof refusal.rule === 'string' ? refusal.rule.toLowerCase() : '';
  if (/blank|flat/.test(rule)) return pictureProblemWords({ kind: 'blank', ...size });
  if (/small|min|side/.test(rule)) return pictureProblemWords({ kind: 'small', ...size }, minSide);
  if (/aspect|wide|tall|ratio/.test(rule)) {
    return pictureProblemWords({ kind: size.width >= size.height ? 'wide' : 'tall', ...size });
  }
  const problem = pictureProblem({ ...size, hasAlpha: false });
  return problem ? pictureProblemWords(problem) : null;
}

/**
 * A failed build's reason in plain words, from what the builder wrote
 * (`[INTAKE FAIL] Input image too small (400x300; ...)`, an aspect ratio out of
 * range, blank/flat). Null when it says nothing known.
 */
export function failedBuildWords(error: string | null | undefined): string | null {
  const text = (error ?? '').toLowerCase();
  if (!text) return null;
  const small = /too small \((\d+)\s*x\s*(\d+)/.exec(text);
  // The builder's own intake: its 512 rule, not the Worker's 128.
  if (small) return pictureProblemWords({ kind: 'small', width: Number(small[1]), height: Number(small[2]) }, MIN_SIDE);
  if (/too small/.test(text)) return `This picture is too small. Use one at least ${MIN_SIDE} pixels on its shorter side.`;
  const aspect = /aspect ratio ([\d.]+)/.exec(text);
  if (aspect) {
    return Number(aspect[1]) > 1
      ? 'This picture is very wide. Use a portrait or square picture of one character.'
      : 'This picture is very tall and narrow. Use a portrait or square picture of one character.';
  }
  if (/aspect/.test(text)) return 'This picture is the wrong shape. Use a portrait or square picture of one character.';
  if (/blank|flat/.test(text)) return 'This picture looks blank. Use a picture of one character.';
  if (/does not exist|failed to decode|cannot identify|decode/.test(text)) {
    return 'That picture could not be read. Try a PNG, JPEG or WebP.';
  }
  return null;
}

/** A failed new avatar, said for the person: the reason when known, else the general words. */
export function failedCreateWords(error: string | null | undefined): string {
  // The redraw step on the builder went wrong: not the picture's fault, so it is not blamed.
  if (/redrawing your picture failed/i.test(error ?? '')) return REDRAW_FAILED;
  const said = failedBuildWords(error);
  return said ? `It couldn't be made from that picture. ${said}` : PICTURE_NOT_MADE;
}

/** Why the picker did not take a picture: over 15 MB, not readable, or a format the builder cannot use that this device could not convert. */
export type PickerTrouble = 'too_big' | 'unreadable' | 'format';

/** A picture in a format the builder cannot use (GIF, AVIF, HEIC, BMP) that this device could not make a PNG. */
export const PICTURE_FORMAT_WORDS = "That picture's format can't be used. Pick a PNG, JPEG or WebP.";

/** The picker's refusal, said at once, when the picture is picked. */
export function pictureTrouble(reason: PickerTrouble): string {
  if (reason === 'format') return PICTURE_FORMAT_WORDS;
  return reason === 'too_big' ? 'Photo is over 15 MB. Try a smaller PNG or JPEG.' : 'Could not read that photo.';
}

// --- what becomes of a picture just picked ---------------------------------------------------

/** What the picker says of a picture (components/ImagePickerButton.tsx), as far as it is judged here. */
export type PickerEvent<Picture extends PickedPicture> =
  | { status: 'reading' }
  | { status: 'chosen'; image: Picture }
  | { status: 'failed'; reason: PickerTrouble };

export type PickedStep<Picture> =
  /** Still being read from the phone. */
  | { kind: 'reading' }
  /** It cannot be used: `words` are said at once, and nothing is sent. */
  | { kind: 'refused'; words: string }
  | { kind: 'use'; picture: Picture };

/**
 * The photo for a new avatar: one the picker could not take, one too small to
 * use (under 128 px) or a blank one is said in the form and never sent.
 */
export function photoStep<Picture extends PickedPicture>(event: PickerEvent<Picture>): PickedStep<Picture> {
  if (event.status === 'reading') return { kind: 'reading' };
  if (event.status === 'failed') return { kind: 'refused', words: pictureTrouble(event.reason) };
  const problem = photoProblem(event.image);
  if (problem) return { kind: 'refused', words: pictureProblemWords(problem) };
  return { kind: 'use', picture: event.image };
}

/**
 * A reference picture (with a tweak, a new expression or an answer): only a
 * sanity minimum, the Worker's, for one too small to show anything.
 */
export function referenceStep<Picture extends PickedPicture>(event: PickerEvent<Picture>): PickedStep<Picture> {
  if (event.status === 'reading') return { kind: 'reading' };
  if (event.status === 'failed') return { kind: 'refused', words: pictureTrouble(event.reason) };
  const tooSmall = referenceProblem(event.image);
  if (tooSmall) return { kind: 'refused', words: pictureProblemWords(tooSmall, REFERENCE_MIN_SIDE) };
  return { kind: 'use', picture: event.image };
}

/** The reference picture's button: it is optional, and says so until one is chosen. */
export function referencePickLabel(reading: boolean, chosen: boolean): string {
  return reading ? 'Reading picture…' : chosen ? 'Change picture' : 'Add a picture (optional)';
}
