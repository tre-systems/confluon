import { METRIC_FIELD } from "../simulation-contract.js";

export const UNIFORM_FLOAT_COUNT = 16;
export const PARTICLE_SPRITE_VARIANTS = 24;

export const SPECIES_COLOURS = [
  [43, 177, 185],
  [235, 83, 49],
  [177, 116, 221],
];
export const TRAIL_COLOURS = SPECIES_COLOURS.map((colour) => scaleColour(colour, 0.7));
export const HALO_COLOURS = SPECIES_COLOURS.map((colour) => scaleColour(colour, 0.72));
const PARTICLE_COLOUR_RANGES = [
  [[14, 240, 199], [56, 156, 255]],
  [[255, 46, 14], [255, 163, 26]],
  [[133, 87, 255], [255, 77, 199]],
];

export function packRenderUniforms(
  uniforms,
  { projectionX, projectionY, time, dt, metrics, visualGlow, visualCore, memory },
) {
  uniforms[0] = projectionX;
  uniforms[1] = projectionY;
  uniforms[2] = time;
  uniforms[3] = dt;
  uniforms[4] = metrics[METRIC_FIELD.COHERENCE];
  uniforms[5] = metrics[METRIC_FIELD.DENSITY];
  uniforms[6] = metrics[METRIC_FIELD.ENCOUNTERS] ?? 0;
  uniforms[7] = metrics[METRIC_FIELD.ACTIVITY];
  uniforms[8] = metrics[METRIC_FIELD.ENERGY];
  uniforms[9] = visualGlow;
  uniforms[10] = visualCore;
  uniforms[11] = memory;
  uniforms[12] = metrics[METRIC_FIELD.TRANSITION] ?? 0;
  return uniforms;
}

export function clampStyle({ glow, memory, core }) {
  return {
    visualGlow: clamp(glow, 0.45, 1.55),
    visualCore: clamp(core, 0.65, 1.45),
    memory: clamp(memory, 0, 1),
  };
}

export function computeFrameDelta(lastTime, time) {
  return lastTime > 0 ? Math.min(0.1, Math.max(0, time - lastTime)) : 1 / 60;
}

export function speciesOf(packedEnergy) {
  return Math.max(0, Math.min(2, Math.floor(packedEnergy)));
}

export function energyOf(packedEnergy) {
  return Math.max(0, Math.min(0.999, packedEnergy - speciesOf(packedEnergy)));
}

export function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, Number(value)));
}

export function scaleColour(colour, brightness) {
  return colour.map((channel) => Math.round(Math.min(255, channel * brightness)));
}

export function particleColour(species, variation) {
  const [start, end] = PARTICLE_COLOUR_RANGES[species];
  return start.map((channel, index) =>
    Math.round(Math.min(255, channel + (end[index] - channel) * variation)),
  );
}

export function particleVariation(index, salt = 0) {
  let value = Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b);
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d);
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b);
  value ^= value >>> 16;
  return (value >>> 0) / 0xffffffff;
}

export function toX(value, width, worldScale) {
  return width * 0.5 + value * worldScale;
}

export function toY(value, height, worldScale) {
  return height * 0.5 - value * worldScale;
}

export function deviceScale() {
  return Math.min(window.devicePixelRatio || 1, 2);
}

export function resizeCanvas(canvas) {
  const scale = deviceScale();
  const width = Math.max(1, Math.floor(canvas.clientWidth * scale));
  const height = Math.max(1, Math.floor(canvas.clientHeight * scale));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    return true;
  }
  return false;
}
