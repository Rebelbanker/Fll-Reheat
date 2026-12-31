// @ts-nocheck
// From aeronautic (https://github.com/Romainlg29/aeronautic, commit 1ab4698), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.
/**
 * Whether a change would change nothing.
 * @param current What there is
 * @param change What is asked for
 * @returns Whether every field asked for already has that value
 * @internal
 */
export const isUnchanged = <Value extends object>(
  current: Value,
  change: Partial<Value>,
): boolean =>
  (Object.keys(change) as (keyof Value)[]).every(
    (key) => current[key] === change[key],
  );
