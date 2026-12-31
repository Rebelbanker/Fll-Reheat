// @ts-nocheck
// From aeronautic (https://github.com/Romainlg29/aeronautic, commit 1ab4698), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.
/**
 * A value held between two others.
 * @param value The value
 * @param low The least it may be
 * @param high The most
 * @returns It, held
 * @internal
 */
export const clamped = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);

/**
 * A step from 0 to 1, smooth at both ends.
 * @param low Where it leaves 0
 * @param high Where it reaches 1
 * @param value Where along it
 * @returns 0 to 1
 * @internal
 */
export const smoothstep = (
  low: number,
  high: number,
  value: number,
): number => {
  const share = clamped((value - low) / (high - low), 0, 1);

  return share * share * (3 - 2 * share);
};
