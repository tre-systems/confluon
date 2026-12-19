import { METRIC_FIELD, PARTICLE_FIELD, PARTICLE_STRIDE } from "../simulation-contract.js";
import { coverWorldScale } from "../viewport-projection.js";
import {
  clamp,
  clampStyle,
  deviceScale,
  energyOf,
  HALO_COLOURS,
  PARTICLE_SPRITE_VARIANTS,
  particleColour,
  particleVariation,
  resizeCanvas,
  speciesOf,
  toX,
  toY,
  TRAIL_COLOURS,
} from "./uniforms.js";

class TrailRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d", { alpha: true });
    this.previous = null;
    this.ready = false;
    this.memory = 0.42;
  }

  setMemory(memory) {
    this.memory = clamp(memory, 0, 1);
  }

  reset() {
    this.previous = null;
    this.ready = false;
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  render(snapshot, metrics, time) {
    const resized = resizeCanvas(this.canvas);
    const { context, canvas } = this;
    const worldScale = coverWorldScale(canvas.width, canvas.height);
    if (resized || !this.ready) {
      context.fillStyle = "rgb(4 6 9)";
      context.fillRect(0, 0, canvas.width, canvas.height);
      this.previous = null;
      this.ready = true;
    } else {
      context.globalCompositeOperation = "source-over";
      const fade =
        0.24 - this.memory * 0.19 + metrics[METRIC_FIELD.ACTIVITY] * 0.025;
      context.fillStyle = `rgba(4, 6, 9, ${fade})`;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }

    const glow = context.createRadialGradient(
      canvas.width * (0.48 + Math.sin(time * 0.031) * 0.035),
      canvas.height * (0.5 + Math.cos(time * 0.027) * 0.03),
      0,
      canvas.width * 0.5,
      canvas.height * 0.5,
      Math.max(canvas.width, canvas.height) * 0.62,
    );
    glow.addColorStop(
      0,
      `rgba(25, 67, 70, ${0.014 + metrics[METRIC_FIELD.COHERENCE] * 0.016})`,
    );
    glow.addColorStop(
      0.58,
      `rgba(58, 35, 30, ${0.007 + metrics[METRIC_FIELD.ENERGY] * 0.009})`,
    );
    glow.addColorStop(1, "rgba(4, 6, 9, 0)");
    context.fillStyle = glow;
    context.fillRect(0, 0, canvas.width, canvas.height);

    if (this.previous?.length === snapshot.length) {
      context.globalCompositeOperation = "lighter";
      context.lineCap = "round";
      for (
        let offset = 0;
        offset < snapshot.length;
        offset += PARTICLE_STRIDE * 2
      ) {
        const dx =
          snapshot[offset + PARTICLE_FIELD.X] -
          this.previous[offset + PARTICLE_FIELD.X];
        const dy =
          snapshot[offset + PARTICLE_FIELD.Y] -
          this.previous[offset + PARTICLE_FIELD.Y];
        if (Math.abs(dx) > 0.35 || Math.abs(dy) > 0.35) continue;
        const speed = snapshot[offset + PARTICLE_FIELD.SPEED];
        const packedEnergy = snapshot[offset + PARTICLE_FIELD.PACKED_SPECIES_ENERGY];
        const [red, green, blue] = TRAIL_COLOURS[speciesOf(packedEnergy)];
        const traceAlpha = (0.018 + speed * 0.11) * (0.42 + this.memory * 1.08);
        context.strokeStyle = `rgba(${red}, ${green}, ${blue}, ${traceAlpha})`;
        context.lineWidth = deviceScale() * (0.34 + speed * 0.5);
        context.beginPath();
        context.moveTo(
          toX(this.previous[offset + PARTICLE_FIELD.X], canvas.width, worldScale),
          toY(this.previous[offset + PARTICLE_FIELD.Y], canvas.height, worldScale),
        );
        context.lineTo(
          toX(snapshot[offset + PARTICLE_FIELD.X], canvas.width, worldScale),
          toY(snapshot[offset + PARTICLE_FIELD.Y], canvas.height, worldScale),
        );
        context.stroke();
      }
    }
    context.globalCompositeOperation = "source-over";
    if (this.previous?.length !== snapshot.length) {
      this.previous = new Float32Array(snapshot.length);
    }
    this.previous.set(snapshot);
  }
}

export class CanvasRenderer {
  constructor(canvas, trailCanvas, context = canvas.getContext("2d", { alpha: true })) {
    if (!context) throw new Error("Canvas 2D is unavailable");
    this.canvas = canvas;
    this.context = context;
    this.kind = "CANVAS";
    this.trails = new TrailRenderer(trailCanvas);
    this.spriteScale = 0;
    this.sprites = [];
    this.visualGlow = 1;
    this.visualCore = 1;
  }

  resetTrails() {
    this.trails.reset();
  }

  setStyle(style) {
    const { visualGlow, visualCore, memory } = clampStyle(style);
    this.visualGlow = visualGlow;
    this.visualCore = visualCore;
    this.trails.setMemory(memory);
  }

  render(snapshot, metrics, time) {
    resizeCanvas(this.canvas);
    this.trails.render(snapshot, metrics, time);
    const { context, canvas } = this;
    const worldScale = coverWorldScale(canvas.width, canvas.height);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.globalCompositeOperation = "lighter";

    context.save();
    context.filter = `blur(${Math.round(5 * deviceScale())}px)`;
    for (let species = 0; species < 3; species += 1) {
      const [red, green, blue] = HALO_COLOURS[species];
      context.fillStyle = `rgba(${red}, ${green}, ${blue}, ${0.012 * this.visualGlow})`;
      context.beginPath();
      for (let offset = 0; offset < snapshot.length; offset += PARTICLE_STRIDE) {
        if (
          speciesOf(snapshot[offset + PARTICLE_FIELD.PACKED_SPECIES_ENERGY]) !==
          species
        ) {
          continue;
        }
        const x = toX(snapshot[offset + PARTICLE_FIELD.X], canvas.width, worldScale);
        const y = toY(snapshot[offset + PARTICLE_FIELD.Y], canvas.height, worldScale);
        const radius = (11 + species * 2.2) * deviceScale();
        context.moveTo(x + radius, y);
        context.arc(x, y, radius, 0, Math.PI * 2);
      }
      context.fill();
    }
    context.restore();

    this.ensureSprites();

    for (let offset = 0; offset < snapshot.length; offset += PARTICLE_STRIDE) {
      const x = toX(snapshot[offset + PARTICLE_FIELD.X], canvas.width, worldScale);
      const y = toY(snapshot[offset + PARTICLE_FIELD.Y], canvas.height, worldScale);
      const packedEnergy = snapshot[offset + PARTICLE_FIELD.PACKED_SPECIES_ENERGY];
      const species = speciesOf(packedEnergy);
      const energy = energyOf(packedEnergy);
      const speed = snapshot[offset + PARTICLE_FIELD.SPEED];
      const breath = 0.5 + 0.5 * Math.sin(time * 0.57 + offset * 0.0925);
      const particleIndex = offset / PARTICLE_STRIDE;
      const variant = particleIndex % PARTICLE_SPRITE_VARIANTS;
      const sizeSeed = particleVariation(particleIndex, 3);
      const radiusVariation = 0.62 + Math.pow(sizeSeed, 1.35) * 0.8;
      const pulse = 0.91 + breath * 0.14;
      const radius =
        (1.9 +
          speed * 1.1 +
          breath * metrics[METRIC_FIELD.COHERENCE] * 0.42) *
        deviceScale() *
        radiusVariation;
      const diameter = radius * (5.4 + energy * 0.4 + speed * 0.25) * this.visualCore;
      context.globalAlpha = pulse;
      context.drawImage(
        this.sprites[species][variant],
        x - diameter / 2,
        y - diameter / 2,
        diameter,
        diameter,
      );
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
  }

  ensureSprites() {
    const scale = deviceScale();
    if (scale === this.spriteScale) return;
    this.spriteScale = scale;
    this.sprites = [0, 1, 2].map((species) =>
      Array.from({ length: PARTICLE_SPRITE_VARIANTS }, (_, variant) => {
        const sprite = document.createElement("canvas");
        sprite.width = Math.ceil(22 * scale);
        sprite.height = sprite.width;
        const spriteContext = sprite.getContext("2d");
        const centre = sprite.width / 2;
        const hue = particleVariation(variant, 11);
        const luminosity = 0.4 + Math.pow(particleVariation(variant, 29), 0.78) * 0.96;
        const character = particleVariation(variant, 47);
        const [red, green, blue] = particleColour(species, hue);
        const gradient = spriteContext.createRadialGradient(centre, centre, 0, centre, centre, centre);
        gradient.addColorStop(0, `rgba(244, 255, 250, ${Math.min(1, 0.82 + luminosity * 0.13)})`);
        gradient.addColorStop(0.055 + character * 0.025, `rgba(244, 255, 250, ${0.72 + luminosity * 0.12})`);
        gradient.addColorStop(0.14 + character * 0.035, `rgba(${red}, ${green}, ${blue}, ${0.46 + luminosity * 0.28})`);
        gradient.addColorStop(0.42 + character * 0.08, `rgba(${red}, ${green}, ${blue}, ${0.12 + luminosity * 0.14})`);
        gradient.addColorStop(0.78, `rgba(${red}, ${green}, ${blue}, ${0.018 + luminosity * 0.03})`);
        gradient.addColorStop(1, `rgba(${red}, ${green}, ${blue}, 0)`);
        spriteContext.fillStyle = gradient;
        spriteContext.fillRect(0, 0, sprite.width, sprite.height);
        return sprite;
      }),
    );
  }
}

export function createCanvasRenderer(interactionCanvas, trailCanvas) {
  trailCanvas.style.display = "";
  let displayCanvas = interactionCanvas;
  let context = displayCanvas.getContext("2d", { alpha: true });

  if (!context) {
    displayCanvas = interactionCanvas.parentElement?.querySelector(".fallback-field");
    if (!displayCanvas) {
      displayCanvas = document.createElement("canvas");
      displayCanvas.className = "fallback-field";
      displayCanvas.setAttribute("aria-hidden", "true");
      interactionCanvas.before(displayCanvas);
    }
    interactionCanvas.style.opacity = "0";
    context = displayCanvas.getContext("2d", { alpha: true });
  }

  return new CanvasRenderer(displayCanvas, trailCanvas, context);
}
