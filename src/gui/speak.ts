import { createSignal } from "solid-js"
import type { IpcClient, SetupContext } from "@opencode/plugin/gui"
import { VoiceRpc } from "../rpc"
import { cleanForSpeech, chunkForSpeech } from "../speech-text"
import { firstVoiceForLanguage, resolveVoiceLanguage } from "../voice-language"
import { Speech } from "./contract"
import type { definition } from "./definition"

export interface VoiceOption {
  id: string
  label: string
  locale?: string
}

export interface Speaker {
  speaking(): boolean
  paused(): boolean
  backend(): "web" | "sapi" | "edge" | "none"
  engine(): "edge" | "system"
  voice(): string
  error(): string
  canPause(): boolean
  setConfig(input: { engine?: string; voice?: string }): void
  voices(): VoiceOption[]
  refreshVoices(): Promise<void>
  applyVoiceLanguage(language: string): Promise<void>
  lastAssistantText(): Promise<string>
  speak(text: string): Promise<boolean>
  cancel(): void
  pause(): void
  resume(): void
  togglePause(): void
  restart(): Promise<boolean>
  preview(): Promise<boolean>
}

export { cleanForSpeech, chunkForSpeech } from "../speech-text"

export function createSpeaker(
  ctx: SetupContext<typeof definition>,
  speech: IpcClient<typeof Speech.spec>,
  t: (key: string, params?: Record<string, string | number | boolean>) => string,
): Speaker {
  const prefs = ctx.stores.speech
  const tts = ctx.stores.tts
  const initial = tts.value

  const [engine, setEngine] = createSignal<"edge" | "system">(initial.engine === "edge" ? "edge" : "system")
  const [voice, setVoice] = createSignal(initial.voice)

  const setConfig = (input: { engine?: string; voice?: string }) => {
    if (input.engine === "edge" || input.engine === "system") setEngine(input.engine)
    if (input.voice !== undefined) setVoice(input.voice)
  }

  const [speaking, setSpeaking] = createSignal(false)
  const [paused, setPaused] = createSignal(false)
  const [voices, setVoices] = createSignal<VoiceOption[]>([])
  const [error, setError] = createSignal("")
  const [backend, setBackend] = createSignal<"web" | "sapi" | "edge" | "none">("none")

  let generation = 0
  let queue: string[] = []
  let lastText = ""
  let currentAudio: HTMLAudioElement | undefined
  let currentUrl: string | undefined
  const edgeCache = new Map<string, string[]>()

  const synth = () =>
    typeof globalThis.speechSynthesis !== "undefined" ? globalThis.speechSynthesis : undefined

  const pickVoice = () => {
    const available = synth()?.getVoices() ?? []
    if (available.length === 0) return undefined

    const base = resolveVoiceLanguage(tts.value.language, ctx.locale.locale())
    const matching = available.filter((voice) => voice.lang.toLowerCase().startsWith(base))

    const wanted = prefs.value.voiceURI
    if (wanted) {
      const chosen = available.find((voice) => voice.voiceURI === wanted)
      if (chosen && (matching.length === 0 || matching.includes(chosen))) return chosen
    }

    return matching[0] ?? available[0]
  }

  const refreshVoices = async () => {
    if (engine() === "edge") {
      try {
        const list = (await ctx.client.rpc(VoiceRpc).edgeVoices({})) as unknown as Array<{
          id: string
          label: string
          locale?: string
        }>
        if (list.length > 0) {
          setVoices(list.map((voice) => ({ id: voice.id, label: voice.label, locale: voice.locale })))
          setError("")
        } else {
          setError(t("speech.edge.error"))
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      setBackend("edge")
      return
    }

    setError("")
    const available = synth()?.getVoices() ?? []

    if (available.length > 0) {
      setVoices(
        available.map((voice) => ({
          id: voice.voiceURI,
          label: `${voice.name} — ${voice.lang}`,
          locale: voice.lang,
        })),
      )
      setBackend("web")
      return
    }

    try {
      const names = await speech.voices()
      if (names.length > 0) {
        setVoices(names.map((name) => ({ id: name, label: name })))
        setBackend("sapi")
        return
      }
    } catch {
      // Main is unreachable or PowerShell failed; treat as no voices.
    }

    setBackend("none")
  }

  const applyVoiceLanguage = async (language: string) => {
    if (engine() !== "edge") return

    if (voices().length === 0) await refreshVoices()

    const picked = firstVoiceForLanguage(voices(), language)
    if (!picked || picked.id === voice()) return

    setVoice(picked.id)
    tts.update((draft) => {
      draft.voice = picked.id
    })
  }

  const stopAudio = () => {
    if (currentAudio) {
      currentAudio.onended = null
      currentAudio.onerror = null
      currentAudio.pause()
      currentAudio = undefined
    }
    if (currentUrl) {
      URL.revokeObjectURL(currentUrl)
      currentUrl = undefined
    }
  }

  const cancel = () => {
    generation++
    queue = []
    synth()?.cancel()
    stopAudio()
    setPaused(false)
    setSpeaking(false)
    if (backend() === "sapi") void speech.stop().catch(() => {})
  }

  const canPause = () => backend() === "web" || backend() === "edge"

  const pause = () => {
    if (!speaking() || paused() || !canPause()) return
    if (backend() === "edge") {
      currentAudio?.pause()
      setPaused(true)
      return
    }
    synth()?.pause()
    setPaused(true)
  }

  const resume = () => {
    if (!speaking() || !paused() || !canPause()) return
    if (backend() === "edge") {
      void currentAudio?.play().catch(() => {})
      setPaused(false)
      return
    }
    synth()?.resume()
    setPaused(false)
  }

  const togglePause = () => {
    if (paused()) resume()
    else pause()
  }

  const restart = () => {
    if (!lastText) return Promise.resolve(false)
    return speak(lastText)
  }

  const speakEdge = (cleaned: string) => {
    const language = resolveVoiceLanguage(tts.value.language, ctx.locale.locale())
    const selected = voice() || firstVoiceForLanguage(voices(), language)?.id || "en-US-AriaNeural"
    const rate = prefs.value.rate
    const blocks = chunkForSpeech(cleaned, 4000)
    const key = `${selected}|${rate}|${cleaned}`
    const cached = edgeCache.get(key) ?? []

    edgeCache.clear()
    edgeCache.set(key, cached)

    const gen = generation
    setSpeaking(true)
    setPaused(false)

    const play = (index: number) => {
      if (gen !== generation) return
      if (index >= blocks.length) {
        setPaused(false)
        setSpeaking(false)
        return
      }

      void (async () => {
        let encoded = cached[index]

        try {
          if (!encoded) {
            encoded = (await ctx.client.rpc(VoiceRpc).edgeSpeak({
              text: blocks[index] ?? "",
              voice: selected,
              rate,
            })) as string
            cached[index] = encoded
          }
        } catch {
          if (gen === generation) {
            setPaused(false)
            setSpeaking(false)
            ctx.toast.show({
              variant: "error",
              title: t("read.title"),
              description: t("error.edge"),
            })
          }
          return
        }

        if (gen !== generation) return

        const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
        const url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }))

        stopAudio()
        currentUrl = url

        const audio = new Audio(url)
        currentAudio = audio
        audio.onended = () => {
          if (gen !== generation) return
          stopAudio()
          play(index + 1)
        }
        audio.onerror = () => {
          if (gen !== generation) return
          stopAudio()
          setPaused(false)
          setSpeaking(false)
        }

        await audio.play().catch(() => {
          if (gen !== generation) return
          stopAudio()
          setPaused(false)
          setSpeaking(false)
          ctx.toast.show({
            variant: "error",
            title: t("read.title"),
            description: t("error.edge"),
          })
        })
      })()
    }

    play(0)
    return true
  }

  const speak = async (text: string) => {
    lastText = text
    const cleaned = cleanForSpeech(text, prefs.value.skipCode)
    if (!cleaned) return false

    cancel()
    await refreshVoices()

    if (engine() === "edge") {
      return speakEdge(cleaned)
    }
    if (backend() === "web") {
      const engine = synth()
      if (!engine) return false

      const voice = pickVoice()
      const rate = prefs.value.rate
      const gen = generation
      queue = chunkForSpeech(cleaned)
      setSpeaking(true)
      setPaused(false)

      const pump = () => {
        if (gen !== generation) return
        const next = queue.shift()
        if (!next) {
          setPaused(false)
          setSpeaking(false)
          return
        }

        const utterance = new SpeechSynthesisUtterance(next)
        if (voice) utterance.voice = voice
        if (voice?.lang) utterance.lang = voice.lang
        utterance.rate = rate
        utterance.onend = pump
        utterance.onerror = pump
        engine.speak(utterance)
      }

      pump()
      return true
    }

    if (backend() === "sapi") {
      setSpeaking(true)
      setPaused(false)
      try {
        await speech.speak({
          text: cleaned,
          rate: prefs.value.rate,
          voice: prefs.value.voiceURI,
        })
      } catch (cause) {
        setSpeaking(false)
        throw cause
      }
      return true
    }

    setSpeaking(false)
    throw new Error(t("read.noVoices"))
  }

  const lastAssistantText = async () => {
    const session = ctx.sessions.current()
    if (!session) return ""

    // The session may live on another server than the one that runs the plugin
    // (the desktop app can show WSL and Windows servers side by side), so ask
    // the session's own server instead of `ctx.client`.
    const page = await session.server.client.message.list({
      sessionID: session.id,
      type: "assistant",
      order: "desc",
      limit: 1,
    })

    const message = page.data[0]
    if (!message || message.type !== "assistant") return ""

    return message.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n")
  }

  speech.on("done", () => {
    setPaused(false)
    setSpeaking(false)
  })

  const synthEngine = synth()
  synthEngine?.addEventListener?.("voiceschanged", () => void refreshVoices())
  void refreshVoices()

  const preview = async () => {
    const started = await speak(t("speech.preview.text"))
    if (started) {
      const detail =
        engine() === "edge"
          ? `Edge · ${voice()}`
          : `${backend()} · ${prefs.value.voiceURI || "auto"}`
      ctx.toast.show({ variant: "default", title: t("read.title"), description: detail })
    }
    return started
  }

  return {
    speaking,
    paused,
    backend,
    engine,
    voice,
    error,
    canPause,
    setConfig,
    voices,
    refreshVoices,
    applyVoiceLanguage,
    lastAssistantText,
    speak,
    cancel,
    pause,
    resume,
    togglePause,
    restart,
    preview,
  }
}
