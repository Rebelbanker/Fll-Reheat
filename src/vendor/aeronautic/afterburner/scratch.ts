// @ts-nocheck
// From aeronautic (https://github.com/Romainlg29/aeronautic, commit 1ab4698), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.
import { Matrix4, Quaternion, Vector3 } from "three";

// Reused every frame, so following the nozzles allocates nothing

/** @internal */
export const scratchPosition = new Vector3();

/** @internal */
export const scratchRotation = new Quaternion();

/** @internal */
export const scratchScale = new Vector3();

/** @internal */
export const scratchMatrix = new Matrix4();

/** @internal */
export const scratchOffset = new Matrix4();

/** @internal */
export const unitScale = new Vector3(1, 1, 1);
