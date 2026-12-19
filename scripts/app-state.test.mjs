import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceAccumulator,
  canTogglePause,
  computePointerInteraction,
  createInstrumentState,
  createVisualSmoother,
  decayPointerInteraction,
  FIXED_STEP,
  MAX_CATCH_UP_STEPS,
  SETTING_LABEL_SPECS,
  settingWord,
  shouldTriggerTransitionStrike,
  sliderProgress,
  smoothWrappedCoordinate,
  strikeStrengthForMode,
  transitionSettle,
  updatePointerMotion,
} from "../web/app/state.js";

test("pointer interaction maps hover, gather, orbit, divide, and impulse envelopes", () => {
  const state = createInstrumentState("gather");
  assert.deepEqual(computePointerInteraction(state.pointer, 1), {
    strength: 0,
    twist: 0,
    influencing: false,
  });

  state.pointer.present = true;
  state.pointer.type = "mouse";
  const hover = computePointerInteraction(state.pointer, 1.2);
  assert.equal(hover.influencing, true);
  assert.equal(hover.strength.toFixed(3), "0.288");
  assert.equal(hover.twist, 0);

  state.pointer.active = true;
  state.pointer.mode = "gather";
  assert.equal(computePointerInteraction(state.pointer, 1).strength, 1);

  state.pointer.mode = "orbit";
  const orbit = computePointerInteraction(state.pointer, 1);
  assert.equal(orbit.strength, 0.12);
  assert.equal(orbit.twist, 1.18);

  state.pointer.mode = "divide";
  const divide = computePointerInteraction(state.pointer, 1);
  assert.equal(divide.strength, -1.22);
  assert.equal(divide.twist, -0.08);

  // Startle impulse persists even after active release.
  state.pointer.active = false;
  state.pointer.present = false;
  state.pointer.impulse = 1;
  const startle = computePointerInteraction(state.pointer, 1);
  assert.equal(startle.influencing, true);
  assert.equal(startle.strength, -2.4);

  // Touch hover without press does not attract.
  state.pointer.impulse = 0;
  state.pointer.present = true;
  state.pointer.type = "touch";
  assert.equal(computePointerInteraction(state.pointer, 1).influencing, false);
});

test("pointer motion tracking and decay clear small residuals cleanly", () => {
  const pointer = createInstrumentState("gather").pointer;
  updatePointerMotion(pointer, { x: 0, y: 0 }, 1000, "mouse", false);
  updatePointerMotion(pointer, { x: 0.4, y: 0 }, 1040, "mouse", true);
  assert.equal(pointer.x, 0.4);
  assert.ok(pointer.motion > 2.5);

  pointer.impulse = 1;
  for (let step = 0; step < 60; step += 1) {
    decayPointerInteraction(pointer, FIXED_STEP);
  }
  assert.equal(pointer.impulse, 0);
  assert.equal(pointer.motion, 0);
});

test("settle merges multiple sources and reports release only when the last leaves", () => {
  const sources = new Set();
  assert.deepEqual(transitionSettle(sources, "keyboard", true), {
    settling: true,
    released: false,
  });
  assert.deepEqual(transitionSettle(sources, "midi:launch", true), {
    settling: true,
    released: false,
  });
  assert.deepEqual(transitionSettle(sources, "keyboard", false), {
    settling: true,
    released: false,
  });
  assert.deepEqual(transitionSettle(sources, "midi:launch", false), {
    settling: false,
    released: true,
  });
  assert.deepEqual(transitionSettle(sources, "keyboard", false), {
    settling: false,
    released: false,
  });
});

test("pause, accumulator, strike, and label helpers honor instrument contracts", () => {
  assert.equal(canTogglePause({ ending: false }), true);
  assert.equal(canTogglePause({ ending: true }), false);

  assert.equal(shouldTriggerTransitionStrike(0.3, 0.24, true), true);
  assert.equal(shouldTriggerTransitionStrike(0.3, 0.25, true), false);
  assert.equal(shouldTriggerTransitionStrike(0.3, 0.1, false), false);

  assert.equal(strikeStrengthForMode("gather"), 0.5);
  assert.equal(strikeStrengthForMode("orbit"), 0.72);
  assert.equal(strikeStrengthForMode("divide"), 0.64);

  assert.equal(advanceAccumulator(0.05, 0.05, 1.8, false), 0);
  assert.equal(
    advanceAccumulator(0.05, 0.5, 1.8, true),
    FIXED_STEP * MAX_CATCH_UP_STEPS,
  );

  assert.equal(SETTING_LABEL_SPECS.length, 7);
  assert.equal(settingWord(0.5, [0.72, 1.28], ["CALM", "BALANCED", "VOLATILE"]), "CALM");
  assert.equal(settingWord(1.0, [0.72, 1.28], ["CALM", "BALANCED", "VOLATILE"]), "BALANCED");
  assert.equal(settingWord(1.5, [0.72, 1.28], ["CALM", "BALANCED", "VOLATILE"]), "VOLATILE");
  assert.equal(sliderProgress(50, 0, 100), 50);
  assert.equal(sliderProgress(200, 0, 100), 100);
  assert.equal(sliderProgress(10, 10, 10), 0);
});

test("wrapped coordinate smoothing crosses the torus seam and uses asymmetric transition release", () => {
  const crossed = smoothWrappedCoordinate(0.98, -0.98, 0.5);
  assert.ok(Math.abs(Math.abs(crossed) - 1) < 1e-6);

  const smoother = createVisualSmoother();
  smoother.reset(new Float32Array([0.98, -0.98, 0.5, 0.2]), [0.2, 0.2, 0.2, 0.2, 4, 0, 0]);
  const rising = smoother.smooth(
    new Float32Array([-0.98, 0.98, 0.9, 0.8]),
    [0.2, 0.2, 0.2, 0.2, 4, 1, 0],
    0.05,
  );
  const riseAmount = rising.metrics[5];

  smoother.reset(new Float32Array([0, 0, 0.5, 0.2]), [0.2, 0.2, 0.2, 0.2, 4, 1, 0]);
  const falling = smoother.smooth(
    new Float32Array([0, 0, 0.5, 0.2]),
    [0.2, 0.2, 0.2, 0.2, 4, 0, 0],
    0.05,
  );
  const fallAmount = 1 - falling.metrics[5];

  assert.ok(riseAmount > fallAmount, "transition should rise faster than it decays");
});
