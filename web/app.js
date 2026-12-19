import init, { Engine } from "/pkg/confluon.js";
import { ConfluonAudio } from "./audio.js";
import { createRenderer } from "./renderer.js";
import {
  captureException,
  initializeMonitoring,
  setRuntimeTag,
} from "./monitoring.js";
import {
  clampPopulation,
  GESTURE_MODES,
  isGestureMode,
  normalizePerformanceParameter,
  parsePerformanceSettings,
  parseSeed,
} from "./performance-state.js";
import {
  METRIC_FIELD,
  SIMULATION_CONTRACT_VERSION,
} from "./simulation-contract.js";
import {
  bindInstrumentControls,
  createIdleControls,
  installViewportSizing,
  queryInstrumentElements,
  renderPerformanceControlValues,
  renderSettingLabels,
  syncFieldScoreOption,
} from "./app/controls.js";
import {
  createMidiSync,
  readOrCreateSeed,
  syncUrlWithSettings,
} from "./app/performance-sync.js";
import {
  advanceAccumulator,
  canTogglePause,
  computePointerInteraction,
  CONFLUON_API_VERSION,
  createInstrumentState,
  createVisualSmoother,
  decayPointerInteraction,
  FIXED_STEP,
  MAX_CATCH_UP_STEPS,
  shouldTriggerTransitionStrike,
  SOUND_START_EVENTS,
  transitionSettle,
} from "./app/state.js";

installViewportSizing();
const settings = parsePerformanceSettings(window.location.href);
const elements = queryInstrumentElements();
const state = createInstrumentState(settings.mode);
const idleControls = createIdleControls(elements);
const smoother = createVisualSmoother();

let seed = readOrCreateSeed();
let engine;
let renderer;
let audio;
let midi;
let performanceDirty = false;
let scoreTimer;
let pointerOwner = null;
const settleSources = new Set();
const pointerOwnership = {
  get: () => pointerOwner,
  set: (value) => {
    pointerOwner = value;
  },
};

const monitoringReady = initializeMonitoring();

try {
  await init();
  engine = new Engine(seed, settings.population);
  resetVisualSmoothing();
  renderer = await createRenderer(elements.field, elements.traces, {
    onDeviceLost: recoverFromRendererLoss,
  });
  audio = new ConfluonAudio(seed);
  applyPerformanceSettings(false);
  bindInstrumentControls({
    elements,
    state,
    idleControls,
    pointerOwnership,
    handlers: {
      startExperience,
      resumeSound,
      loadFieldScore,
      setGestureMode,
      setParameter: setPerformanceParameter,
      cueControl: (id, unit) => audio.cueControl(id, unit),
      strikeOnRelease: (strength, pan) => {
        audio.strike(strength, engine.metrics()[METRIC_FIELD.ENERGY], pan);
      },
      spawn,
      clearPointer,
      setPopulation,
      togglePause,
      resetField,
      setSettle,
      releaseInteractions,
      onPageHide: () => {
        releaseInteractions();
        syncSettingsUrl();
        midi?.disable();
      },
      onVisibilityChange: () => {
        if (document.hidden) {
          releaseInteractions();
          if (state.ending) finishPerformance();
        }
        if (document.hidden && state.started) {
          audio.setPaused(true);
        } else if (state.started) {
          audio.setPaused(!state.running);
          resumeSound();
        }
      },
    },
  });
  midi = createMidiSync({
    elements,
    settings,
    state,
    pointerOwnership,
    handlers: {
      setParameter: setPerformanceParameter,
      setGestureMode,
      setSettle,
      togglePause,
      resetField,
      spawn,
      strikeOnRelease: (strength, pan) => {
        audio.strike(strength, engine.metrics()[METRIC_FIELD.ENERGY], pan);
      },
      clearPointer,
      releaseInteractions,
    },
  });
  exposeDiagnostics();
  requestAnimationFrame(frame);
  void monitoringReady.then(() => setRuntimeTag("renderer", renderer.kind.toLowerCase()));
} catch (error) {
  console.error(error);
  elements.runtimeStatus.textContent = "This browser could not start the instrument.";
  void monitoringReady.then(() => {
    captureException(error, { stage: "instrument_initialization" });
  });
}

async function recoverFromRendererLoss(info) {
  if (renderer?.kind !== "WEBGPU") return;
  elements.runtimeStatus.textContent = "Graphics device changed. Continuing with Canvas.";
  try {
    renderer = await createRenderer(elements.field, elements.traces, { forceCanvas: true });
    setRuntimeTag("renderer", renderer.kind.toLowerCase());
  } catch (error) {
    captureException(error, {
      stage: "renderer_recovery",
      reason: info?.reason || "unknown",
    });
    elements.runtimeStatus.textContent = "The graphics renderer could not recover.";
  }
}

function setPopulation(value) {
  settings.population = clampPopulation(value);
  engine = new Engine(seed, settings.population);
  engine.set_ecology(settings.ecology);
  audio.setPerformance(settings);
  resetVisualSmoothing();
  renderer.resetTrails();
  renderSettingLabels(elements, settings);
  syncSettingsUrl();
  audio.cueControl("population", settings.population / 4096);
}

function setGestureMode(mode, updateUrl = true) {
  if (!isGestureMode(mode)) return;
  const changed = state.gestureMode !== mode;
  state.gestureMode = mode;
  settings.mode = mode;
  if (changed && state.pointer.active) {
    state.pointer.mode = mode;
    elements.instrument.dataset.activeGesture = mode;
  }
  midi?.invalidate();
  elements.instrument.dataset.gesture = mode;
  elements.gestureModes.forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.gesture === mode));
  });
  if (updateUrl) {
    syncSettingsUrl();
    audio.cueControl(
      `gesture-${mode}`,
      GESTURE_MODES.indexOf(mode) / (GESTURE_MODES.length - 1),
    );
  }
}

function setPerformanceParameter(property, value, defer = false) {
  settings[property] = normalizePerformanceParameter(property, value);
  performanceDirty = defer;
  if (!defer) applyPerformanceSettings(false);
  else applyPerformanceModel();
  midi?.invalidate();
  window.clearTimeout(scoreTimer);
  if (defer) scoreTimer = window.setTimeout(syncSettingsUrl, 180);
  else syncSettingsUrl();
}

function applyPerformanceSettings(updateUrl, model = true) {
  renderPerformanceControlValues(elements, settings);
  if (model) applyPerformanceModel();
  setGestureMode(settings.mode, false);
  if (updateUrl) syncSettingsUrl();
  syncFieldScoreOption(elements.fieldScore, seed, settings);
}

function applyPerformanceModel() {
  engine.set_ecology(settings.ecology);
  renderer.setStyle({
    glow: settings.glow,
    memory: settings.memory,
    core: 0.86 + settings.glow * 0.14,
  });
  audio.setTone(settings.tone);
  audio.setLevel(settings.level);
  audio.setPerformance(settings);
}

async function startExperience() {
  if (state.started) {
    await resumeSound();
    return;
  }
  if (state.starting) return;
  state.starting = true;
  try {
    await audio.start();
    audio.setLevel(Number(elements.volume.value) / 100);
    audio.wake();
    state.started = true;
    SOUND_START_EVENTS.forEach((eventName) => {
      window.removeEventListener(eventName, startExperience, { capture: true });
    });
  } catch (error) {
    if (["suspended", "interrupted"].includes(audio.state())) {
      return;
    }
    console.error(error);
    captureException(error, { stage: "audio_start" });
    elements.runtimeStatus.textContent = "Sound did not start. Check this tab’s audio permission and try again.";
  } finally {
    state.starting = false;
  }
}

async function resumeSound() {
  if (!state.started || !state.running || audio.state() === "running") return;
  try {
    await audio.resume();
  } catch (error) {
    console.warn("Could not resume audio", error);
    captureException(error, { stage: "audio_resume" });
  }
}

function finishPerformance() {
  state.ending = false;
  state.running = false;
  audio.finishFade();
  releaseInteractions();
}

let previousTime = performance.now() / 1000;
let accumulator = 0;
let fpsWindowStarted = performance.now();
let fpsFrameCount = 0;
let measuredFps = 0;

function frame(milliseconds) {
  if (performanceDirty) {
    performanceDirty = false;
    applyPerformanceSettings(false, false);
  }
  if (state.ending && audio.fadeFinished()) finishPerformance();
  midi?.tick();
  fpsFrameCount += 1;
  if (milliseconds - fpsWindowStarted >= 1000) {
    measuredFps = (fpsFrameCount * 1000) / (milliseconds - fpsWindowStarted);
    fpsFrameCount = 0;
    fpsWindowStarted = milliseconds;
  }
  const time = milliseconds / 1000;
  const elapsed = Math.min(0.05, Math.max(0, time - previousTime));
  previousTime = time;
  accumulator = advanceAccumulator(accumulator, elapsed, settings.flow, state.running);

  if (state.running) {
    let steps = 0;
    while (accumulator >= FIXED_STEP && steps < MAX_CATCH_UP_STEPS) {
      const interaction = computePointerInteraction(state.pointer, settings.gesture);
      engine.step(
        FIXED_STEP,
        state.pointer.x,
        state.pointer.y,
        interaction.influencing ? interaction.strength : 0,
        interaction.influencing ? interaction.twist : 0,
        state.settle,
      );
      decayPointerInteraction(state.pointer, FIXED_STEP);
      accumulator -= FIXED_STEP;
      steps += 1;
    }
  }

  const snapshot = engine.snapshot();
  const metrics = engine.metrics();
  const visualState = smoother.smooth(snapshot, metrics, elapsed);
  renderer.render(visualState.snapshot, visualState.metrics, time);
  const audibleInteraction = computePointerInteraction(state.pointer, settings.gesture);
  audio.setInteraction(
    {
      ...audibleInteraction,
      active: state.pointer.active,
      present: state.pointer.present,
      impulse: state.pointer.impulse,
      motion: state.pointer.motion,
    },
    state.pointer.x,
  );
  audio.update(metrics, engine.formations());
  if (
    shouldTriggerTransitionStrike(
      metrics[METRIC_FIELD.TRANSITION],
      state.previousTransition,
      state.running,
    )
  ) {
    audio.strike(metrics[METRIC_FIELD.TRANSITION], metrics[METRIC_FIELD.ENERGY]);
  }
  state.previousTransition = metrics[METRIC_FIELD.TRANSITION];
  requestAnimationFrame(frame);
}

function resetVisualSmoothing() {
  smoother.reset(engine.snapshot(), engine.metrics());
}

function spawn(x, y) {
  engine.spawn_at(x, y, 50);
  audio.strike(0.84, engine.metrics()[METRIC_FIELD.ENERGY], x);
}

function loadFieldScore(source) {
  const featuredUrl = new URL(source, window.location.href);
  const featuredSeed = parseSeed(featuredUrl);
  if (featuredSeed === null) return;

  releaseInteractions();
  window.clearTimeout(scoreTimer);
  performanceDirty = false;

  seed = featuredSeed;
  Object.assign(settings, parsePerformanceSettings(featuredUrl));
  engine = new Engine(seed, settings.population);
  resetVisualSmoothing();
  renderer.resetTrails();
  audio.reseed(seed);
  applyPerformanceSettings(false);
  window.history.replaceState({}, "", `${featuredUrl.pathname}${featuredUrl.search}`);
  idleControls.setOpen(false);
  if (state.started) audio.strike(0.7, engine.metrics()[METRIC_FIELD.ENERGY]);
}

function togglePause() {
  if (!canTogglePause(state)) return;
  state.running = !state.running;
  audio.setPaused(!state.running);
  midi?.invalidate();
}

function resetField() {
  releaseInteractions(false);
  engine.reset(seed);
  audio.reseed(seed);
  resetVisualSmoothing();
  renderer.resetTrails();
  audio.strike(0.62, 0.5);
}

function setSettle(source, down) {
  const transition = transitionSettle(settleSources, source, down);
  state.settle = transition.settling;
  if (transition.released) audio.strike(0.58, engine.metrics()[METRIC_FIELD.ENERGY]);
  midi?.invalidate();
}

function clearPointer() {
  pointerOwner = null;
  state.pointer.active = false;
  state.pointer.present = false;
  state.pointer.impulse = 0;
  state.pointer.motion = 0;
  elements.instrument.removeAttribute("data-active-gesture");
}

function releaseInteractions(resetMidi = true) {
  if (resetMidi) midi?.mapping.releaseAll();
  else midi?.mapping.releaseHolds();
  settleSources.clear();
  state.settle = false;
  clearPointer();
  midi?.invalidate();
}

function exposeDiagnostics() {
  window.confluon = Object.freeze({
    apiVersion: CONFLUON_API_VERSION,
    simulationContractVersion: SIMULATION_CONTRACT_VERSION,
    prepareCapture,
    beginCapture,
    captureAudioStream: () => audio.captureStream(),
    audioState: () => audio.state(),
    audioMeter: () => audio.meter(),
    audioResponse: () => audio.diagnostics(),
    renderer: () => renderer.kind,
    metrics: () => Array.from(engine.metrics()),
    particleCount: () => engine.particle_count(),
    fps: () => measuredFps,
    gestureMode: () => state.gestureMode,
    interaction: () => ({
      active: state.pointer.active,
      present: state.pointer.present,
      type: state.pointer.type,
      x: state.pointer.x,
      y: state.pointer.y,
      impulse: state.pointer.impulse,
      motion: state.pointer.motion,
      ...computePointerInteraction(state.pointer, settings.gesture),
    }),
    seed: () => seed,
    settings: () => ({ ...settings }),
    transport: () => ({
      running: state.running,
      settle: state.settle,
      started: state.started,
      ending: state.ending,
    }),
  });
}

async function prepareCapture() {
  if (state.ending) finishPerformance();
  midi?.disable();
  releaseInteractions();
  if (performanceDirty) {
    applyPerformanceSettings(false);
    performanceDirty = false;
  }
  await audio.start();
  audio.setLevel(settings.level);
  audio.setPaused(true);
  state.started = true;
  state.running = false;
  state.settle = false;
  state.pointer.active = false;
  state.pointer.present = false;
  state.pointer.impulse = 0;
  state.pointer.motion = 0;
  state.lastTapAt = -Infinity;
  state.lastPointerSpawnAt = -Infinity;
  state.previousTransition = 0;
  accumulator = 0;
  engine.reset(seed);
  resetVisualSmoothing();
  renderer.resetTrails();
  audio.reseed(seed);
  idleControls.setOpen(false);
  // Let the master reach silence before MediaRecorder starts. beginCapture()
  // then opens it with the normal slow attack on the first recorded frame.
  await new Promise((resolve) => window.setTimeout(resolve, 180));
  return {
    seed,
    renderer: renderer.kind,
    particles: engine.particle_count(),
    settings: { ...settings },
  };
}

function beginCapture() {
  previousTime = performance.now() / 1000;
  fpsWindowStarted = performance.now();
  fpsFrameCount = 0;
  measuredFps = 0;
  accumulator = 0;
  state.running = true;
  audio.setPaused(false);
  audio.wake();
}

function syncSettingsUrl() {
  syncUrlWithSettings(seed, settings);
  syncFieldScoreOption(elements.fieldScore, seed, settings);
}
