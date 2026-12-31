// @ts-nocheck
// From aeronautic (https://github.com/Romainlg29/aeronautic, commit 1ab4698), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.
import { Color, type ColorRepresentation } from "three";
import type { VaporColor } from "./types";

const scratchColor = new Color();

/**
 * A look's colour as linear RGB.
 * @param color Three numbers, or anything three's `Color` takes
 * @returns The three
 * @internal
 */
export const linearRgb = (
  color: VaporColor,
): readonly [number, number, number] =>
  Array.isArray(color)
    ? (color as readonly [number, number, number])
    : (scratchColor.set(color as ColorRepresentation).toArray() as [
        number,
        number,
        number,
      ]);
