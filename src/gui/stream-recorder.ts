export interface PcmStream {
  stop(): Promise<void>
  cancel(): void
}

export interface PcmStreamOptions {
  chunkMs?: number
  deviceId?: string
  onChunk: (pcmBase64: string) => void | Promise<void>
}

function toBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  let binary = ""
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples
  const ratio = from / to
  const length = Math.max(1, Math.floor(samples.length / ratio))
  const output = new Float32Array(length)
  for (let index = 0; index < length; index += 1) {
    const start = Math.floor(index * ratio)
    const end = Math.min(samples.length, Math.floor((index + 1) * ratio))
    let sum = 0
    for (let source = start; source < end; source += 1) sum += samples[source] ?? 0
    output[index] = end > start ? sum / (end - start) : 0
  }
  return output
}

/**
 * Captures microphone audio as 16 kHz mono float32 PCM and delivers it in
 * small chunks. Chromium usually honors the requested sample rate; if it does
 * not, each buffer is resampled before it is sent.
 */
export async function startPcmStreaming(options: PcmStreamOptions): Promise<PcmStream> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
    },
  })

  const context = new AudioContext({ sampleRate: 16000 })
  if (context.state === "suspended") await context.resume()
  const source = context.createMediaStreamSource(stream)
  const processor = context.createScriptProcessor(4096, 1, 1)
  const chunkSamples = Math.max(1280, Math.round((options.chunkMs ?? 240) * 16))
  let pending: Float32Array[] = []
  let pendingSamples = 0
  let closed = false
  let chain: Promise<void> = Promise.resolve()

  const emit = (samples: Float32Array) => {
    if (closed || samples.length === 0) return
    const payload = toBase64(samples)
    chain = chain
      .then(() => options.onChunk(payload))
      .catch(() => {})
  }

  const flush = () => {
    if (pendingSamples === 0) return
    const merged = new Float32Array(pendingSamples)
    let offset = 0
    for (const part of pending) {
      merged.set(part, offset)
      offset += part.length
    }
    pending = []
    pendingSamples = 0
    emit(merged)
  }

  processor.onaudioprocess = (event) => {
    if (closed) return
    const input = event.inputBuffer.getChannelData(0)
    const samples = resample(input, context.sampleRate, 16000)
    pending.push(new Float32Array(samples))
    pendingSamples += samples.length
    if (pendingSamples >= chunkSamples) flush()
  }

  source.connect(processor)
  processor.connect(context.destination)

  const close = async (flushPending: boolean) => {
    if (closed) return
    if (flushPending) flush()
    closed = true
    processor.onaudioprocess = null
    try {
      source.disconnect()
      processor.disconnect()
      stream.getTracks().forEach((track) => track.stop())
      await context.close()
    } catch {
      // Already closed.
    }
    await chain
  }

  return {
    stop: () => close(true),
    cancel: () => void close(false),
  }
}
