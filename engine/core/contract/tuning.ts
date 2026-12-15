/**
 * A person's own touch to a 2D avatar, as the Worker keeps it
 * (`/v1/pro2d/avatars/{slug}/tuning`): what can be set, and the range each
 * value is held to. The app clamps to these before it shows or sends anything
 * (avatar/tuning.ts) and the Worker clamps to them on the way in
 * (worker/src/pro2d.ts `checkTuning`), both from this one table.
 *
 * Plain TypeScript with no imports: the Worker, the stage page, the desktop
 * and the phone all bundle it.
 */

/**
 * The face parts that can be tuned for each of her feelings: the ones the
 * stage's `expressionFor` sets (avatar/pro2dPose.ts), each with the range its
 * pose table and comments use. -1..1 or 0..1, eyeOpen up to 1.3 (the table
 * reaches 1.25), and tilt in degrees (the table: -9..10).
 */
export const TUNING_RANGES = {
  mouthForm: [-1, 1],
  mouthOpen: [0, 1],
  eyeOpen: [0, 1.3],
  eyeSmile: [0, 1],
  browY: [-1, 1],
  browAngle: [-1, 1],
  browSkew: [-1, 1],
  cheek: [0, 1],
  funnel: [0, 1],
  wink: [0, 1],
  tilt: [-15, 15],
} as const satisfies Record<string, readonly [number, number]>;

/** Body values a person may set for an avatar, and their ranges. */
export const BODY_RANGES = {
  /**
   * How strongly her chest follows a bounce: up to 2.5 the springs' strength,
   * past it how far she moves (`bounceEffects` in avatar/pro2dPose.ts).
   */
  breastBounce: [0, 10],
} as const satisfies Record<string, readonly [number, number]>;
