import { claimPlaybackSession, seededRandom } from "./audio/dsp.js";
import { buildAudioGraph } from "./audio/graph.js";
import {
  clampPan,
  computeControlCue,
  computeFieldModulation,
  computeFieldNoteParams,
  computeFormationVoiceParams,
  computeNextNoteDelay,
  computePadVoiceParams,
  computeTargetRoot,
  formationFrequency,
  MASTER_LEVEL,
  matchFormations,
  normalizeInteraction,
  normalizePerformance,
  parseFormations,
  SCALE,
} from "./audio/mapping.js";

/**
 * Projects simulation metrics, formations, and interactions through a
 * self-contained native Web Audio graph.
 */
export class ConfluonAudio {
  constructor(seed) {
    this.random = seededRandom(seed ^ 0x91e1_0da5);
    this.context = null;
    this.startPromise = null;
    this.voices = [];
    this.formationVoices = [];
    this.tracked = [];
    this.level = 0.74;
    this.tone = 0.55;
    this.paused = false;
    this.lastStrike = -Infinity;
    this.lastEmergence = -Infinity;
    this.nextNoteTime = Infinity;
    this.currentRoot = 48;
    this.performance = {
      ecology: 1,
      flow: 1,
      gesture: 1,
      glow: 1,
      memory: 0.42,
    };
    this.interaction = {
      influencing: false,
      active: false,
      present: false,
      strength: 0,
      twist: 0,
      impulse: 0,
      motion: 0,
      pan: 0,
    };
    this.lastControlCue = null;
  }

  async start() {
    claimPlaybackSession();
    if (this.startPromise) return this.startPromise;
    if (this.context) {
      await this.resume();
      return;
    }

    this.startPromise = this.initialize().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async initialize() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error("Web Audio is not supported in this browser");

    const context = new AudioContextClass({ latencyHint: "interactive" });
    try {
      // Resume in the gesture before generating rate-dependent buffers. WebKit
      // can change the hardware rate as its playback session becomes active.
      await context.resume();
      if (context.state !== "running") throw new Error(`Audio context remained ${context.state}`);
      this.buildGraph(context);
      this.master.gain.setTargetAtTime(
        this.paused ? 0.0001 : this.targetLevel(),
        context.currentTime,
        0.36,
      );
      this.nextNoteTime = context.currentTime + 0.35;
      // Frame updates can only see a complete graph, never a half-built one.
      this.context = context;
    } catch (error) {
      this.voices = [];
      this.formationVoices = [];
      this.tracked = [];
      this.captureDestination = null;
      this.analyser = null;
      this.master = null;
      this.nextNoteTime = Infinity;
      await context.close().catch(() => {});
      throw error;
    }
  }

  buildGraph(context, destination = context.destination) {
    Object.assign(this, buildAudioGraph(context, destination, this.currentRoot));
  }

  async resume() {
    if (!this.context) return;
    claimPlaybackSession();
    await this.context.resume();
    if (this.context.state !== "running") {
      throw new Error(`Audio context remained ${this.context.state}`);
    }
    if (!this.paused && !this.fadingUntil) {
      this.master.gain.setTargetAtTime(this.targetLevel(), this.context.currentTime, 0.18);
    }
  }

  wake() {
    if (!this.context) return;
    const now = this.context.currentTime;
    const root = this.currentRoot * 2;
    [0, 7, 14].forEach((semitones, index) => {
      this.playTone(root * Math.pow(2, semitones / 12), 0.09 - index * 0.012, now + index * 0.12, 5.2, -0.5 + index * 0.5);
    });
    this.nextNoteTime = now + 1.1;
  }

  update(metrics, formations = []) {
    if (!this.context) return;
    const [energy, coherence, activity, density, formationCount, , encounters = 0] = metrics;
    const now = this.context.currentTime;
    const targetRoot = computeTargetRoot(energy, formationCount);
    this.currentRoot += (targetRoot - this.currentRoot) * 0.012;

    const modulation = computeFieldModulation({
      currentRoot: this.currentRoot,
      energy,
      coherence,
      activity,
      density,
      encounters,
      tone: this.tone,
      performance: this.performance,
      contact: this.interaction,
      now,
    });

    this.voices.forEach((voice, index) => {
      const params = computePadVoiceParams(index, this.currentRoot, {
        coherence,
        activity,
        density,
        encounters,
        tone: this.tone,
        contactPressure: modulation.contactPressure,
        now,
      });
      voice.oscillator.frequency.setTargetAtTime(params.frequency, now, 0.65 + index * 0.1);
      voice.oscillator.detune.setTargetAtTime(params.detune, now, 0.8);
      voice.gain.gain.setTargetAtTime(params.level, now, 0.34 + index * 0.05);
      voice.panner.pan.setTargetAtTime(params.pan, now, 0.75);
    });

    this.sub.frequency.setTargetAtTime(modulation.subFrequency, now, 0.8);
    this.subGain.gain.setTargetAtTime(modulation.subGain, now, 0.6);
    this.padFilter.frequency.setTargetAtTime(modulation.padFilterFrequency, now, 0.32);
    this.padFilter.Q.setTargetAtTime(modulation.padFilterQ, now, 0.4);
    this.fieldPan.pan.setTargetAtTime(modulation.fieldPan, now, 0.32);
    this.masterFilter.frequency.setTargetAtTime(modulation.masterFilterFrequency, now, 0.5);
    this.noiseFilter.frequency.setTargetAtTime(modulation.noiseFilterFrequency, now, 0.38);
    this.noiseGain.gain.setTargetAtTime(modulation.noiseGain, now, 0.28);
    this.shimmerGain.gain.setTargetAtTime(modulation.shimmerGain, now, 0.9);
    this.delay.delayTime.setTargetAtTime(modulation.delayTime, now, 0.7);
    this.feedback.gain.setTargetAtTime(modulation.delayFeedback, now, 0.6);
    this.reverbGain.gain.setTargetAtTime(modulation.reverbGain, now, 0.8);

    this.updateFormations(formations, now, metrics);

    if (!this.paused && now >= this.nextNoteTime) {
      this.playFieldNote(metrics, formations, now);
      this.nextNoteTime = now + computeNextNoteDelay(metrics, this.performance.flow, this.random);
    }
  }

  /**
   * Match the reported formations to tracked voices by proximity, so each
   * visible cluster keeps one sustained tone that follows it across the
   * stereo image. A newly-born formation rings a soft emergence bell at its
   * own screen position.
   */
  updateFormations(formations, now, metrics) {
    const incoming = parseFormations(formations);
    const { kept, released, unmatched } = matchFormations(this.tracked, incoming, now);

    // Release voices for formations that dissolved.
    for (const track of released) {
      const voice = this.formationVoices[track.voice];
      voice.gain.gain.setTargetAtTime(0.0001, now, 1.4);
      voice.busy = false;
    }
    this.tracked = kept;

    // Adopt newly visible formations.
    for (const candidate of unmatched) {
      const slot = this.formationVoices.findIndex((voice) => !voice.busy);
      if (slot < 0) break;
      const voice = this.formationVoices[slot];
      voice.busy = true;
      const track = {
        ...candidate,
        voice: slot,
        degree: (slot * 2 + candidate.species * 3) % SCALE.length,
        lastSeen: now,
      };
      this.tracked.push(track);
      if (!this.paused && now - this.lastEmergence > 0.5) {
        // The emergence bell speaks from where the new cell appeared.
        const frequency = this.formationFrequency(track);
        this.playTone(frequency * 2, 0.028 + candidate.share * 0.1, now + 0.02, 6.5, clampPan(candidate.x));
        this.lastEmergence = now;
      }
    }

    // Steer every active voice toward its formation's position and weight.
    for (const track of this.tracked) {
      const voice = this.formationVoices[track.voice];
      const params = computeFormationVoiceParams(this.currentRoot, track, metrics, this.tone, this.paused);
      voice.primary.frequency.setTargetAtTime(params.frequency, now, 0.7);
      voice.partner.frequency.setTargetAtTime(params.partnerFrequency, now, 0.7);
      voice.filter.frequency.setTargetAtTime(params.filterFrequency, now, 0.6);
      voice.gain.gain.setTargetAtTime(params.gain, now, 1.1);
      voice.panner.pan.setTargetAtTime(params.pan, now, 0.8);
    }
  }

  formationFrequency(track) {
    return formationFrequency(this.currentRoot, track);
  }

  playFieldNote(metrics, formations, when) {
    const note = computeFieldNoteParams(this.currentRoot, metrics, formations, this.random);
    this.playTone(note.frequency, note.peak, when, note.duration, note.pan);
  }

  playTone(frequency, peak, when, duration, pan) {
    if (!this.context) return;
    const oscillator = this.context.createOscillator();
    oscillator.type = frequency > 420 ? "sine" : "triangle";
    oscillator.frequency.setValueAtTime(frequency, when);
    oscillator.detune.setValueAtTime((this.random() - 0.5) * 5, when);
    const filter = this.context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = Math.min(4200, frequency * (3.1 + this.tone * 3.0));
    filter.Q.value = 0.7;
    const gain = this.context.createGain();
    const panner = this.context.createStereoPanner();
    panner.pan.value = clampPan(pan);
    const attack = Math.min(duration * 0.4, 0.9);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(Math.max(0.0002, peak), when + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
    oscillator.connect(filter).connect(gain).connect(panner).connect(this.dry);
    oscillator.start(when);
    oscillator.stop(when + duration + 0.1);
  }

  strike(intensity, energy = 0.5, pan = null) {
    if (!this.context || this.paused) return;
    const now = this.context.currentTime;
    if (now - this.lastStrike < 0.62) return;
    this.lastStrike = now;

    const oscillator = this.context.createOscillator();
    oscillator.type = energy > 0.55 ? "triangle" : "sine";
    const filter = this.context.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 420 + energy * 1050;
    filter.Q.value = 5 + intensity * 8;
    const gain = this.context.createGain();
    const panner = this.context.createStereoPanner();
    panner.pan.value = pan === null ? this.random() * 1.6 - 0.8 : clampPan(pan);
    const degree = SCALE[Math.floor(this.random() * 5)];
    oscillator.frequency.value = this.currentRoot * Math.pow(2, degree / 12);
    oscillator.frequency.exponentialRampToValueAtTime(oscillator.frequency.value * 0.72, now + 1.8);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.055 + intensity * 0.065, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.1 + intensity);
    oscillator.connect(filter).connect(gain).connect(panner).connect(this.dry);
    oscillator.start(now);
    oscillator.stop(now + 3.5);
  }

  captureStream() {
    return this.captureDestination?.stream ?? null;
  }

  reseed(seed) {
    this.random = seededRandom(seed ^ 0x91e1_0da5);
    this.currentRoot = 48;
    this.lastStrike = -Infinity;
    this.lastEmergence = -Infinity;
    this.nextNoteTime = this.context ? this.context.currentTime + 0.35 : Infinity;
    this.tracked = [];
    if (this.context) {
      const now = this.context.currentTime;
      for (const voice of this.formationVoices) {
        voice.busy = false;
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setTargetAtTime(0.0001, now, 0.08);
      }
    }
  }

  setPerformance(settings) {
    this.performance = normalizePerformance(settings);
  }

  setInteraction(interaction, pan = 0) {
    this.interaction = normalizeInteraction(interaction, pan);
  }

  cueControl(kind, value = 0.5) {
    if (!this.context || this.paused || !this.controlOscillator) return;
    const now = this.context.currentTime;
    const cue = computeControlCue(kind, value, this.currentRoot, this.tone);
    this.lastControlCue = { kind: cue.kind, position: cue.position, frequency: cue.frequency };
    this.controlOscillator.frequency.setTargetAtTime(cue.frequency, now, 0.035);
    this.controlFilter.frequency.setTargetAtTime(cue.filterFrequency, now, 0.04);
    this.controlPan.pan.setTargetAtTime(cue.pan, now, 0.04);
    this.controlGain.gain.cancelScheduledValues(now);
    this.controlGain.gain.setValueAtTime(Math.max(0.0001, this.controlGain.gain.value), now);
    this.controlGain.gain.linearRampToValueAtTime(0.014, now + 0.018);
    this.controlGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
  }

  setLevel(level) {
    this.level = Math.max(0, Math.min(1, level));
    if (this.context && !this.paused && !this.fadingUntil) {
      this.master.gain.setTargetAtTime(this.targetLevel(), this.context.currentTime, 0.1);
    }
  }

  setTone(tone) {
    this.tone = Math.max(0, Math.min(1, Number(tone)));
  }

  setPaused(paused) {
    this.paused = paused;
    if (!this.context) return;
    if (!paused) this.performanceEnded = false;
    const target = paused ? this.performanceEnded ? 0 : 0.0001 : this.targetLevel();
    this.master.gain.setTargetAtTime(target, this.context.currentTime, paused ? 0.1 : 0.38);
    if (!paused) this.nextNoteTime = Math.min(this.nextNoteTime, this.context.currentTime + 0.4);
  }

  // Controller transport uses the existing master; its idle/default signal
  // path is unchanged. Audio time owns the fade, independent of UI frame rate.
  fadeOut(seconds = 8) {
    if (!this.context || this.fadingUntil) return;
    const now = this.context.currentTime;
    const gain = this.master.gain;
    if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(now);
    else { const value = gain.value; gain.cancelScheduledValues(now); gain.setValueAtTime(value, now); }
    this.fadingUntil = now + seconds;
    gain.linearRampToValueAtTime(0, this.fadingUntil);
  }

  fadeFinished() {
    return !!this.fadingUntil && this.context.currentTime >= this.fadingUntil;
  }

  finishFade() {
    this.fadingUntil = 0;
    this.paused = true;
    this.performanceEnded = true;
    if (!this.context) return;
    this.master.gain.cancelScheduledValues(this.context.currentTime);
    this.master.gain.setValueAtTime(0, this.context.currentTime);
  }

  targetLevel() {
    return this.level * MASTER_LEVEL;
  }

  state() {
    return this.context?.state ?? "waiting";
  }

  meter() {
    if (!this.analyser || !this.context) {
      return { state: this.state(), rms: 0, peak: 0, level: this.level, paused: this.paused };
    }
    const samples = this.meterSamples;
    this.analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    let peak = 0;
    for (const sample of samples) {
      sum += sample * sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    return {
      state: this.state(),
      rms: Math.sqrt(sum / samples.length),
      peak,
      level: this.level,
      paused: this.paused,
    };
  }

  diagnostics() {
    return {
      state: this.state(),
      performance: { ...this.performance },
      interaction: { ...this.interaction },
      lastControlCue: this.lastControlCue ? { ...this.lastControlCue } : null,
    };
  }
}
