export function claimPlaybackSession() {
  try {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch {
    // AudioSession is a best-effort WebKit enhancement.
  }
}

export function makeSaturationCurve(drive) {
  const length = 1024;
  const curve = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const x = (index / (length - 1)) * 2 - 1;
    curve[index] = Math.tanh(drive * x) / Math.tanh(drive);
  }
  return curve;
}

export function makeOctaveCurve() {
  const length = 1024;
  const curve = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const x = (index / (length - 1)) * 2 - 1;
    curve[index] = 2 * x * x - 1;
  }
  return curve;
}

export function makeNoiseBuffer(context, seed) {
  const length = context.sampleRate * 4;
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    const random = seededRandom(seed ^ (channel * 0x9e37));
    let previous = 0;
    for (let index = 0; index < length; index += 1) {
      const white = random() * 2 - 1;
      previous = previous * 0.82 + white * 0.18;
      data[index] = previous * 0.72;
    }
  }
  return buffer;
}

/**
 * Procedural hall: sparse early reflections inside the first 180 ms, then a
 * noise tail whose lowpass closes as it decays so the room darkens naturally.
 */
export function makeImpulseResponse(context, seed, seconds) {
  const rate = context.sampleRate;
  const length = Math.floor(rate * seconds);
  const response = context.createBuffer(2, length, rate);
  for (let channel = 0; channel < response.numberOfChannels; channel += 1) {
    const data = response.getChannelData(channel);
    const random = seededRandom(seed ^ (channel * 0x51ed));
    for (let reflection = 0; reflection < 12; reflection += 1) {
      const at = Math.floor((0.008 + reflection * 0.014 + channel * 0.0017 * reflection) * rate);
      if (at >= length) continue;
      const sign = reflection % 2 === 0 ? 1 : -1;
      data[at] += sign * (0.5 - reflection * 0.035) * (0.7 + random() * 0.3);
    }
    let lowpass = 0;
    for (let index = 0; index < length; index += 1) {
      const t = index / rate;
      const cutoff = 0.04 + 0.5 * Math.exp(-t / 1.1);
      lowpass += cutoff * ((random() * 2 - 1) - lowpass);
      const decay = Math.exp(-t / (seconds * 0.42));
      const onset = 1 - Math.exp(-t / 0.015);
      data[index] += lowpass * decay * onset * 0.5;
    }
  }
  return response;
}

export function seededRandom(seed) {
  let value = seed >>> 0 || 1;
  return () => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) / 0xffffffff;
  };
}
