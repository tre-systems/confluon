import assert from "node:assert/strict";
import test from "node:test";
import { ConfluonAudio } from "../web/audio.js";
import {
  makeOctaveCurve,
  makeSaturationCurve,
  seededRandom,
} from "../web/audio/dsp.js";
import {
  clampPan,
  computeContactTerms,
  computeControlCue,
  computeFieldModulation,
  computeFieldNoteParams,
  computeFormationVoiceParams,
  computeNextNoteDelay,
  computePadVoiceParams,
  computeTargetRoot,
  matchFormations,
  normalizeInteraction,
  normalizePerformance,
  parseFormations,
  torusDistance,
} from "../web/audio/mapping.js";

test("controller fade follows audio time, cannot be undone by level edits, and ends at zero", async (t) => {
  installContext(t);
  const audio = new ConfluonAudio(424242);
  await audio.start();
  const events = [];
  for (const method of ["cancelScheduledValues", "setValueAtTime", "setTargetAtTime", "linearRampToValueAtTime"])
    audio.master.gain[method] = (...args) => events.push([method,...args]);
  audio.context.currentTime = 10;
  audio.fadeOut();
  assert.deepEqual(events.at(-1), ["linearRampToValueAtTime",0,18]);
  const count=events.length;
  audio.setLevel(0.3);
  await audio.resume();
  audio.fadeOut();
  assert.equal(events.length,count);
  assert.equal(audio.fadeFinished(),false);
  audio.context.currentTime=18;
  assert.equal(audio.fadeFinished(),true);
  audio.finishFade();
  assert.deepEqual(events.at(-1),["setValueAtTime",0,18]);
  audio.setPaused(true);
  assert.deepEqual(events.at(-1),["setTargetAtTime",0,18,0.1]);
  audio.setPaused(false);
  assert.deepEqual(events.at(-1),["setTargetAtTime",audio.targetLevel(),18,0.38]);
  assert.equal(audio.level,0.3);
});

const metrics = [0.3, 0.4, 0.2, 0.3, 0, 0, 0];

function fakeContext({ rate = 44100, resumedRate = rate, failBuffer = false, resumeGate } = {}) {
  const contexts = [];
  class Context {
    constructor() {
      this.sampleRate = rate;
      this.currentTime = 0;
      this.state = "suspended";
      this.destination = {};
      this.buffers = [];
      contexts.push(this);
    }
    async resume() {
      if (resumeGate) await resumeGate;
      this.sampleRate = resumedRate;
      this.state = "running";
    }
    async close() { this.state = "closed"; }
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      const buffer = { sampleRate, numberOfChannels: channels, getChannelData: (channel) => data[channel] };
      this.buffers.push(buffer);
      return buffer;
    }
    createConvolver() {
      const node = this.node();
      Object.defineProperty(node, "buffer", {
        set: (buffer) => {
          if (failBuffer || buffer.sampleRate !== this.sampleRate) {
            throw new DOMException("Convolver sample rate mismatch", "NotSupportedError");
          }
          node.impulse = buffer;
        },
      });
      return node;
    }
    node() {
      const node = {
        connect: () => node,
        start() {}, stop() {}, disconnect() {},
        getFloatTimeDomainData(samples) { samples.fill(0); },
      };
      for (const key of ["gain", "frequency", "detune", "pan", "Q", "threshold", "knee", "ratio", "attack", "release", "delayTime"]) {
        node[key] = {
          value: 0,
          setTargetAtTime() {}, cancelScheduledValues() {}, setValueAtTime() {},
          linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
        };
      }
      return node;
    }
  }
  for (const kind of ["Gain", "BiquadFilter", "WaveShaper", "DynamicsCompressor", "Analyser", "MediaStreamDestination", "StereoPanner", "Oscillator", "BufferSource", "Delay"]) {
    Context.prototype[`create${kind}`] = Context.prototype.node;
  }
  return { Context, contexts };
}

function installContext(t, options) {
  const fake = fakeContext(options);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { AudioContext: fake.Context } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else delete globalThis.window;
  });
  return fake.contexts;
}

for (const rate of [44100, 48000]) {
  test(`audio initializes and updates at ${rate} Hz`, async (t) => {
    const contexts = installContext(t, { rate });
    const audio = new ConfluonAudio(1);
    await audio.start();
    assert.equal(audio.state(), "running");
    assert.equal(audio.voices.length, 6);
    assert.equal(audio.formationVoices.length, 8);
    assert.ok(contexts[0].buffers.every((buffer) => buffer.sampleRate === rate));
    assert.doesNotThrow(() => audio.update(metrics));
  });
}

test("buffers use the playback rate after the context resumes", async (t) => {
  const contexts = installContext(t, { rate: 48000, resumedRate: 44100 });
  const audio = new ConfluonAudio(1);
  await audio.start();
  assert.ok(contexts[0].buffers.every((buffer) => buffer.sampleRate === 44100));
  assert.doesNotThrow(() => audio.update(metrics));
});

test("a failed graph closes its context, isolates updates and permits a clean retry", async (t) => {
  const contexts = installContext(t, { failBuffer: true });
  const audio = new ConfluonAudio(1);
  await assert.rejects(audio.start(), { name: "NotSupportedError" });
  assert.equal(contexts[0].state, "closed");
  assert.equal(audio.context, null);
  assert.equal(audio.startPromise, null);
  assert.equal(audio.captureStream(), null);
  assert.equal(audio.voices.length, 0);
  assert.equal(audio.formationVoices.length, 0);
  assert.doesNotThrow(() => {
    audio.update(metrics);
    audio.setLevel(0.5);
    audio.setPaused(false);
    audio.reseed(2);
    audio.wake();
    audio.meter();
  });
  window.AudioContext = fakeContext({ rate: 44100 }).Context;
  await audio.start();
  assert.equal(audio.state(), "running");
  assert.equal(audio.voices.length, 6);
  assert.equal(audio.formationVoices.length, 8);
  assert.doesNotThrow(() => audio.update(metrics));
});

test("concurrent starts share initialization and frame updates cannot see its partial state", async (t) => {
  let release;
  const resumeGate = new Promise((resolve) => { release = resolve; });
  const contexts = installContext(t, { resumeGate });
  const audio = new ConfluonAudio(1);
  const first = audio.start();
  const second = audio.start();
  assert.equal(contexts.length, 1);
  assert.equal(audio.context, null);
  assert.doesNotThrow(() => audio.update(metrics));
  release();
  await Promise.all([first, second]);
  assert.equal(audio.state(), "running");
  assert.equal(audio.voices.length, 6);
});

test("seeded PRNG and waveshaper curves remain deterministic and bounded", () => {
  const first = seededRandom(42);
  const second = seededRandom(42);
  for (let index = 0; index < 8; index += 1) {
    assert.equal(first(), second());
  }
  const saturation = makeSaturationCurve(2.2);
  assert.equal(saturation.length, 1024);
  assert.equal(saturation[0], -1);
  assert.equal(saturation[1023], 1);
  assert.ok(saturation.every((sample) => Number.isFinite(sample) && Math.abs(sample) <= 1));

  const octave = makeOctaveCurve();
  assert.equal(octave.length, 1024);
  assert.equal(octave[0], 1);
  assert.equal(octave[1023], 1);
  assert.ok(Math.abs(octave[511] - -1) < 0.001);
});

test("audio state-to-parameter mapping keeps roots, voices, modulation, and cues coherent", () => {
  assert.equal(clampPan(5), 0.92);
  assert.equal(clampPan(-5), -0.92);
  assert.ok(Math.abs(torusDistance(-0.95, 0, 0.95, 0) - 0.1) < 1e-6);

  const performance = normalizePerformance({ ecology: 1.4, flow: 0.9, gesture: 1.1, glow: 1.2, memory: 0.5 });
  const interaction = normalizeInteraction({ influencing: true, active: true, strength: 1.2, twist: 0.5, motion: 2 }, 1.5);
  assert.equal(interaction.pan, 0.92);
  const contact = computeContactTerms(interaction);
  assert.ok(contact.pressure > 0 && contact.pressure <= 1);
  assert.equal(contact.motion, 0.5);
  assert.ok(contact.presence > 0.25 && contact.presence <= 1);

  const lowRoot = computeTargetRoot(0, 1);
  const highRoot = computeTargetRoot(1, 2);
  assert.ok(highRoot > lowRoot);
  assert.equal(computeTargetRoot(0.5, 1), computeTargetRoot(0.5, 7));

  const darkVoice = computePadVoiceParams(5, 48, {
    coherence: 0.5, activity: 0.2, density: 0.5, encounters: 0.4, tone: 0, contactPressure: 0.3, now: 1,
  });
  const brightVoice = computePadVoiceParams(5, 48, {
    coherence: 0.5, activity: 0.2, density: 0.5, encounters: 0.4, tone: 1, contactPressure: 0.3, now: 1,
  });
  assert.ok(brightVoice.level > darkVoice.level);
  assert.equal(darkVoice.frequency, 48 * 3);

  const mod = computeFieldModulation({
    currentRoot: 48, energy: 0.6, coherence: 0.8, activity: 0.4, density: 0.7,
    encounters: 0.5, tone: 0.7, performance, contact: interaction, now: 2,
  });
  assert.ok(mod.subFrequency >= 36 && mod.subFrequency <= 120);
  assert.ok(mod.padFilterFrequency > 520);
  assert.ok(mod.delayTime > 0 && mod.delayFeedback > 0 && mod.reverbGain > 0);

  const note = computeFieldNoteParams(48, [0.4, 0.5, 0.3, 0.6, 5, 0, 0.2], [0.8, 0.1, 0.3, 1], () => 0.5);
  assert.ok(note.frequency > 0 && note.peak > 0 && note.duration > 0);
  assert.ok(note.pan >= -0.92 && note.pan <= 0.92);
  assert.ok(computeNextNoteDelay([0, 0, 1, 1, 1, 0, 1], 1.8, () => 0) >= 0.72);

  const cue = computeControlCue("glow", 1.5, 48, 0.5);
  assert.equal(cue.position, 1);
  assert.ok(cue.pan > 0 && cue.frequency > 96);
});

test("formation parsing and toroidal matching preserve tracked voices and release dissolved ones", () => {
  const incoming = parseFormations([0.95, 0.1, 0.3, 0, -0.4, -0.2, 0.2, 2.4]);
  assert.deepEqual(incoming, [
    { x: 0.95, y: 0.1, share: 0.3, species: 0 },
    { x: -0.4, y: -0.2, share: 0.2, species: 2 },
  ]);

  const tracked = [
    { x: -0.96, y: 0.1, share: 0.25, species: 0, voice: 0, degree: 0, lastSeen: 10 },
    { x: 0.2, y: 0.2, share: 0.1, species: 1, voice: 1, degree: 3, lastSeen: 9 },
  ];
  const result = matchFormations(tracked, incoming, 10.1);
  assert.equal(result.kept.length, 1);
  assert.equal(result.kept[0].voice, 0);
  assert.equal(result.kept[0].x, 0.95);
  assert.equal(result.released.length, 1);
  assert.equal(result.released[0].voice, 1);
  assert.equal(result.unmatched.length, 1);
  assert.equal(result.unmatched[0].species, 2);

  const voiceParams = computeFormationVoiceParams(48, result.kept[0], [0.5, 0.8, 0, 0, 1, 0, 0], 0.5, false);
  const mutedParams = computeFormationVoiceParams(48, result.kept[0], [0.5, 0.8, 0, 0, 1, 0, 0], 0.5, true);
  assert.ok(voiceParams.gain > 0.01);
  assert.equal(mutedParams.gain, 0.0001);
  assert.equal(voiceParams.pan, clampPan(0.95));
});
