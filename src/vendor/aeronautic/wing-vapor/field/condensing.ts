// @ts-nocheck
// From aeronautic (https://github.com/Romainlg29/aeronautic, commit 1ab4698), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.
import type { MoistAir } from "../../core/index";
import { CONDENSATION_MIN_RATIO, condensate } from "../condensation";

/**
 * The deficit at which the free air, made a little moister, just condenses.
 * @param air The free stream
 * @param humidityScale How much moister
 * @returns 1 - the pressure ratio, or 1 if nothing in reach condenses
 * @internal
 */
export const condensingDeficit = (
  air: MoistAir,
  humidityScale: number,
): number => {
  // The same day asks the same question every frame
  const key = `${air.temperatureKelvin},${air.pressurePascals},${air.mixingRatio},${humidityScale}`;

  if (key === condensingMemo.key) {
    return condensingMemo.deficit;
  }

  const deficit = solveCondensingDeficit(air, humidityScale);

  condensingMemo.key = key;
  condensingMemo.deficit = deficit;

  return deficit;
};

const condensingMemo = { key: "", deficit: 1 };

/**
 * The bisection `condensingDeficit` remembers.
 * @param air The free stream
 * @param humidityScale How much moister
 * @returns 1 - the pressure ratio, or 1 if nothing in reach condenses
 */
const solveCondensingDeficit = (
  air: MoistAir,
  humidityScale: number,
): number => {
  let low = CONDENSATION_MIN_RATIO;
  let high = 1;

  if (condensate(low, air, humidityScale).liquid <= 0) {
    return 1;
  }

  for (let iteration = 0; iteration < 32; iteration++) {
    const middle = (low + high) / 2;

    if (condensate(middle, air, humidityScale).liquid > 0) {
      low = middle;
    } else {
      high = middle;
    }
  }

  return 1 - low;
};
