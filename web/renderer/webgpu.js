import { captureMessage } from "../monitoring.js";
import { MAX_PARTICLES, PARTICLE_STRIDE } from "../simulation-contract.js";
import { createCoverProjection } from "../viewport-projection.js";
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
} from "./shaders.js";
import {
  clampStyle,
  computeFrameDelta,
  packRenderUniforms,
  resizeCanvas,
  UNIFORM_FLOAT_COUNT,
} from "./uniforms.js";

function createPipelines(device, format) {
  const particleLayout = device.createBindGroupLayout({
    label: "particle layout",
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
      { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
    ],
  });
  const oneTextureLayout = device.createBindGroupLayout({
    label: "one texture layout",
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
    ],
  });
  const twoTextureLayout = device.createBindGroupLayout({
    label: "two texture layout",
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
    ],
  });

  const particlePipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [particleLayout] });
  const oneTexturePipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [oneTextureLayout] });
  const twoTexturePipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [twoTextureLayout] });

  const additive = {
    color: { srcFactor: "one", dstFactor: "one" },
    alpha: { srcFactor: "one", dstFactor: "one" },
  };

  const fieldModule = device.createShaderModule({ label: "kernel field", code: fieldShader });
  const fieldPipeline = device.createRenderPipeline({
    label: "kernel field pipeline",
    layout: particlePipelineLayout,
    vertex: { module: fieldModule, entryPoint: "field_vs" },
    fragment: {
      module: fieldModule,
      entryPoint: "field_fs",
      targets: [{ format: FIELD_FORMAT, blend: additive }],
    },
    primitive: { topology: "triangle-list" },
  });

  const trailModule = device.createShaderModule({ label: "trail decay", code: trailShader });
  const trailDecayPipeline = device.createRenderPipeline({
    label: "trail decay pipeline",
    layout: oneTexturePipelineLayout,
    vertex: { module: trailModule, entryPoint: "decay_vs" },
    fragment: { module: trailModule, entryPoint: "decay_fs", targets: [{ format: HDR_FORMAT }] },
    primitive: { topology: "triangle-list" },
  });

  const depositModule = device.createShaderModule({ label: "trail deposit", code: depositShader });
  const trailDepositPipeline = device.createRenderPipeline({
    label: "trail deposit pipeline",
    layout: particlePipelineLayout,
    vertex: { module: depositModule, entryPoint: "deposit_vs" },
    fragment: {
      module: depositModule,
      entryPoint: "deposit_fs",
      targets: [{ format: HDR_FORMAT, blend: additive }],
    },
    primitive: { topology: "triangle-list" },
  });

  const sceneModule = device.createShaderModule({ label: "scene compose", code: sceneShader });
  const scenePipeline = device.createRenderPipeline({
    label: "scene compose pipeline",
    layout: twoTexturePipelineLayout,
    vertex: { module: sceneModule, entryPoint: "scene_vs" },
    fragment: { module: sceneModule, entryPoint: "scene_fs", targets: [{ format: HDR_FORMAT }] },
    primitive: { topology: "triangle-list" },
  });

  const particleModule = device.createShaderModule({ label: "particle cores", code: particleShader });
  const particlePipeline = device.createRenderPipeline({
    label: "particle core pipeline",
    layout: particlePipelineLayout,
    vertex: { module: particleModule, entryPoint: "particle_vs" },
    fragment: {
      module: particleModule,
      entryPoint: "particle_fs",
      targets: [{ format: HDR_FORMAT, blend: additive }],
    },
    primitive: { topology: "triangle-list" },
  });

  const bloomModule = device.createShaderModule({ label: "bloom", code: bloomShader });
  const bloomExtractPipeline = device.createRenderPipeline({
    label: "bloom extract pipeline",
    layout: oneTexturePipelineLayout,
    vertex: { module: bloomModule, entryPoint: "fullscreen_vs" },
    fragment: { module: bloomModule, entryPoint: "extract_fs", targets: [{ format: HDR_FORMAT }] },
    primitive: { topology: "triangle-list" },
  });
  const bloomBlurHPipeline = device.createRenderPipeline({
    label: "bloom blur h pipeline",
    layout: oneTexturePipelineLayout,
    vertex: { module: bloomModule, entryPoint: "fullscreen_vs" },
    fragment: { module: bloomModule, entryPoint: "blur_h_fs", targets: [{ format: HDR_FORMAT }] },
    primitive: { topology: "triangle-list" },
  });
  const bloomBlurVPipeline = device.createRenderPipeline({
    label: "bloom blur v pipeline",
    layout: oneTexturePipelineLayout,
    vertex: { module: bloomModule, entryPoint: "fullscreen_vs" },
    fragment: { module: bloomModule, entryPoint: "blur_v_fs", targets: [{ format: HDR_FORMAT }] },
    primitive: { topology: "triangle-list" },
  });

  const finalModule = device.createShaderModule({ label: "final grade", code: finalShader });
  const finalPipeline = device.createRenderPipeline({
    label: "final grade pipeline",
    layout: twoTexturePipelineLayout,
    vertex: { module: finalModule, entryPoint: "final_vs" },
    fragment: { module: finalModule, entryPoint: "final_fs", targets: [{ format }] },
    primitive: { topology: "triangle-list" },
  });

  return {
    particleLayout,
    oneTextureLayout,
    twoTextureLayout,
    fieldPipeline,
    trailDecayPipeline,
    trailDepositPipeline,
    scenePipeline,
    particlePipeline,
    bloomExtractPipeline,
    bloomBlurHPipeline,
    bloomBlurVPipeline,
    finalPipeline,
  };
}

function createRenderTargets(renderer, width, height) {
  const make = (label, w, h) => {
    const texture = renderer.device.createTexture({
      label,
      size: { width: Math.max(1, w), height: Math.max(1, h) },
      format: HDR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    return { texture, view: texture.createView() };
  };

  for (const key of ["fieldTarget", "sceneTarget", "bloomA", "bloomB"]) {
    renderer[key]?.texture.destroy();
  }
  renderer.trailTargets?.forEach((target) => target.texture.destroy());

  renderer.fieldTarget = make("kernel field texture", Math.floor(width / 3), Math.floor(height / 3));
  renderer.sceneTarget = make("scene hdr texture", width, height);
  renderer.trailTargets = [
    make("trail texture a", Math.floor(width / 2), Math.floor(height / 2)),
    make("trail texture b", Math.floor(width / 2), Math.floor(height / 2)),
  ];
  renderer.bloomA = make("bloom texture a", Math.floor(width / 4), Math.floor(height / 4));
  renderer.bloomB = make("bloom texture b", Math.floor(width / 4), Math.floor(height / 4));
  renderer.clearTrails = true;

  const oneTexture = (label, view) =>
    renderer.device.createBindGroup({
      label,
      layout: renderer.oneTextureLayout,
      entries: [
        { binding: 0, resource: view },
        { binding: 1, resource: renderer.linearSampler },
        { binding: 2, resource: { buffer: renderer.uniformBuffer } },
      ],
    });
  const twoTexture = (label, first, second) =>
    renderer.device.createBindGroup({
      label,
      layout: renderer.twoTextureLayout,
      entries: [
        { binding: 0, resource: first },
        { binding: 1, resource: second },
        { binding: 2, resource: renderer.linearSampler },
        { binding: 3, resource: { buffer: renderer.uniformBuffer } },
      ],
    });

  renderer.trailDecayBindGroups = [
    oneTexture("decay reads a", renderer.trailTargets[0].view),
    oneTexture("decay reads b", renderer.trailTargets[1].view),
  ];
  renderer.sceneBindGroups = [
    twoTexture("scene with trail a", renderer.fieldTarget.view, renderer.trailTargets[0].view),
    twoTexture("scene with trail b", renderer.fieldTarget.view, renderer.trailTargets[1].view),
  ];
  renderer.bloomExtractBindGroup = oneTexture("bloom extract", renderer.sceneTarget.view);
  renderer.bloomBlurHBindGroup = oneTexture("bloom blur h", renderer.bloomA.view);
  renderer.bloomBlurVBindGroup = oneTexture("bloom blur v", renderer.bloomB.view);
  renderer.finalBindGroup = twoTexture("final grade", renderer.sceneTarget.view, renderer.bloomA.view);
}

function recordFramePasses(renderer, particleCount) {
  const encoder = renderer.device.createCommandEncoder({ label: "living field frame" });

  const fieldPass = encoder.beginRenderPass({
    colorAttachments: [
      {
        view: renderer.fieldTarget.view,
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        loadOp: "clear",
        storeOp: "store",
      },
    ],
  });
  fieldPass.setPipeline(renderer.fieldPipeline);
  fieldPass.setBindGroup(0, renderer.particleBindGroup);
  fieldPass.draw(6, particleCount);
  fieldPass.end();

  // Trail ping-pong: fade the previous history into the other target, then
  // deposit this frame's particles on top.
  const source = renderer.trailIndex;
  const destination = 1 - renderer.trailIndex;
  renderer.trailIndex = destination;
  const trailPass = encoder.beginRenderPass({
    colorAttachments: [
      {
        view: renderer.trailTargets[destination].view,
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: "clear",
        storeOp: "store",
      },
    ],
  });
  if (!renderer.clearTrails) {
    trailPass.setPipeline(renderer.trailDecayPipeline);
    trailPass.setBindGroup(0, renderer.trailDecayBindGroups[source]);
    trailPass.draw(3);
  }
  renderer.clearTrails = false;
  trailPass.setPipeline(renderer.trailDepositPipeline);
  trailPass.setBindGroup(0, renderer.particleBindGroup);
  trailPass.draw(6, particleCount);
  trailPass.end();

  const scenePass = encoder.beginRenderPass({
    colorAttachments: [
      {
        view: renderer.sceneTarget.view,
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: "clear",
        storeOp: "store",
      },
    ],
  });
  scenePass.setPipeline(renderer.scenePipeline);
  scenePass.setBindGroup(0, renderer.sceneBindGroups[destination]);
  scenePass.draw(3);
  scenePass.setPipeline(renderer.particlePipeline);
  scenePass.setBindGroup(0, renderer.particleBindGroup);
  scenePass.draw(6, particleCount);
  scenePass.end();

  const bloomSteps = [
    { pipeline: renderer.bloomExtractPipeline, bindGroup: renderer.bloomExtractBindGroup, target: renderer.bloomA },
    { pipeline: renderer.bloomBlurHPipeline, bindGroup: renderer.bloomBlurHBindGroup, target: renderer.bloomB },
    { pipeline: renderer.bloomBlurVPipeline, bindGroup: renderer.bloomBlurVBindGroup, target: renderer.bloomA },
  ];
  for (const step of bloomSteps) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: step.target.view,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(step.pipeline);
    pass.setBindGroup(0, step.bindGroup);
    pass.draw(3);
    pass.end();
  }

  const finalPass = encoder.beginRenderPass({
    colorAttachments: [
      {
        view: renderer.context.getCurrentTexture().createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: "clear",
        storeOp: "store",
      },
    ],
  });
  finalPass.setPipeline(renderer.finalPipeline);
  finalPass.setBindGroup(0, renderer.finalBindGroup);
  finalPass.draw(3);
  finalPass.end();

  return encoder.finish();
}

export function shouldReportDeviceLost(info) {
  return info?.reason !== "destroyed";
}

export class WebGpuRenderer {
  constructor(canvas, device, context, format, onDeviceLost) {
    this.canvas = canvas;
    this.device = device;
    this.context = context;
    this.kind = "WEBGPU";
    this.visualGlow = 1;
    this.visualCore = 1;
    this.memory = 0.42;
    this.lastTime = 0;
    this.sizedWidth = 0;
    this.sizedHeight = 0;
    this.trailIndex = 0;
    this.clearTrails = true;
    this.lost = false;
    this.uniformValues = new Float32Array(UNIFORM_FLOAT_COUNT);
    device.addEventListener("uncapturederror", (event) => {
      if (this.lost) return;
      console.error("WebGPU validation error:", event.error.message);
      captureMessage("WebGPU validation error", {
        renderer: "webgpu",
        message: event.error.message,
      });
    });
    device.lost.then((info) => {
      this.lost = true;
      if (shouldReportDeviceLost(info)) {
        captureMessage("WebGPU device lost", {
          renderer: "webgpu",
          reason: info?.reason || "unknown",
          message: info?.message || "",
        });
      }
      onDeviceLost?.(info);
    });

    this.particleBuffer = device.createBuffer({
      label: "particle snapshot",
      size: MAX_PARTICLES * PARTICLE_STRIDE * Float32Array.BYTES_PER_ELEMENT,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.uniformBuffer = device.createBuffer({
      label: "render uniforms",
      size: this.uniformValues.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.linearSampler = device.createSampler({
      label: "linear sampler",
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });

    Object.assign(this, createPipelines(device, format));

    this.particleBindGroup = device.createBindGroup({
      layout: this.particleLayout,
      entries: [
        { binding: 0, resource: { buffer: this.particleBuffer } },
        { binding: 1, resource: { buffer: this.uniformBuffer } },
      ],
    });
  }

  resetTrails() {
    this.clearTrails = true;
  }

  setStyle(style) {
    Object.assign(this, clampStyle(style));
  }

  ensureTargets() {
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (width === this.sizedWidth && height === this.sizedHeight) return;
    this.sizedWidth = width;
    this.sizedHeight = height;
    const projection = createCoverProjection(width, height);
    this.projectionX = projection.x;
    this.projectionY = projection.y;
    createRenderTargets(this, width, height);
  }

  render(snapshot, metrics, time) {
    if (this.lost) return;
    resizeCanvas(this.canvas);
    this.ensureTargets();
    const dt = computeFrameDelta(this.lastTime, time);
    this.lastTime = time;

    const particleCount = Math.min(MAX_PARTICLES, snapshot.length / PARTICLE_STRIDE);
    this.device.queue.writeBuffer(this.particleBuffer, 0, snapshot);
    packRenderUniforms(this.uniformValues, {
      projectionX: this.projectionX,
      projectionY: this.projectionY,
      time,
      dt,
      metrics,
      visualGlow: this.visualGlow,
      visualCore: this.visualCore,
      memory: this.memory,
    });
    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformValues);

    this.device.queue.submit([recordFramePasses(this, particleCount)]);
  }
}
