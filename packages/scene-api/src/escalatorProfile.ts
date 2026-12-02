// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors

/** Two 0.40 m step depths at each comb. */
export const ESCALATOR_FLAT_M = 0.8;
const TRANSITION_M = 0.8;

/** Height above the lower landing at horizontal distance `along` from its comb. */
export function escalatorHeight(along: number, length: number, rise: number): number {
  const join = Math.min(ESCALATOR_FLAT_M + TRANSITION_M, length / 2);
  const distance = Math.min(along, length - along);
  if (distance >= join) return rise * along / length;
  const atBottom = along <= length / 2;
  if (distance <= ESCALATOR_FLAT_M) return atBottom ? 0 : rise;
  // Join the existing incline with its original tangent so the pitch and camera clearance
  // through the shaft stay the same.
  const t = (distance - ESCALATOR_FLAT_M) / (join - ESCALATOR_FLAT_M);
  const height = rise * distance / length * t * t * (3 - 2 * t);
  return atBottom ? height : rise - height;
}

/** The kit samples each eased transition in eight pieces; procedural finishes use the same breaks. */
export function escalatorBreaks(length: number): number[] {
  const transition = Math.min(TRANSITION_M, length / 2 - ESCALATOR_FLAT_M);
  return [0, ...Array.from({ length: 9 }, (_, i) => ESCALATOR_FLAT_M + transition * i / 8),
    ...Array.from({ length: 9 }, (_, i) => length - ESCALATOR_FLAT_M - transition + transition * i / 8), length];
}
