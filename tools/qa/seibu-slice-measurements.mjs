// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors

export function serializeMeasurements(receipt) {
  for (const frame of receipt.frames) {
    for (const field of ["avatar", "camera", "captureFov", "quality", "cameraPosition", "southmostSignZ"]) {
      const value = frame[field];
      if (value == null || (typeof value === "number" && !Number.isFinite(value))) {
        throw new Error(`Missing Seibu measurement ${field} in ${frame.image}`);
      }
    }
  }
  return JSON.stringify(receipt, null, 2) + "\n";
}
