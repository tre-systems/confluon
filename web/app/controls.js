import {
  parsePerformanceSettings,
  parseSeed,
  scoreSignature,
} from "../performance-state.js";
import { clientPointToWorld } from "../viewport-projection.js";
import {
  IDLE_CONTROLS_MS,
  SETTING_LABEL_SPECS,
  settingWord,
  sliderProgress,
  SOUND_START_EVENTS,
  strikeStrengthForMode,
  updatePointerMotion,
} from "./state.js";

export function queryInstrumentElements(root = document) {
  return {
    instrument: root.querySelector("#instrument"),
    field: root.querySelector("#field"),
    traces: root.querySelector("#traces"),
    controls: root.querySelector("#controls"),
    controlsToggle: root.querySelector("#controls-toggle"),
    fieldScore: root.querySelector("#field-score"),
    volume: root.querySelector("#volume"),
    population: root.querySelector("#population"),
    populationLabel: root.querySelector("#population-label"),
    ecology: root.querySelector("#ecology"),
    flow: root.querySelector("#flow"),
    gesture: root.querySelector("#gesture"),
    glow: root.querySelector("#glow"),
    memory: root.querySelector("#memory"),
    tone: root.querySelector("#tone"),
    ecologyLabel: root.querySelector("#ecology-label"),
    flowLabel: root.querySelector("#flow-label"),
    gestureLabel: root.querySelector("#gesture-label"),
    glowLabel: root.querySelector("#glow-label"),
    memoryLabel: root.querySelector("#memory-label"),
    toneLabel: root.querySelector("#tone-label"),
    gestureModes: Array.from(root.querySelectorAll("[data-gesture]")),
    runtimeStatus: root.querySelector("#runtime-status"),
  };
}

export function installViewportSizing() {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    navigator.standalone === true;
  document.documentElement.classList.toggle("standalone-display", standalone);
  if (standalone) return;

  const syncHeight = () => {
    document.documentElement.style.setProperty("--viewport-height", `${window.innerHeight}px`);
  };
  syncHeight();
  window.addEventListener("resize", syncHeight, { passive: true });
  window.visualViewport?.addEventListener("resize", syncHeight, { passive: true });
}

export function eventPoint(field, event) {
  const rect = field.getBoundingClientRect();
  const point = clientPointToWorld(event.clientX, event.clientY, rect);
  return {
    ...point,
    inside:
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom,
  };
}

export function updateRangeProgress(control) {
  control.style.setProperty(
    "--range-fill",
    `${sliderProgress(control.value, control.min, control.max)}%`,
  );
}

export function renderSettingLabels(elements, settings) {
  const labelPairs = [
    [elements.ecology, elements.ecologyLabel],
    [elements.flow, elements.flowLabel],
    [elements.gesture, elements.gestureLabel],
    [elements.glow, elements.glowLabel],
    [elements.memory, elements.memoryLabel],
    [elements.tone, elements.toneLabel],
    [elements.population, elements.populationLabel],
  ];

  SETTING_LABEL_SPECS.forEach((spec, index) => {
    const [control, label] = labelPairs[index];
    label.textContent = settingWord(settings[spec.key], spec.thresholds, spec.words);
    control.setAttribute("aria-valuetext", label.textContent.toLowerCase());
  });

  [
    elements.volume,
    elements.ecology,
    elements.flow,
    elements.gesture,
    elements.glow,
    elements.memory,
    elements.tone,
    elements.population,
  ].forEach(updateRangeProgress);
}

export function renderPerformanceControlValues(elements, settings) {
  elements.ecology.value = String(Math.round(settings.ecology * 100));
  elements.flow.value = String(Math.round(settings.flow * 100));
  elements.gesture.value = String(Math.round(settings.gesture * 100));
  elements.glow.value = String(Math.round(settings.glow * 100));
  elements.memory.value = String(Math.round(settings.memory * 100));
  elements.tone.value = String(Math.round(settings.tone * 100));
  elements.volume.value = String(Math.round(settings.level * 100));
  elements.population.value = String(settings.population);
  renderSettingLabels(elements, settings);
}

export function syncFieldScoreOption(fieldScore, seed, settings) {
  const current = scoreSignature(seed, settings);
  const featured = Array.from(fieldScore.options).find((option) => {
    if (!option.value) return false;
    const url = new URL(option.value, window.location.href);
    const featuredSeed = parseSeed(url);
    return (
      featuredSeed !== null &&
      scoreSignature(featuredSeed, parsePerformanceSettings(url)) === current
    );
  });
  fieldScore.value = featured?.value ?? "";
}

export function createIdleControls(elements) {
  let idleTimer;
  const wake = () => {
    elements.controls.classList.remove("idle-hidden");
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      if (elements.controlsToggle.getAttribute("aria-expanded") !== "true") {
        elements.controls.classList.add("idle-hidden");
      }
    }, IDLE_CONTROLS_MS);
  };
  const setOpen = (open) => {
    elements.controls.classList.toggle("collapsed", !open);
    elements.controlsToggle.setAttribute("aria-expanded", String(open));
    elements.controlsToggle.setAttribute("aria-label", open ? "Hide controls" : "Show controls");
    elements.controlsToggle.setAttribute("aria-controls", "controls-body");
    wake();
  };
  return { wake, setOpen };
}

export function bindInstrumentControls({
  elements,
  state,
  idleControls,
  pointerOwnership,
  handlers,
}) {
  const configurePointerGesture = (event) => {
    const mode = event.altKey ? "divide" : event.shiftKey ? "orbit" : state.gestureMode;
    state.pointer.mode = mode;
    elements.instrument.dataset.activeGesture = mode;
  };
  const updateFromEvent = (event, trackMotion) =>
    updatePointerMotion(
      state.pointer,
      eventPoint(elements.field, event),
      event.timeStamp,
      event.pointerType,
      trackMotion,
    );

  SOUND_START_EVENTS.forEach((eventName) => {
    window.addEventListener(eventName, handlers.startExperience, { capture: true, passive: true });
  });
  elements.controlsToggle.addEventListener("click", () => {
    idleControls.setOpen(elements.controlsToggle.getAttribute("aria-expanded") !== "true");
  });
  elements.fieldScore.addEventListener("change", () => {
    if (!elements.fieldScore.value) return;
    handlers.loadFieldScore(elements.fieldScore.value);
  });

  document.addEventListener("pointerdown", (event) => {
    if (
      elements.controlsToggle.getAttribute("aria-expanded") === "true" &&
      !elements.controls.contains(event.target)
    ) {
      idleControls.setOpen(false);
    }
  });

  ["pointermove", "pointerdown", "keydown", "wheel"].forEach((eventName) => {
    window.addEventListener(eventName, idleControls.wake, { passive: true });
  });
  ["pointerup", "touchend", "click", "keydown"].forEach((eventName) => {
    window.addEventListener(eventName, handlers.resumeSound, { capture: true, passive: true });
  });

  idleControls.wake();

  elements.gestureModes.forEach((button) => {
    button.addEventListener("click", () => handlers.setGestureMode(button.dataset.gesture));
  });

  [
    elements.ecology,
    elements.flow,
    elements.gesture,
    elements.glow,
    elements.memory,
    elements.tone,
  ].forEach((control) => {
    control.addEventListener("input", () => {
      handlers.setParameter(control.id, Number(control.value) / 100);
      handlers.cueControl(control.id, Number(control.value) / Number(control.max));
    });
  });

  elements.field.addEventListener("pointerenter", (event) => {
    if (pointerOwnership.get() !== null) return;
    if (event.pointerType === "touch") return;
    updateFromEvent(event, false);
    state.pointer.present = true;
  });

  elements.field.addEventListener("pointerdown", (event) => {
    pointerOwnership.set(`pointer:${event.pointerId}`);
    const point = updateFromEvent(event, false);
    state.pointer.active = true;
    state.pointer.present = true;
    state.pointer.impulse = 1;
    state.pointer.downX = point.x;
    state.pointer.downY = point.y;
    state.pointer.downAt = performance.now();
    configurePointerGesture(event);
    elements.field.setPointerCapture(event.pointerId);
  });

  elements.field.addEventListener("pointermove", (event) => {
    const owner = pointerOwnership.get();
    if (owner !== null && owner !== `pointer:${event.pointerId}`) return;
    if (event.pointerType === "touch" && !state.pointer.active) return;
    updateFromEvent(event, true);
    state.pointer.present = true;
    if (state.pointer.active) configurePointerGesture(event);
  });

  elements.field.addEventListener("pointerup", (event) => {
    if (pointerOwnership.get() !== `pointer:${event.pointerId}`) return;
    pointerOwnership.set(null);
    const point = updateFromEvent(event, true);
    const duration = performance.now() - state.pointer.downAt;
    const travel = Math.hypot(point.x - state.pointer.downX, point.y - state.pointer.downY);
    state.pointer.active = false;
    state.pointer.present = event.pointerType !== "touch" && point.inside;
    elements.instrument.removeAttribute("data-active-gesture");
    if (duration > 90 || travel > 0.025) {
      handlers.strikeOnRelease(strikeStrengthForMode(state.pointer.mode), point.x);
    }
    if (event.pointerType !== "mouse" && duration < 230 && travel < 0.055) {
      const now = performance.now();
      const closeToLastTap = Math.hypot(point.x - state.lastTapX, point.y - state.lastTapY) < 0.16;
      if (now - state.lastTapAt < 330 && closeToLastTap) {
        handlers.spawn(point.x, point.y);
        state.lastTapAt = -Infinity;
        state.lastPointerSpawnAt = now;
      } else {
        state.lastTapAt = now;
        state.lastTapX = point.x;
        state.lastTapY = point.y;
      }
    }
  });

  elements.field.addEventListener("pointerleave", (event) => {
    const owner = pointerOwnership.get();
    if (owner !== null && owner !== `pointer:${event.pointerId}`) return;
    if (event.pointerType === "touch" || !state.pointer.active) {
      state.pointer.present = false;
    }
  });
  elements.field.addEventListener("pointercancel", (event) => {
    if (pointerOwnership.get() === `pointer:${event.pointerId}`) handlers.clearPointer();
  });
  elements.field.addEventListener("dblclick", (event) => {
    // Chromium emits a compatibility dblclick after a native double-tap.
    // The pointer path above has already seeded that gesture.
    if (performance.now() - state.lastPointerSpawnAt < 450) return;
    const point = eventPoint(elements.field, event);
    handlers.spawn(point.x, point.y);
  });
  ["contextmenu", "selectstart", "dragstart"].forEach((eventName) => {
    elements.field.addEventListener(eventName, (event) => event.preventDefault());
  });

  elements.population.addEventListener("change", () => {
    handlers.setPopulation(Number(elements.population.value));
  });
  elements.volume.addEventListener("input", () => {
    handlers.setParameter("level", Number(elements.volume.value) / 100);
  });

  window.addEventListener("keydown", (event) => {
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("input, select, button, textarea, [contenteditable=true]")
    ) return;
    if (event.repeat && event.code !== "KeyS") return;
    if (event.code === "Space") {
      event.preventDefault();
      handlers.togglePause();
    } else if (event.code === "KeyR") {
      handlers.resetField();
    } else if (event.code === "KeyS") {
      handlers.setSettle("keyboard", true);
    } else if (event.code === "KeyG") {
      handlers.setGestureMode("gather");
    } else if (event.code === "KeyO") {
      handlers.setGestureMode("orbit");
    } else if (event.code === "KeyD") {
      handlers.setGestureMode("divide");
    } else if (event.code === "Escape") {
      idleControls.setOpen(false);
    }
  });

  window.addEventListener("keyup", (event) => {
    if (event.code === "KeyS") handlers.setSettle("keyboard", false);
  });

  window.addEventListener("blur", () => {
    handlers.releaseInteractions();
  });
  window.addEventListener("pagehide", handlers.onPageHide);
  document.addEventListener("visibilitychange", handlers.onVisibilityChange);
}
