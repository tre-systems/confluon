import {
  FORMATION_FIELD,
  FORMATION_STRIDE,
  METRIC_FIELD,
} from "../simulation-contract.js";

export const PARTIALS = [1, 1.25, 1.5, 2, 2.5, 3];
export const SCALE = [0, 2, 5, 7, 9, 12, 14, 17];
export const ROOT_STEPS = [0, 2, 5, 7, 9, 12];
export const MASTER_LEVEL = 0.52;
export const CONTROL_STEPS = {
  ecology: 2,
  flow: 5,
  gesture: 7,
  glow: 9,
  memory: 12,
  tone: 14,
  population: 17,
  "gesture-gather": 5,
  "gesture-orbit": 9,
  "gesture-divide": 2,
};

export function clampPan(pan) {
  return Math.max(-0.92, Math.min(0.92, pan * 0.92));
}

export function torusDistance(ax, ay, bx, by) {
  let dx = Math.abs(ax - bx);
  let dy = Math.abs(ay - by);
  if (dx > 1) dx = 2 - dx;
  if (dy > 1) dy = 2 - dy;
  return Math.hypot(dx, dy);
}

export function normalizePerformance(settings) {
  return {
    ecology: Number(settings.ecology) || 1,
    flow: Number(settings.flow) || 1,
    gesture: Number(settings.gesture) || 1,
    glow: Number(settings.glow) || 1,
    memory: Number(settings.memory) || 0,
  };
}

export function normalizeInteraction(interaction, pan = 0) {
  return {
    influencing: Boolean(interaction.influencing),
    active: Boolean(interaction.active),
    present: Boolean(interaction.present),
    strength: Number(interaction.strength) || 0,
    twist: Number(interaction.twist) || 0,
    impulse: Number(interaction.impulse) || 0,
    motion: Number(interaction.motion) || 0,
    pan: clampPan(pan),
  };
}

export function computeContactTerms(contact) {
  const pressure = Math.min(
    1,
    Math.abs(contact.strength) / 2.4 + Math.abs(contact.twist) / 1.18,
  );
  const motion = Math.min(1, contact.motion / 4);
  const presence = contact.influencing ? Math.min(1, 0.25 + pressure) : 0;
  return { pressure, motion, presence };
}

export function computeTargetRoot(energy, formationCount) {
  const formation = Math.max(0, Math.round(formationCount) - 1);
  const rootStep = ROOT_STEPS[formation % ROOT_STEPS.length];
  return 45 * Math.pow(2, rootStep / 12) * (0.985 + energy * 0.03);
}

export function computePadVoiceParams(
  index,
  currentRoot,
  { coherence, activity, density, encounters, tone, contactPressure, now },
) {
  const hierarchy = 1 / Math.pow(index + 1, 0.62);
  const spectralTilt = 0.78 + tone * (0.3 + index * 0.055);
  return {
    frequency: currentRoot * PARTIALS[index],
    detune: (index - 2.5) * (2.1 + encounters * 0.85 + contactPressure * 0.18),
    level:
      (0.012 + hierarchy * (0.04 + coherence * 0.038) * (0.72 + density * 0.38)) *
      (1 - activity * 0.12) *
      spectralTilt,
    pan: Math.sin(now * (0.037 + index * 0.006) + index * 1.7) * (0.22 + activity * 0.42),
  };
}

export function computeFieldModulation({
  currentRoot,
  energy,
  coherence,
  activity,
  density,
  encounters,
  tone,
  performance,
  contact,
  now,
}) {
  const { pressure: contactPressure, motion: contactMotion, presence: contactPresence } =
    computeContactTerms(contact);
  const halo = Math.max(0, Math.min(1, (performance.glow - 0.45) / 1.1));
  const memory = Math.max(0, Math.min(1, performance.memory));
  const toneScale = 0.62 + tone * 0.86;
  const ambientPan = Math.sin(now * 0.043) * (0.14 + coherence * 0.24);

  return {
    contactPressure,
    contactMotion,
    contactPresence,
    subFrequency: Math.max(36, Math.min(120, currentRoot * 0.5)),
    subGain: 0.026 + density * 0.032 + coherence * 0.018,
    padFilterFrequency:
      (520 +
        density * 1650 +
        activity * 1100 +
        encounters * 620 +
        contactPressure * 720 +
        contactMotion * 280) *
      toneScale,
    padFilterQ: 0.8 + energy * 2.4,
    fieldPan: ambientPan * (1 - contactPresence * 0.28) + contact.pan * contactPresence * 0.28,
    masterFilterFrequency: 1400 + tone * 3600 + activity * 900,
    noiseFilterFrequency: (260 + density * 1250 + energy * 760) * (0.58 + tone * 0.92),
    noiseGain:
      0.006 +
      activity * 0.026 * (1 - coherence * 0.42) +
      encounters * 0.012 +
      contactPressure * 0.008 +
      contactMotion * 0.007,
    shimmerGain: 0.05 + coherence * 0.16 + tone * 0.08 + halo * 0.035 + contactPressure * 0.018,
    delayTime: 0.43 + (1 - coherence) * 0.42 + memory * 0.08,
    delayFeedback: 0.23 + activity * 0.2 + encounters * 0.07 + memory * 0.09 + contactMotion * 0.025,
    reverbGain: 0.36 + coherence * 0.2 + halo * 0.07 + memory * 0.04,
  };
}

export function parseFormations(formations) {
  const incoming = [];
  for (
    let offset = 0;
    offset + FORMATION_STRIDE - 1 < formations.length;
    offset += FORMATION_STRIDE
  ) {
    incoming.push({
      x: formations[offset + FORMATION_FIELD.X],
      y: formations[offset + FORMATION_FIELD.Y],
      share: formations[offset + FORMATION_FIELD.SIZE_SHARE],
      species: Math.max(
        0,
        Math.min(2, Math.round(formations[offset + FORMATION_FIELD.SPECIES])),
      ),
    });
  }
  return incoming;
}

export function matchFormations(tracked, incoming, now, maxDistance = 0.34, releaseAfter = 0.7) {
  const matched = new Set();
  for (const track of tracked) {
    let best = -1;
    let bestDistance = maxDistance;
    for (let index = 0; index < incoming.length; index += 1) {
      if (matched.has(index)) continue;
      const candidate = incoming[index];
      if (candidate.species !== track.species) continue;
      const distance = torusDistance(track.x, track.y, candidate.x, candidate.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }
    if (best >= 0) {
      const candidate = incoming[best];
      matched.add(best);
      track.x = candidate.x;
      track.y = candidate.y;
      track.share = candidate.share;
      track.lastSeen = now;
    }
  }

  const kept = [];
  const released = [];
  for (const track of tracked) {
    if (now - track.lastSeen < releaseAfter) kept.push(track);
    else released.push(track);
  }
  const unmatched = incoming.filter((_, index) => !matched.has(index));
  return { kept, released, unmatched };
}

export function formationFrequency(currentRoot, track) {
  const semitones = SCALE[track.degree] + (track.species === 2 ? 12 : track.species === 1 ? 7 : 0);
  return currentRoot * 2 * Math.pow(2, semitones / 12);
}

export function computeFormationVoiceParams(currentRoot, track, metrics, tone, paused) {
  const frequency = formationFrequency(currentRoot, track);
  const level =
    Math.pow(track.share, 0.72) *
    (0.045 + metrics[METRIC_FIELD.COHERENCE] * 0.02);
  return {
    frequency,
    partnerFrequency: frequency * 2.003,
    filterFrequency: frequency * (2.2 + tone * 2.6) * (0.8 + (track.y + 1) * 0.35),
    gain: paused ? 0.0001 : level,
    pan: clampPan(track.x),
  };
}

export function computeFieldNoteParams(currentRoot, metrics, formations, random) {
  const [energy, coherence, activity, density, formationCount, , encounters = 0] = metrics;
  const walk = Math.floor(random() * Math.min(SCALE.length, 4 + Math.round(density * 4)));
  const octave = formationCount > 4 && random() > 0.62 ? 12 : 0;
  const semitones = SCALE[walk] + octave;
  const frequency = currentRoot * 2 * Math.pow(2, semitones / 12);
  const peak =
    0.045 + coherence * 0.038 + activity * 0.024 + encounters * 0.016 + random() * 0.018;
  const duration = 3.4 + (1 - activity) * 3.2 + random() * 1.8;
  // Sparse tones speak from a visible formation when one exists, so the ear
  // is drawn to the same places as the eye.
  let pan = (random() * 2 - 1) * (0.46 + activity * 0.35);
  if (formations.length >= FORMATION_STRIDE) {
    const which =
      Math.floor(random() * (formations.length / FORMATION_STRIDE)) *
      FORMATION_STRIDE;
    pan = clampPan(
      formations[which + FORMATION_FIELD.X] + (random() - 0.5) * 0.2,
    );
  }
  return {
    frequency: frequency * (0.995 + energy * 0.01),
    peak,
    duration,
    pan,
  };
}

export function computeNextNoteDelay(metrics, flowSetting, random) {
  const [, , activity, density, , , encounters = 0] = metrics;
  const space = 1.55 - activity * 0.46 - density * 0.24 - encounters * 0.3 + random() * 0.55;
  const flow = 0.88 + flowSetting * 0.12;
  return Math.max(0.72, space / flow);
}

export function computeControlCue(kind, value, currentRoot, tone) {
  const position = Math.max(0, Math.min(1, Number(value) || 0));
  const semitones = (CONTROL_STEPS[kind] ?? 7) + (position - 0.5) * 2;
  const frequency = currentRoot * 2 * Math.pow(2, semitones / 12);
  return {
    kind,
    position,
    frequency,
    filterFrequency: frequency * (3.2 + tone * 1.8),
    pan: (position - 0.5) * 0.5,
  };
}
