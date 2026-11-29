/**
 * Utilities for Even Realities G2 16kHz, 16-bit signed LE, mono PCM streams (`audioEvent.audioPcm`).
 */

export function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const c of chunks) totalLength += c.byteLength;
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    result.set(c, offset);
    offset += c.byteLength;
  }
  return result;
}

export function pcm16LeToFloat32(pcmBytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  const float32 = new Float32Array(sampleCount);
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    const int16 = view.getInt16(i * 2, true);
    float32[i] = int16 / 32768.0;
  }
  return float32;
}

export function computePcmRms(pcmBytes: Uint8Array): number {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  if (sampleCount === 0) return 0;
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const norm = view.getInt16(i * 2, true) / 32768.0;
    sumSq += norm * norm;
  }
  return Math.min(1, Math.sqrt(sumSq / sampleCount) * 3.2);
}

/**
 * Cleans a push-to-talk clip before local Whisper. It trims the silence before and after the
 * speech, because small Whisper models invent words in silence, and lifts quiet clips to a
 * normal speaking level, because Whisper's input features depend on volume. Clips that are
 * already loud keep their level.
 */
export function prepareSpeechForAsr(samples: Float32Array, sampleRate = 16000): Float32Array {
  const frame = Math.max(1, Math.round(sampleRate * 0.02)); // 20 ms frames
  const frameCount = Math.floor(samples.length / frame);
  if (frameCount < 3) return samples;

  const frameRms = new Float32Array(frameCount);
  let maxRms = 0;
  for (let f = 0; f < frameCount; f++) {
    let sumSq = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) sumSq += samples[i] * samples[i];
    frameRms[f] = Math.sqrt(sumSq / frame);
    if (frameRms[f] > maxRms) maxRms = frameRms[f];
  }
  if (maxRms < 1e-4) return samples; // digital silence: nothing to measure speech against

  // Speech frames are above 10% of the loudest frame and a small absolute floor
  const threshold = Math.max(maxRms * 0.1, 0.003);
  let first = 0;
  while (first < frameCount && frameRms[first] < threshold) first++;
  let last = frameCount - 1;
  while (last > first && frameRms[last] < threshold) last--;
  const pad = Math.round(sampleRate * 0.25); // keep 250 ms around the speech for soft consonants
  const trimmed = samples.subarray(
    Math.max(0, first * frame - pad),
    Math.min(samples.length, (last + 1) * frame + pad)
  );

  let peak = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const a = Math.abs(trimmed[i]);
    if (a > peak) peak = a;
  }
  // Quiet clips go to a 0.7 peak; the gain is capped so near-silent noise is not blown up
  const gain = peak > 0 && peak < 0.35 ? Math.min(0.7 / peak, 8) : 1;
  const out = new Float32Array(trimmed.length);
  for (let i = 0; i < trimmed.length; i++) out[i] = trimmed[i] * gain;
  return out;
}

export function encodePcm16LeToWav(pcmBytes: Uint8Array, sampleRate = 16000): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const out = new Uint8Array(buffer);
  out.set(pcmBytes.subarray(0, dataSize), 44);
  return out;
}
