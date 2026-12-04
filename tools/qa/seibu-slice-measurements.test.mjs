// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import assert from "node:assert/strict";
import { test } from "node:test";
import { serializeMeasurements } from "./seibu-slice-measurements.mjs";

test("rejects a capture with no visible Seibu B1 signs", () => {
  const frame = {
    image: "candidate-desktop-hidden.png",
    avatar: { x: 26.9055, y: -128.1609, z: 27.7 },
    camera: { yaw: 2.881593, pitch: 0.404202 },
    captureFov: 55,
    quality: "high",
    cameraPosition: [26, 29, 130],
    southmostSignZ: null,
  };
  assert.throws(() => serializeMeasurements({ frames: [frame] }), /southmostSignZ/);
});
