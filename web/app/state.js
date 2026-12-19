import {
  METRIC_FIELD,
  PARTICLE_FIELD,
  PARTICLE_STRIDE,
} from "../simulation-contract.js";

export const FIXED_STEP = 1 / 30;
export const MAX_CATCH_UP_STEPS = 2;
export const CONFLUON_API_VERSION = 1;
export const IDLE_CONTROLS_MS = 20_000;
export const TRANSITION_STRIKE_THRESHOLD = 0.24;
export const SOUND_START_EVENTS = [
  "pointerdown",
  "pointerup",
  "touchend",
  "mousedown",
  "click",
  "keydown",
  "wheel",
];

export const SETTING_LABEL_SPECS = Object.freeze([
  Object.freeze({ key: "ecology", thresholds: [0.72, 1.28], words: ["CALM", "BALANCED", "VOLATILE"] }),
  Object.freeze({ key: "flow", thresholds: [0.78, 1.28], words: ["GLACIAL", "NATURAL", "QUICK"] }),
  Object.freeze({ key: "gesture", thresholds: [0.78, 1.3], words: ["DELICATE", "FIRM", "FORCEFUL"] }),
  Object.freeze({ key: "glow", thresholds: [0.76, 1.28], words: ["BARE", "SOFT", "LUMINOUS"] }),
  Object.freeze({ key: "memory", thresholds: [0.3, 0.72], words: ["CLEAR", "BRIEF", "LINGERING"] }),
  Object.freeze({ key: "tone", thresholds: [0.33, 0.72], words: ["DARK", "WARM", "BRIGHT"] }),
  Object.freeze({ key: "population", thresholds: [1400, 3000], words: ["SPARSE", "FULL", "TEEMING"] }),
]);

export function createInstrumentState(initialMode) {
  return {
    running: true,
    ending: false,
    started: false,
    starting: false,
    settle: false,
    gestureMode: initialMode,
    previousTransition: 0,
    pointer: {
      active: false,
      present: false,
      type: "mouse",
      x: 0,
      y: 0,
      impulse: 0,
      motion: 0,
      lastMoveAt: 0,
      lastX: 0,
      lastY: 0,
      mode: initialMode,
      downAt: 0,
      downX: 0,
      downY: 0,
    },
    lastTapAt: -Infinity,
    lastTapX: 0,
    lastTapY: 0,
    lastPointerSpawnAt: -Infinity,
  };
}

export function computePointerInteraction(pointer, gestureAmount) {
  const hovering = pointer.present && pointer.type !== "touch";
  let strength = hovering ? 0.24 * gestureAmount : 0;
  let twist = 0;

  if (pointer.active && pointer.mode === "divide") {
    strength = -1.22 * gestureAmount;
    twist = -0.08 * gestureAmount;
  } else if (pointer.active && pointer.mode === "orbit") {
    strength = 0.12 * gestureAmount;
    twist = 1.18 * gestureAmount;
  } else if (pointer.active) {
    strength = 1.0 * gestureAmount;
  }

  // Organisms recoil from a sudden poke or fast approach, then become
  // curious about a held finger or still cursor. The impulse persists after
  // release so a short tap cannot vanish between fixed simulation steps.
  const movementAlarm = hovering || pointer.active ? Math.min(0.9, pointer.motion * 0.22) : 0;
  strength -= (pointer.impulse * 2.4 + movementAlarm) * gestureAmount;

  return {
    strength,
    twist,
    influencing:
      pointer.active ||
      hovering ||
      pointer.impulse > 0.008 ||
      (pointer.present && pointer.motion > 0.008),
  };
}

export function decayPointerInteraction(pointer, dt) {
  pointer.impulse *= Math.exp(-dt / 0.18);
  pointer.motion *= Math.exp(-dt / 0.14);
  if (pointer.impulse < 0.008) pointer.impulse = 0;
  if (pointer.motion < 0.008) pointer.motion = 0;
}

export function updatePointerMotion(pointer, point, now, pointerType, trackMotion) {
  if (trackMotion && pointer.lastMoveAt > 0) {
    const elapsed = Math.max(0.008, Math.min(0.08, (now - pointer.lastMoveAt) / 1000));
    const distance = Math.hypot(point.x - pointer.lastX, point.y - pointer.lastY);
    const speed = Math.min(4, distance / elapsed);
    pointer.motion = pointer.motion * 0.35 + speed * 0.65;
  } else {
    pointer.motion *= 0.5;
  }

  pointer.x = point.x;
  pointer.y = point.y;
  pointer.lastX = point.x;
  pointer.lastY = point.y;
  pointer.lastMoveAt = now;
  pointer.type = pointerType || "mouse";
  return point;
}

export function strikeStrengthForMode(mode) {
  return mode === "orbit" ? 0.72 : mode === "divide" ? 0.64 : 0.5;
}

export function transitionSettle(settleSources, source, down) {
  const wasSettling = settleSources.size > 0;
  if (down) settleSources.add(source);
  else settleSources.delete(source);
  const settling = settleSources.size > 0;
  return {
    settling,
    released: wasSettling && !settling,
  };
}

export function canTogglePause(state) {
  return !state.ending;
}

export function shouldTriggerTransitionStrike(transition, previousTransition, running) {
  return (
    running &&
    transition > TRANSITION_STRIKE_THRESHOLD &&
    previousTransition <= TRANSITION_STRIKE_THRESHOLD
  );
}

export function advanceAccumulator(accumulator, elapsed, flow, running) {
  if (!running) return 0;
  // Under sustained overload, prefer slowed performance time to an ever-growing
  // catch-up queue that would make input and audio lag behind the image.
  return Math.min(
    accumulator + elapsed * flow,
    FIXED_STEP * MAX_CATCH_UP_STEPS,
  );
}

export function settingWord(value, [low, high], [below, middle, above]) {
  return value < low ? below : value > high ? above : middle;
}

export function sliderProgress(value, minimum, maximum) {
  const span = Number(maximum) - Number(minimum);
  if (!Number.isFinite(span) || span <= 0) return 0;
  return Math.max(0, Math.min(100, ((Number(value) - Number(minimum)) / span) * 100));
}

export function smoothWrappedCoordinate(current, target, blend) {
  let difference = target - current;
  if (difference > 1) difference -= 2;
  if (difference < -1) difference += 2;
  let value = current + difference * blend;
  if (value > 1) value -= 2;
  if (value < -1) value += 2;
  return value;
}

export function createVisualSmoother() {
  let visualSnapshot = null;
  let visualMetrics = null;

  return {
    reset(snapshot, metrics) {
      visualSnapshot = new Float32Array(snapshot);
      visualMetrics = Array.from(metrics);
    },
    smooth(snapshot, metrics, elapsed) {
      if (!visualSnapshot || visualSnapshot.length !== snapshot.length) {
        visualSnapshot = new Float32Array(snapshot);
      } else {
        const positionBlend = 1 - Math.exp(-elapsed / 0.052);
        const attributeBlend = 1 - Math.exp(-elapsed / 0.09);
        for (let offset = 0; offset < snapshot.length; offset += PARTICLE_STRIDE) {
          visualSnapshot[offset + PARTICLE_FIELD.X] = smoothWrappedCoordinate(
            visualSnapshot[offset + PARTICLE_FIELD.X],
            snapshot[offset + PARTICLE_FIELD.X],
            positionBlend,
          );
          visualSnapshot[offset + PARTICLE_FIELD.Y] = smoothWrappedCoordinate(
            visualSnapshot[offset + PARTICLE_FIELD.Y],
            snapshot[offset + PARTICLE_FIELD.Y],
            positionBlend,
          );
          visualSnapshot[offset + PARTICLE_FIELD.PACKED_SPECIES_ENERGY] +=
            (snapshot[offset + PARTICLE_FIELD.PACKED_SPECIES_ENERGY] -
              visualSnapshot[offset + PARTICLE_FIELD.PACKED_SPECIES_ENERGY]) *
            attributeBlend;
          visualSnapshot[offset + PARTICLE_FIELD.SPEED] +=
            (snapshot[offset + PARTICLE_FIELD.SPEED] -
              visualSnapshot[offset + PARTICLE_FIELD.SPEED]) *
            attributeBlend;
        }
      }

      if (!visualMetrics || visualMetrics.length !== metrics.length) {
        visualMetrics = Array.from(metrics);
      } else {
        for (let index = 0; index < metrics.length; index += 1) {
          const target = metrics[index];
          const timeConstant =
            index === METRIC_FIELD.TRANSITION
              ? target > visualMetrics[index]
                ? 0.085
                : 0.48
              : 0.22;
          const blend = 1 - Math.exp(-elapsed / timeConstant);
          visualMetrics[index] += (target - visualMetrics[index]) * blend;
        }
      }

      return { snapshot: visualSnapshot, metrics: visualMetrics };
    },
  };
}
