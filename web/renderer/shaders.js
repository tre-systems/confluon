export const FIELD_FORMAT = "rgba16float";
export const HDR_FORMAT = "rgba16float";

const sharedWgsl = /* wgsl */ `
struct Uniforms {
  projection: vec2<f32>,
  time: f32,
  dt: f32,
  coherence: f32,
  density: f32,
  encounter: f32,
  activity: f32,
  energy: f32,
  visual_glow: f32,
  visual_core: f32,
  memory: f32,
  transition: f32,
}

struct Particle {
  position: vec2<f32>,
  energy: f32,
  speed: f32,
}

fn corner(vertex_index: u32) -> vec2<f32> {
  let corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0),
  );
  return corners[vertex_index];
}

fn species_colour(species: u32) -> vec3<f32> {
  if (species == 1u) { return vec3<f32>(1.12, 0.24, 0.10); }
  if (species == 2u) { return vec3<f32>(0.76, 0.39, 1.08); }
  return vec3<f32>(0.12, 0.82, 0.87);
}

fn fullscreen_position(vertex_index: u32) -> vec2<f32> {
  let positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  return positions[vertex_index];
}

fn project_world(position: vec2<f32>) -> vec2<f32> {
  return position * uniforms.projection;
}
`;

export const fieldShader = /* wgsl */ `
${sharedWgsl}

@group(0) @binding(0) var<storage, read> particles: array<Particle>;
@group(0) @binding(1) var<uniform> uniforms: Uniforms;

struct FieldVertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) local: vec2<f32>,
  @location(1) @interpolate(flat) species: u32,
}

fn kernel_radius(species: u32) -> f32 {
  if (species == 1u) { return 0.054; }
  if (species == 2u) { return 0.072; }
  return 0.063;
}

fn kernel_width(species: u32) -> f32 {
  if (species == 1u) { return 0.014; }
  if (species == 2u) { return 0.019; }
  return 0.017;
}

fn kernel_weight(species: u32) -> f32 {
  if (species == 1u) { return 0.041; }
  if (species == 2u) { return 0.031; }
  return 0.035;
}

@vertex
fn field_vs(
  @builtin(vertex_index) vertex_index: u32,
  @builtin(instance_index) instance_index: u32,
) -> FieldVertexOutput {
  let particle = particles[instance_index];
  let species = u32(floor(particle.energy));
  let local = corner(vertex_index);
  let support = kernel_radius(species) + kernel_width(species) * 3.5;
  let offset = local * support;

  var output: FieldVertexOutput;
  output.position = vec4<f32>(project_world(particle.position + offset), 0.0, 1.0);
  output.local = local;
  output.species = species;
  return output;
}

@fragment
fn field_fs(input: FieldVertexOutput) -> @location(0) vec4<f32> {
  let support = kernel_radius(input.species) + kernel_width(input.species) * 3.5;
  let radius = length(input.local) * support;
  if (radius > support) { discard; }
  let t = (radius - kernel_radius(input.species)) / kernel_width(input.species);
  let value = kernel_weight(input.species) * exp(-t * t);
  var channels = vec4<f32>(0.0);
  if (input.species == 0u) {
    channels.x = value;
  } else if (input.species == 1u) {
    channels.y = value;
  } else {
    channels.z = value;
  }
  return channels;
}
`;

export const trailShader = /* wgsl */ `
${sharedWgsl}

@group(0) @binding(0) var previous_trail: texture_2d<f32>;
@group(0) @binding(1) var trail_sampler: sampler;
@group(0) @binding(2) var<uniform> uniforms: Uniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn decay_vs(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
  let position = fullscreen_position(vertex_index);
  var output: VertexOutput;
  output.position = vec4<f32>(position, 0.0, 1.0);
  output.uv = vec2<f32>(position.x * 0.5 + 0.5, 1.0 - (position.y * 0.5 + 0.5));
  return output;
}

@fragment
fn decay_fs(input: VertexOutput) -> @location(0) vec4<f32> {
  // Frame-rate independent exponential fade. Memory stretches the half-life
  // from a fraction of a second to many seconds.
  let rate = mix(4.2, 0.28, clamp(uniforms.memory, 0.0, 1.0));
  let keep = exp(-rate * clamp(uniforms.dt, 0.0, 0.1));
  let previous = textureSample(previous_trail, trail_sampler, input.uv).rgb;
  return vec4<f32>(previous * keep, 1.0);
}
`;

export const depositShader = /* wgsl */ `
${sharedWgsl}

@group(0) @binding(0) var<storage, read> particles: array<Particle>;
@group(0) @binding(1) var<uniform> uniforms: Uniforms;

struct DepositOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) local: vec2<f32>,
  @location(1) tint: vec3<f32>,
  @location(2) strength: f32,
}

@vertex
fn deposit_vs(
  @builtin(vertex_index) vertex_index: u32,
  @builtin(instance_index) instance_index: u32,
) -> DepositOutput {
  let particle = particles[instance_index];
  let species = u32(floor(particle.energy));
  let local = corner(vertex_index);
  let radius = 0.0045 + particle.speed * 0.0035;
  let offset = local * radius;

  var output: DepositOutput;
  output.position = vec4<f32>(project_world(particle.position + offset), 0.0, 1.0);
  output.local = local;
  output.tint = species_colour(species);
  output.strength = 0.010 + particle.speed * 0.075;
  return output;
}

@fragment
fn deposit_fs(input: DepositOutput) -> @location(0) vec4<f32> {
  let falloff = exp(-dot(input.local, input.local) * 4.5);
  return vec4<f32>(input.tint * input.strength * falloff, 0.0);
}
`;

export const sceneShader = /* wgsl */ `
${sharedWgsl}

@group(0) @binding(0) var field_texture: texture_2d<f32>;
@group(0) @binding(1) var trail_texture: texture_2d<f32>;
@group(0) @binding(2) var scene_sampler: sampler;
@group(0) @binding(3) var<uniform> uniforms: Uniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn scene_vs(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
  let position = fullscreen_position(vertex_index);
  var output: VertexOutput;
  output.position = vec4<f32>(position, 0.0, 1.0);
  output.uv = vec2<f32>(position.x * 0.5 + 0.5, 1.0 - (position.y * 0.5 + 0.5));
  return output;
}

fn response(value: f32, centre: f32, width: f32) -> f32 {
  let t = (value - centre) / width;
  return exp(-t * t) * (1.0 - exp(-value * 42.0));
}

fn layer(value: f32, soft: f32, centre: f32, width: f32, colour: vec3<f32>) -> vec3<f32> {
  let matter = 1.0 - exp(-value * 7.5);
  let aura = 1.0 - exp(-soft * 4.0);
  let membrane = response(value, centre, width);
  let inner = response(value, centre * 0.62, width * 1.3);
  let deep = colour * (colour * 0.45 + vec3<f32>(0.08));
  return deep * (matter * 0.16 + aura * 0.05) + colour * (membrane * 0.58 + inner * 0.13);
}

@fragment
fn scene_fs(input: VertexOutput) -> @location(0) vec4<f32> {
  let dimensions = vec2<f32>(textureDimensions(field_texture));
  let texel = 1.0 / dimensions;
  let field = textureSample(field_texture, scene_sampler, input.uv);
  var soft = field * 0.28;
  soft += textureSample(field_texture, scene_sampler, input.uv + vec2<f32>(texel.x * 2.0, 0.0)) * 0.12;
  soft += textureSample(field_texture, scene_sampler, input.uv - vec2<f32>(texel.x * 2.0, 0.0)) * 0.12;
  soft += textureSample(field_texture, scene_sampler, input.uv + vec2<f32>(0.0, texel.y * 2.0)) * 0.12;
  soft += textureSample(field_texture, scene_sampler, input.uv - vec2<f32>(0.0, texel.y * 2.0)) * 0.12;
  soft += textureSample(field_texture, scene_sampler, input.uv + texel * vec2<f32>(4.0, 4.0)) * 0.06;
  soft += textureSample(field_texture, scene_sampler, input.uv + texel * vec2<f32>(-4.0, 4.0)) * 0.06;
  soft += textureSample(field_texture, scene_sampler, input.uv + texel * vec2<f32>(4.0, -4.0)) * 0.06;
  soft += textureSample(field_texture, scene_sampler, input.uv - texel * vec2<f32>(4.0, 4.0)) * 0.06;

  let tide = vec3<f32>(0.10, 0.73, 0.78);
  let ember = vec3<f32>(1.0, 0.22, 0.09);
  let bloom = vec3<f32>(0.67, 0.34, 0.96);

  // Deep-water background with a slow travelling tint so stillness never
  // reads as a dead screen.
  let centred = input.uv - vec2<f32>(0.5 + sin(uniforms.time * 0.031) * 0.05,
                                     0.5 + cos(uniforms.time * 0.027) * 0.04);
  let base_fall = exp(-dot(centred, centred) * 2.4);
  var colour = vec3<f32>(0.004, 0.006, 0.010);
  colour += vec3<f32>(0.010, 0.022, 0.024) * base_fall * (0.6 + uniforms.coherence * 0.8);
  colour += vec3<f32>(0.020, 0.011, 0.008) * base_fall * uniforms.energy * 0.5;

  // Motion history painted by the particles themselves.
  let trail = textureSample(trail_texture, scene_sampler, input.uv).rgb;
  colour += trail * (0.30 + uniforms.memory * 0.55);

  colour += layer(field.x, soft.x, 0.46, 0.12, tide);
  colour += layer(field.y, soft.y, 0.50, 0.11, ember);
  colour += layer(field.z, soft.z, 0.42, 0.13, bloom);

  let glow = soft.x * tide + soft.y * ember + soft.z * bloom;
  colour += glow * (0.11 + uniforms.encounter * 0.055);
  colour *= 0.98 + uniforms.density * 0.32;
  colour *= uniforms.visual_glow;
  return vec4<f32>(colour, 1.0);
}
`;

export const particleShader = /* wgsl */ `
${sharedWgsl}

@group(0) @binding(0) var<storage, read> particles: array<Particle>;
@group(0) @binding(1) var<uniform> uniforms: Uniforms;

struct ParticleVertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) local: vec2<f32>,
  @location(1) energy: f32,
  @location(2) speed: f32,
  @location(3) breath: f32,
  @location(4) @interpolate(flat) species: u32,
  @location(5) @interpolate(flat) tint: vec3<f32>,
  @location(6) @interpolate(flat) luminosity: f32,
  @location(7) @interpolate(flat) character: f32,
}

fn particle_variation(index: u32, salt: f32) -> f32 {
  return fract(sin((f32(index) + salt) * 12.9898) * 43758.5453);
}

fn particle_colour(species: u32, variation: f32) -> vec3<f32> {
  if (species == 1u) {
    return mix(vec3<f32>(1.18, 0.18, 0.055), vec3<f32>(1.12, 0.64, 0.10), variation);
  }
  if (species == 2u) {
    return mix(vec3<f32>(0.52, 0.34, 1.20), vec3<f32>(1.08, 0.30, 0.78), variation);
  }
  return mix(vec3<f32>(0.055, 0.94, 0.78), vec3<f32>(0.22, 0.61, 1.16), variation);
}

@vertex
fn particle_vs(
  @builtin(vertex_index) vertex_index: u32,
  @builtin(instance_index) instance_index: u32,
) -> ParticleVertexOutput {
  let particle = particles[instance_index];
  let species = u32(floor(particle.energy));
  let local = corner(vertex_index);
  let breath = 0.5 + 0.5 * sin(uniforms.time * 0.57 + f32(instance_index) * 0.37);
  let size_seed = particle_variation(instance_index, 3.7);
  let radius_variation = mix(0.62, 1.42, pow(size_seed, 1.35));
  let radius = (0.0098 + particle.speed * 0.0028 + breath * uniforms.coherence * 0.0014)
    * radius_variation;
  let offset = local * radius;
  let hue = particle_variation(instance_index, 11.3);
  let character = particle_variation(instance_index, 47.9);

  var output: ParticleVertexOutput;
  output.position = vec4<f32>(project_world(particle.position + offset), 0.0, 1.0);
  output.local = local;
  output.species = species;
  output.energy = fract(particle.energy);
  output.speed = particle.speed;
  output.breath = breath;
  output.tint = particle_colour(species, hue);
  output.luminosity = mix(0.40, 1.36, pow(particle_variation(instance_index, 29.1), 0.78));
  output.character = character;
  return output;
}

@fragment
fn particle_fs(input: ParticleVertexOutput) -> @location(0) vec4<f32> {
  let distance = length(input.local);
  if (distance > 1.0) { discard; }
  let distance_squared = distance * distance;
  let nucleus = exp(-distance_squared * mix(170.0, 270.0, input.character));
  let body = exp(-distance_squared * mix(18.0, 31.0, input.character));
  let halo = exp(-distance_squared * mix(3.1, 5.4, input.character))
    * (1.0 - smoothstep(0.68, 1.0, distance));
  let pearl = vec3<f32>(0.95, 1.08, 1.02);
  let colour = input.tint * (0.82 + input.energy * 0.30);
  let pulse = 0.91 + input.breath * 0.14;
  let luminosity = input.luminosity * pulse * uniforms.visual_core;
  let coloured_light = colour
    * (body * (0.50 + input.energy * 0.20) + halo * (0.16 + input.speed * 0.09));
  let nucleus_light = pearl * nucleus * 2.15;
  let alpha = (nucleus * 1.2 + body * 0.48 + halo * 0.16) * luminosity;
  return vec4<f32>((coloured_light + nucleus_light) * luminosity, alpha);
}
`;

export const bloomShader = /* wgsl */ `
${sharedWgsl}

@group(0) @binding(0) var source_texture: texture_2d<f32>;
@group(0) @binding(1) var source_sampler: sampler;
@group(0) @binding(2) var<uniform> uniforms: Uniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn fullscreen_vs(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
  let position = fullscreen_position(vertex_index);
  var output: VertexOutput;
  output.position = vec4<f32>(position, 0.0, 1.0);
  output.uv = vec2<f32>(position.x * 0.5 + 0.5, 1.0 - (position.y * 0.5 + 0.5));
  return output;
}

@fragment
fn extract_fs(input: VertexOutput) -> @location(0) vec4<f32> {
  let texel = 1.0 / vec2<f32>(textureDimensions(source_texture));
  // 4-tap box downsample with a soft knee so only luminous matter blooms.
  var colour = textureSample(source_texture, source_sampler, input.uv + texel * vec2<f32>(-0.5, -0.5)).rgb;
  colour += textureSample(source_texture, source_sampler, input.uv + texel * vec2<f32>(0.5, -0.5)).rgb;
  colour += textureSample(source_texture, source_sampler, input.uv + texel * vec2<f32>(-0.5, 0.5)).rgb;
  colour += textureSample(source_texture, source_sampler, input.uv + texel * vec2<f32>(0.5, 0.5)).rgb;
  colour *= 0.25;
  let brightness = max(colour.r, max(colour.g, colour.b));
  let knee = smoothstep(0.16, 0.72, brightness);
  return vec4<f32>(colour * knee, 1.0);
}

fn blur(uv: vec2<f32>, direction: vec2<f32>) -> vec3<f32> {
  let texel = direction / vec2<f32>(textureDimensions(source_texture));
  var colour = textureSample(source_texture, source_sampler, uv).rgb * 0.227027;
  let offsets = array<f32, 4>(1.384615, 3.230769, 5.076923, 6.923077);
  let weights = array<f32, 4>(0.316216, 0.070270, 0.008962, 0.000538);
  for (var index = 0; index < 4; index += 1) {
    let offset = texel * offsets[index];
    colour += textureSample(source_texture, source_sampler, uv + offset).rgb * weights[index] * 0.5;
    colour += textureSample(source_texture, source_sampler, uv - offset).rgb * weights[index] * 0.5;
  }
  return colour;
}

@fragment
fn blur_h_fs(input: VertexOutput) -> @location(0) vec4<f32> {
  return vec4<f32>(blur(input.uv, vec2<f32>(1.0, 0.0)), 1.0);
}

@fragment
fn blur_v_fs(input: VertexOutput) -> @location(0) vec4<f32> {
  return vec4<f32>(blur(input.uv, vec2<f32>(0.0, 1.0)), 1.0);
}
`;

export const finalShader = /* wgsl */ `
${sharedWgsl}

@group(0) @binding(0) var scene_texture: texture_2d<f32>;
@group(0) @binding(1) var bloom_texture: texture_2d<f32>;
@group(0) @binding(2) var final_sampler: sampler;
@group(0) @binding(3) var<uniform> uniforms: Uniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn final_vs(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
  let position = fullscreen_position(vertex_index);
  var output: VertexOutput;
  output.position = vec4<f32>(position, 0.0, 1.0);
  output.uv = vec2<f32>(position.x * 0.5 + 0.5, 1.0 - (position.y * 0.5 + 0.5));
  return output;
}

fn aces(colour: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((colour * (a * colour + b)) / (colour * (c * colour + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn hash(uv: vec2<f32>) -> f32 {
  return fract(sin(dot(uv, vec2<f32>(12.9898, 78.233))) * 43758.5453);
}

@fragment
fn final_fs(input: VertexOutput) -> @location(0) vec4<f32> {
  let scene = textureSample(scene_texture, final_sampler, input.uv).rgb;
  let halo = textureSample(bloom_texture, final_sampler, input.uv).rgb;
  var colour = scene + halo * (0.55 + uniforms.visual_glow * 0.45 + uniforms.transition * 0.6);

  colour = aces(colour * 1.35);
  // Gentle lift keeps the darkest water translucent rather than crushed.
  colour = pow(colour, vec3<f32>(0.92));

  let vignette = 1.0 - 0.26 * smoothstep(0.44, 1.12, length(input.uv - 0.5) * 1.45);
  colour *= vignette;

  // Cross-fade low-rate grain frames so the texture hides banding without
  // producing full-frame temporal sparkle around bright contours.
  let grain_time = uniforms.time * 3.0;
  let grain_frame = floor(grain_time);
  let grain_mix = smoothstep(0.0, 1.0, fract(grain_time));
  let grain_a = hash(input.uv * 1013.0 + vec2<f32>(grain_frame * 17.3, grain_frame * 29.1));
  let grain_b = hash(input.uv * 1013.0 + vec2<f32>((grain_frame + 1.0) * 17.3,
                                                   (grain_frame + 1.0) * 29.1));
  let grain = (mix(grain_a, grain_b, grain_mix) - 0.5) * 0.009;
  colour = max(colour + vec3<f32>(grain), vec3<f32>(0.0));
  return vec4<f32>(colour, 1.0);
}
`;
