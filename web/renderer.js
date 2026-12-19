import { captureException } from "./monitoring.js";
import { createCanvasRenderer } from "./renderer/canvas.js";
import { resizeCanvas } from "./renderer/uniforms.js";
import { WebGpuRenderer } from "./renderer/webgpu.js";

export async function createRenderer(canvas, trailCanvas, options = {}) {
  const rendererMode = new URL(window.location.href).searchParams.get("renderer");
  const forceCanvas =
    options.forceCanvas ||
    rendererMode === "canvas" ||
    rendererMode === "canvas-locked";
  // Locking this canvas exercises creation of a separate Canvas fallback.
  if (rendererMode === "canvas-locked") canvas.getContext("webgpu");
  if (forceCanvas || !navigator.gpu) return createCanvasRenderer(canvas, trailCanvas);

  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) return createCanvasRenderer(canvas, trailCanvas);
    const device = await adapter.requestDevice();
    resizeCanvas(canvas);
    const context = canvas.getContext("webgpu");
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: "opaque" });
    trailCanvas.style.display = "none";
    return new WebGpuRenderer(
      canvas,
      device,
      context,
      format,
      options.onDeviceLost,
    );
  } catch (error) {
    console.warn("WebGPU unavailable; using Canvas fallback", error);
    captureException(error, { stage: "renderer_initialization", fallback: "canvas" });
    return createCanvasRenderer(canvas, trailCanvas);
  }
}
