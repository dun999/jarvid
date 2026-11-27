import { pcm16LeToFloat32 } from '../src/lib/pcmWav';

let whisperTranscriberPromise: Promise<any> | null = null;

async function getLocalWhisper() {
  if (!whisperTranscriberPromise) {
    whisperTranscriberPromise = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.allowLocalModels = true;
      // Use WASM ONNX backend so Bun runs cleanly without native postinstall scripts
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.numThreads = 4;
      }
      console.log('[STT] Loading local Whisper Tiny EN model (onnx-community/whisper-tiny.en)...');
      const transcriber = await pipeline(
        'automatic-speech-recognition',
        'onnx-community/whisper-tiny.en',
        {
          dtype: 'q8',
          device: 'wasm',
        }
      );
      console.log('[STT] Local Whisper Tiny EN ready.');
      return transcriber;
    })().catch((err) => {
      whisperTranscriberPromise = null;
      throw err;
    });
  }
  return whisperTranscriberPromise;
}

export function warmUpWhisperInBackground() {
  // Pre-warm local Whisper after startup when no cloud STT key is set (opt out via PREWARM_WHISPER=0)
  if (process.env.PREWARM_WHISPER === '0') return;
  if (process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY) return;
  setTimeout(() => {
    getLocalWhisper().catch((e) => console.warn('[STT] Background warmup skipped:', e?.message));
  }, 1500);
}

export function extractWavPcmPayload(rawBytes: Uint8Array): Uint8Array {
  const isRiffWav =
    rawBytes.byteLength > 44 &&
    rawBytes[0] === 0x52 && // 'R'
    rawBytes[1] === 0x49 && // 'I'
    rawBytes[2] === 0x46 && // 'F'
    rawBytes[3] === 0x46; // 'F'

  if (!isRiffWav) return rawBytes;

  // Locate the 'data' subchunk properly instead of assuming a fixed 44-byte header
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  let offset = 12;
  while (offset + 8 <= rawBytes.byteLength) {
    const isDataChunk =
      rawBytes[offset] === 0x64 && // 'd'
      rawBytes[offset + 1] === 0x61 && // 'a'
      rawBytes[offset + 2] === 0x74 && // 't'
      rawBytes[offset + 3] === 0x61; // 'a'
    const chunkSize = view.getUint32(offset + 4, true);
    if (isDataChunk) {
      const start = offset + 8;
      const end = Math.min(rawBytes.byteLength, start + chunkSize);
      return rawBytes.subarray(start, end);
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  return rawBytes.subarray(44);
}

export async function transcribeAudioBuffer(
  rawBytes: Uint8Array,
  contentType: string
): Promise<{ text: string; provider: string; latencyMs: number }> {
  const startedAt = performance.now();

  // 1. Optional fast cloud Whisper override if user sets GROQ_API_KEY or OPENAI_API_KEY
  const groqKey = process.env.GROQ_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;

  if ((groqKey || openaiKey) && contentType.includes('wav')) {
    const endpoint = groqKey
      ? 'https://api.groq.com/openai/v1/audio/transcriptions'
      : 'https://api.openai.com/v1/audio/transcriptions';
    const model = groqKey ? 'whisper-large-v3-turbo' : 'whisper-1';
    const apiKey = groqKey || openaiKey;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const form = new FormData();
      form.append(
        'file',
        new Blob([rawBytes.slice().buffer as ArrayBuffer], { type: 'audio/wav' }),
        'g2-mic.wav'
      );
      form.append('model', model);
      form.append('language', 'en');

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: controller.signal,
      });

      if (res.ok) {
        const json = (await res.json()) as { text?: string };
        return {
          text: (json.text || '').trim(),
          provider: groqKey ? 'groq-whisper' : 'openai-whisper',
          latencyMs: Math.round(performance.now() - startedAt),
        };
      }
      console.warn(`[STT] Cloud Whisper HTTP ${res.status}, falling back to local Whisper.`);
    } catch (err: any) {
      console.warn('[STT] Cloud Whisper failed, falling back to local Whisper:', err?.message);
    } finally {
      clearTimeout(timer);
    }
  }

  // 2. Default: Zero-config local Whisper Tiny EN on 16kHz PCM
  const pcmPayload = extractWavPcmPayload(rawBytes);
  const float32Audio = pcm16LeToFloat32(pcmPayload);

  if (float32Audio.length < 1600) {
    return { text: '', provider: 'local-whisper-short', latencyMs: 0 };
  }

  const transcriber = await getLocalWhisper();
  const output = await transcriber(float32Audio, {
    chunk_length_s: 15,
    stride_length_s: 3,
    return_timestamps: false,
  });

  const text = (typeof output?.text === 'string' ? output.text : '').trim();
  return {
    text,
    provider: 'local-whisper-tiny.en',
    latencyMs: Math.round(performance.now() - startedAt),
  };
}
