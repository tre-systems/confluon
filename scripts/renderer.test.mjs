import assert from "node:assert/strict";
import test from "node:test";
import {
  clampStyle,
  computeFrameDelta,
  energyOf,
  HALO_COLOURS,
  particleColour,
  particleVariation,
  scaleColour,
  speciesOf,
  toX,
  toY,
  TRAIL_COLOURS,
  UNIFORM_FLOAT_COUNT,
  packRenderUniforms,
} from "../web/renderer/uniforms.js";
import {
  bloomShader,
  depositShader,
  FIELD_FORMAT,
  fieldShader,
  finalShader,
  HDR_FORMAT,
  particleShader,
  sceneShader,
  trailShader,
} from "../web/renderer/shaders.js";
import { shouldReportDeviceLost } from "../web/renderer/webgpu.js";

test("packRenderUniforms fills every WGSL uniform slot in contract order", () => {
  const buffer = new Float32Array(UNIFORM_FLOAT_COUNT);
  const metrics = [0.2, 0.3, 0.4, 0.5, 6, 0.7, 0.8];
  const result = packRenderUniforms(buffer, {
    projectionX: 1,
    projectionY: 1.6,
    time: 12.5,
    dt: 1 / 60,
    metrics,
    visualGlow: 1.2,
    visualCore: 0.95,
    memory: 0.64,
  });

  assert.equal(result, buffer);
  assert.equal(buffer.length, 16);
  assert.deepEqual(
    Array.from(buffer.slice(0, 13)).map((value) => Number(value.toFixed(6))),
    [
      1,
      1.6,
      12.5,
      Number((1 / 60).toFixed(6)),
      0.3, // coherence
      0.5, // density
      0.8, // encounters
      0.4, // activity
      0.2, // energy
      1.2, // visual_glow
      0.95, // visual_core
      0.64, // memory
      0.7, // transition
    ],
  );
  // Trailing alignment padding remains zeroed.
  assert.deepEqual(Array.from(buffer.slice(13)), [0, 0, 0]);
});

test("packRenderUniforms defaults optional encounter and transition metrics to zero", () => {
  const buffer = new Float32Array(UNIFORM_FLOAT_COUNT);
  packRenderUniforms(buffer, {
    projectionX: 1,
    projectionY: 1,
    time: 0,
    dt: 1 / 60,
    metrics: [0.1, 0.2, 0.3, 0.4, 1],
    visualGlow: 1,
    visualCore: 1,
    memory: 0.42,
  });
  assert.equal(buffer[6], 0);
  assert.equal(buffer[12], 0);
});

test("clampStyle and computeFrameDelta enforce renderer bounds", () => {
  assert.deepEqual(clampStyle({ glow: 9, memory: -1, core: 0.1 }), {
    visualGlow: 1.55,
    visualCore: 0.65,
    memory: 0,
  });
  assert.deepEqual(clampStyle({ glow: 0.1, memory: 2, core: 3 }), {
    visualGlow: 0.45,
    visualCore: 1.45,
    memory: 1,
  });
  assert.equal(computeFrameDelta(0, 10), 1 / 60);
  assert.equal(computeFrameDelta(10, 9), 0);
  assert.equal(computeFrameDelta(10, 10.025).toFixed(3), "0.025");
  assert.equal(computeFrameDelta(10, 20), 0.1);
});

test("particle decoding, variation, colours, and screen mapping stay bounded and deterministic", () => {
  assert.equal(speciesOf(-1), 0);
  assert.equal(speciesOf(0.84), 0);
  assert.equal(speciesOf(1.42), 1);
  assert.equal(speciesOf(2.999), 2);
  assert.equal(speciesOf(5.2), 2);

  assert.equal(energyOf(1.42).toFixed(2), "0.42");
  assert.equal(energyOf(0.9999), 0.999);
  assert.equal(energyOf(-0.2), 0);

  assert.equal(particleVariation(7, 11), particleVariation(7, 11));
  assert.notEqual(particleVariation(7, 11), particleVariation(8, 11));
  for (let index = 0; index < 32; index += 1) {
    const value = particleVariation(index, 3);
    assert.ok(value >= 0 && value <= 1);
  }

  for (let species = 0; species < 3; species += 1) {
    const low = particleColour(species, 0);
    const high = particleColour(species, 1);
    assert.ok([...low, ...high].every((channel) => channel >= 0 && channel <= 255));
  }
  assert.deepEqual(scaleColour([200, 300, 400], 0.8), [160, 240, 255]);
  assert.equal(TRAIL_COLOURS.length, 3);
  assert.equal(HALO_COLOURS.length, 3);

  assert.equal(toX(0, 1280, 640), 640);
  assert.equal(toX(1, 1280, 640), 1280);
  assert.equal(toY(0, 800, 640), 400);
  assert.equal(toY(1, 800, 640), -240);
});

test("WGSL shader bundle exposes every pipeline entry point and matching uniform struct", () => {
  assert.equal(FIELD_FORMAT, "rgba16float");
  assert.equal(HDR_FORMAT, "rgba16float");
  const expected = [
    [fieldShader, ["field_vs", "field_fs"]],
    [trailShader, ["decay_vs", "decay_fs"]],
    [depositShader, ["deposit_vs", "deposit_fs"]],
    [sceneShader, ["scene_vs", "scene_fs"]],
    [particleShader, ["particle_vs", "particle_fs"]],
    [bloomShader, ["fullscreen_vs", "extract_fs", "blur_h_fs", "blur_v_fs"]],
    [finalShader, ["final_vs", "final_fs"]],
  ];
  for (const [source, entryPoints] of expected) {
    assert.match(source, /struct Uniforms\b/);
    assert.match(source, /transition:\s*f32/);
    for (const entryPoint of entryPoints) {
      assert.match(source, new RegExp(`fn\\s+${entryPoint}\\s*\\(`));
    }
  }
});

test("shouldReportDeviceLost ignores expected destroyed teardowns", () => {
  assert.equal(shouldReportDeviceLost({ reason: "destroyed", message: "Device was destroyed." }), false);
  assert.equal(shouldReportDeviceLost({ reason: "unknown", message: "GPU reset" }), true);
  assert.equal(shouldReportDeviceLost({}), true);
});
