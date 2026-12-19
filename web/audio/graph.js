import { MAX_FORMATION_VOICES } from "../simulation-contract.js";
import {
  makeImpulseResponse,
  makeNoiseBuffer,
  makeOctaveCurve,
  makeSaturationCurve,
} from "./dsp.js";
import { PARTIALS } from "./mapping.js";

export function buildAudioGraph(context, destination, currentRoot) {
  // Master chain: gain -> subsonic highpass -> tape saturator -> tone
  // lowpass -> glue compressor -> safety limiter -> analyser -> out.
  const master = context.createGain();
  master.gain.value = 0.0001;
  const highpass = context.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 30;
  highpass.Q.value = 0.55;
  const saturator = context.createWaveShaper();
  saturator.curve = makeSaturationCurve(2.2);
  saturator.oversample = "4x";
  const masterFilter = context.createBiquadFilter();
  masterFilter.type = "lowpass";
  masterFilter.frequency.value = 3400;
  masterFilter.Q.value = 0.4;
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -20;
  compressor.knee.value = 18;
  compressor.ratio.value = 3;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.32;
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -4;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.12;
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.72;
  const meterSamples = new Float32Array(analyser.fftSize);
  master
    .connect(highpass)
    .connect(saturator)
    .connect(masterFilter)
    .connect(compressor)
    .connect(limiter)
    .connect(analyser)
    .connect(destination);
  // The production capture pipeline records this second pull from the same
  // mastered signal that reaches the speakers. Keeping the tap after the
  // limiter makes production video exports agree with interactive playback.
  const captureDestination = context.createMediaStreamDestination();
  limiter.connect(captureDestination);

  const dry = context.createGain();
  dry.gain.value = 0.88;
  dry.connect(master);

  // Shared pad bus for the sustained choir.
  const fieldPan = context.createStereoPanner();
  const padFilter = context.createBiquadFilter();
  padFilter.type = "lowpass";
  padFilter.frequency.value = 900;
  padFilter.Q.value = 1.2;
  padFilter.connect(fieldPan).connect(dry);

  const pans = [-0.74, 0.62, -0.34, 0.26, 0.78, -0.58];
  const voices = [];
  for (let index = 0; index < PARTIALS.length; index += 1) {
    const oscillator = context.createOscillator();
    oscillator.type = index < 4 ? "sine" : "triangle";
    oscillator.frequency.value = currentRoot * PARTIALS[index];
    oscillator.detune.value = (index - 2.5) * 2.1;
    // Slow audio-rate drift on the detune keeps the pad from freezing into
    // a static organ chord, with no JS timers involved.
    const drift = context.createOscillator();
    drift.frequency.value = 0.027 + index * 0.017;
    const driftDepth = context.createGain();
    driftDepth.gain.value = 3.2 + index * 0.7;
    drift.connect(driftDepth).connect(oscillator.detune);
    drift.start();
    const gain = context.createGain();
    gain.gain.value = 0.0001;
    const panner = context.createStereoPanner();
    panner.pan.value = pans[index];
    oscillator.connect(gain).connect(panner).connect(padFilter);
    oscillator.start();
    voices.push({ oscillator, gain, panner });
  }

  const sub = context.createOscillator();
  sub.type = "sine";
  sub.frequency.value = 36;
  const subFilter = context.createBiquadFilter();
  subFilter.type = "lowpass";
  subFilter.frequency.value = 110;
  const subGain = context.createGain();
  subGain.gain.value = 0.0001;
  sub.connect(subFilter).connect(subGain).connect(dry);
  sub.start();

  const noiseSource = context.createBufferSource();
  noiseSource.buffer = makeNoiseBuffer(context, 0xa5a5_41c3);
  noiseSource.loop = true;
  const noiseFilter = context.createBiquadFilter();
  noiseFilter.type = "bandpass";
  noiseFilter.frequency.value = 520;
  noiseFilter.Q.value = 0.58;
  const noiseGain = context.createGain();
  noiseGain.gain.value = 0.0001;
  noiseSource.connect(noiseFilter).connect(noiseGain).connect(dry);
  noiseSource.start();

  // One restrained confirmation voice makes controls feel connected to the
  // instrument without turning every slider movement into a melody.
  const controlOscillator = context.createOscillator();
  controlOscillator.type = "sine";
  controlOscillator.frequency.value = 180;
  const controlFilter = context.createBiquadFilter();
  controlFilter.type = "bandpass";
  controlFilter.frequency.value = 720;
  controlFilter.Q.value = 2.2;
  const controlGain = context.createGain();
  controlGain.gain.value = 0.0001;
  const controlPan = context.createStereoPanner();
  controlOscillator
    .connect(controlFilter)
    .connect(controlGain)
    .connect(controlPan)
    .connect(dry);
  controlOscillator.start();

  const delaySend = context.createGain();
  delaySend.gain.value = 0.24;
  const delay = context.createDelay(2.5);
  delay.delayTime.value = 0.61;
  const feedbackFilter = context.createBiquadFilter();
  feedbackFilter.type = "lowpass";
  feedbackFilter.frequency.value = 1350;
  const feedback = context.createGain();
  feedback.gain.value = 0.28;
  const delayWet = context.createGain();
  delayWet.gain.value = 0.25;
  dry.connect(delaySend).connect(delay);
  delay.connect(feedbackFilter).connect(feedback).connect(delay);
  delay.connect(delayWet).connect(master);

  // Convolution hall: procedurally generated early reflections plus a tail
  // whose spectrum darkens as it decays.
  const reverb = context.createConvolver();
  reverb.buffer = makeImpulseResponse(context, 0x17c9_ef31, 7.5);
  const reverbSend = context.createGain();
  reverbSend.gain.value = 0.4;
  const reverbGain = context.createGain();
  reverbGain.gain.value = 0.44;
  dry.connect(reverbSend).connect(reverb).connect(reverbGain).connect(master);

  // Shimmer: an octave-doubling waveshaper fed only into the reverb, so
  // bright harmonics appear as diffuse air rather than direct tone.
  const shimmerShaper = context.createWaveShaper();
  shimmerShaper.curve = makeOctaveCurve();
  shimmerShaper.oversample = "4x";
  const shimmerFilter = context.createBiquadFilter();
  shimmerFilter.type = "bandpass";
  shimmerFilter.frequency.value = 1700;
  shimmerFilter.Q.value = 0.5;
  const shimmerGain = context.createGain();
  shimmerGain.gain.value = 0.0001;
  padFilter.connect(shimmerShaper).connect(shimmerFilter).connect(shimmerGain).connect(reverb);

  // Formation choir: one sustained voice per visible cell cluster, panned to
  // where the cluster actually sits on screen.
  const formationBus = context.createGain();
  formationBus.gain.value = 0.9;
  formationBus.connect(dry);
  const formationReverbSend = context.createGain();
  formationReverbSend.gain.value = 0.5;
  formationBus.connect(formationReverbSend).connect(reverb);
  const formationVoices = [];
  for (let index = 0; index < MAX_FORMATION_VOICES; index += 1) {
    const primary = context.createOscillator();
    primary.type = "sine";
    primary.frequency.value = 220;
    const partner = context.createOscillator();
    partner.type = "triangle";
    partner.frequency.value = 440;
    const partnerGain = context.createGain();
    partnerGain.gain.value = 0.22;
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 1200;
    filter.Q.value = 0.8;
    const gain = context.createGain();
    gain.gain.value = 0.0001;
    const panner = context.createStereoPanner();
    primary.connect(filter);
    partner.connect(partnerGain).connect(filter);
    filter.connect(gain).connect(panner).connect(formationBus);
    primary.start();
    partner.start();
    formationVoices.push({ primary, partner, filter, gain, panner, busy: false });
  }

  // One coherent breath across the whole mix (about six breaths per minute):
  // pad level, sub level, and master brightness move together.
  const breath = context.createOscillator();
  breath.frequency.value = 0.1;
  const breathPad = context.createGain();
  breathPad.gain.value = 55;
  breath.connect(breathPad).connect(padFilter.frequency);
  const breathSub = context.createGain();
  breathSub.gain.value = 0.006;
  breath.connect(breathSub).connect(subGain.gain);
  const breathTone = context.createGain();
  breathTone.gain.value = 160;
  breath.connect(breathTone).connect(masterFilter.frequency);
  breath.start();

  return {
    master,
    highpass,
    saturator,
    masterFilter,
    compressor,
    limiter,
    analyser,
    meterSamples,
    captureDestination,
    dry,
    fieldPan,
    padFilter,
    voices,
    sub,
    subFilter,
    subGain,
    noiseSource,
    noiseFilter,
    noiseGain,
    controlOscillator,
    controlFilter,
    controlGain,
    controlPan,
    delaySend,
    delay,
    feedbackFilter,
    feedback,
    delayWet,
    reverb,
    reverbSend,
    reverbGain,
    shimmerShaper,
    shimmerFilter,
    shimmerGain,
    formationBus,
    formationReverbSend,
    formationVoices,
    breath,
  };
}
