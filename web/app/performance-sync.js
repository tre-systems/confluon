import { MidiController } from "../midi.js";
import { parameterValue } from "../midi-mapping.js";
import {
  encodePerformanceState,
  isGestureMode,
  parseSeed,
} from "../performance-state.js";
import { eventPoint } from "./controls.js";
import { strikeStrengthForMode, updatePointerMotion } from "./state.js";

export function readOrCreateSeed() {
  const value = parseSeed(window.location.href);
  if (value !== null) return value;
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  const generated = values[0] || 1;
  const url = new URL(window.location.href);
  url.searchParams.set("seed", generated.toString());
  window.history.replaceState({}, "", url);
  return generated;
}

export function syncUrlWithSettings(seed, settings) {
  const url = encodePerformanceState(window.location.href, seed, settings);
  window.history.replaceState({}, "", url);
}

export function createMidiSync({
  elements,
  settings,
  state,
  pointerOwnership,
  handlers,
}) {
  const performMidiAction = (action, down, source) => {
    if (action === "settle") handlers.setSettle(`midi:${source}`, down);
    else if (isGestureMode(action)) handlers.setGestureMode(action);
    else if (action === "pause") handlers.togglePause();
    else if (action === "reset") handlers.resetField();
    else if (action === "seed") handlers.spawn(state.pointer.x, state.pointer.y);
  };

  const updateMidiGesture = (source, point) => {
    const owner = `midi:${source}`;
    if (!point.active) {
      if (pointerOwnership.get() !== owner) return;
      handlers.strikeOnRelease(strikeStrengthForMode(state.pointer.mode), state.pointer.x);
      state.pointer.active = false;
      state.pointer.present = false;
      pointerOwnership.set(null);
      elements.instrument.removeAttribute("data-active-gesture");
      return;
    }
    // A new press takes ownership. Movement from an older press cannot steal it back.
    const starting = point.pressed;
    if (!starting && pointerOwnership.get() !== owner) return;
    pointerOwnership.set(owner);
    const rect = elements.field.getBoundingClientRect();
    const mapped = eventPoint(elements.field, {
      clientX: rect.left + point.x * rect.width,
      clientY: rect.top + (1 - point.y) * rect.height,
    });
    updatePointerMotion(state.pointer, mapped, performance.now(), "touch", !starting);
    state.pointer.active = true;
    state.pointer.present = true;
    state.pointer.mode = state.gestureMode;
    if (starting) state.pointer.impulse = 1;
    elements.instrument.dataset.activeGesture = state.pointer.mode;
  };

  const releaseMidiSource = (source) => {
    const owner = `midi:${source}`;
    if (pointerOwnership.get() === owner) handlers.clearPointer();
    handlers.setSettle(owner, false);
  };

  return new MidiController({
    root: elements.controls,
    settings: () => settings,
    transport: () => state,
    parameter: (property, unit) => {
      handlers.setParameter(property, parameterValue(property, unit), true);
    },
    action: performMidiAction,
    gesture: updateMidiGesture,
    release: releaseMidiSource,
    releaseAll: handlers.releaseInteractions,
  });
}
