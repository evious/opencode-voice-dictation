import { createSignal } from "solid-js"
import {
  Command,
  ComposerPill,
  SettingsPage,
  usePlugin,
  type ComposerPillRow,
  type ComposerPillProps,
  type ComposerPillView,
  type IconName,
  type MountedSession,
  type Plugin,
} from "@opencode/plugin/gui"
import { Dictation, Speech, VoiceTyping } from "./contract"
import type { definition } from "./definition"
import { createTranslator } from "./i18n"
import { baseLanguage, uiLocale } from "../languages"
import { resolveVoiceLanguage } from "../voice-language"
import { createSpeaker, type Speaker } from "./speak"
import { startPcmStreaming, type PcmStream } from "./stream-recorder"
import { VoiceSettings } from "./settings"
import { blobToBase64, startRecording, type Recording } from "./recorder"
import { errorMessage } from "./errors"
import { buildHotwords, buildWhisperPrompt, mergeTerms, termCount } from "../terms"
import { VoiceRpc } from "../rpc"

interface ReadAction {
  id: string
  label: string
  icon: IconName
  run: () => void
}

function ReadMenu(props: { actions: () => ReadAction[]; close: () => void }) {
  const ctx = usePlugin<typeof definition>()

  return (
    <>
      {props.actions().map((action) => (
        <ctx.ui.Button
          variant={action.id === "stop" ? "danger" : "neutral"}
          icon={action.icon}
          onClick={() => {
            action.run()
            props.close()
          }}
        >
          {action.label}
        </ctx.ui.Button>
      ))}
    </>
  )
}

/**
 * Window setup: the microphone pill above the composer, the keybind and the
 * `/dictado` slash command.
 */
export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const dictation = ctx.main(Dictation)
  const speech = ctx.main(Speech)
  const voiceTyping = ctx.main(VoiceTyping)
  const prefs = ctx.stores.prefs
  const t = createTranslator(ctx, () => prefs.value.uiLocale)
  const speaker = createSpeaker(ctx, speech, t)
  const tts = ctx.stores.tts
  const engine = ctx.stores.engine
  const whisper = ctx.stores.whisper
  const whisperCpp = ctx.stores.whispercpp
  const nemotron = ctx.stores.nemotron
  const recorderPrefs = ctx.stores.recorder
  const [windowsActive, setWindowsActive] = createSignal(false)
  const [whisperState, setWhisperState] = createSignal<"idle" | "recording" | "transcribing">("idle")

  // A stored voice from another language must not override the reading language.
  void speaker.applyVoiceLanguage(resolveVoiceLanguage(tts.value.language, ctx.locale.locale()))

  // The server keeps one interface language shared by Desktop and TUI.
  void ctx.client
    .rpc(VoiceRpc)
    .uiSettings({})
    .then((value) => {
      const { locale } = value as { locale: string }
      const shared = uiLocale(locale)
      if (shared !== prefs.value.uiLocale) {
        prefs.update((draft) => {
          draft.uiLocale = shared
        })
      }
    })
    .catch(() => {})

  // The server owns the OS: it decides which engines exist here. On Linux this
  // switches the default to whisper.cpp and drops the Windows-only engines.
  void ctx.client
    .rpc(VoiceRpc)
    .capabilities({})
    .then((value) => {
      const caps = value as { platform: string; engines: string[] }
      if (!caps.engines.includes(engine.value.mode) && caps.engines.length > 0) {
        engine.update((draft) => {
          draft.mode = caps.engines[0] ?? "windows"
        })
      }
    })
    .catch(() => {})

  const localMode = () =>
    engine.value.mode === "whisper" || engine.value.mode === "whispercpp" || engine.value.mode === "nemotron"
      ? engine.value.mode
      : undefined

  const termsForSession = (session: MountedSession | undefined) => {
    const key = session?.directory ?? ""
    const project = key ? ((prefs.value.projectTerms ?? {})[key] ?? "") : ""
    return mergeTerms(project, prefs.value.terms)
  }

  let targetSession: string | undefined
  let recording: Recording | undefined
  let nemotronStream: PcmStream | undefined
  let nemotronId: string | undefined
  let nemotronInserted = ""

  const reason = (code: string, detail: string, available: readonly string[]) => {
    switch (code) {
      case "LANGUAGE_NOT_AVAILABLE":
        return t("error.language", {
          locale: detail || prefs.value.locale,
          available: available.length > 0 ? available.join(", ") : "—",
        })
      case "NO_RECOGNIZERS":
        return t("error.none")
      case "MICROPHONE_UNAVAILABLE":
        return t("error.mic")
      case "SYSTEM_SPEECH_UNAVAILABLE":
        return t("error.system")
      case "ENGINE_EXIT":
        return t("error.exit")
      default:
        return t("error.unknown", { code })
    }
  }

  const start = () => {
    if (windowsActive()) {
      setWindowsActive(false)
      void voiceTyping.toggle().catch(() => {})
    }
    speaker.cancel()
    targetSession = ctx.sessions.current()?.key
    void dictation
      .start({
        locale:
          prefs.value.locale === "auto"
            ? baseLanguage(ctx.locale.locale())
            : prefs.value.locale,
        minConfidence: prefs.value.minConfidence,
        auto: prefs.value.locale === "auto",
      })
      .catch((cause: unknown) => {
        ctx.toast.show({
          variant: "error",
          title: t("error.title"),
          description: cause instanceof Error ? cause.message : String(cause),
        })
      })
  }

  const stop = () => {
    void dictation.stop().catch(() => {})
  }

  const toggleWindows = () => {
    speaker.cancel()
    ctx.screen.current()?.composer.focus()

    void voiceTyping
      .toggle()
      .then(() => setWindowsActive((value) => !value))
      .catch((cause: unknown) => {
        setWindowsActive(false)
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description:
            cause instanceof Error ? `${t("error.winh")} ${cause.message}` : t("error.winh"),
        })
      })
  }

  const localError = () =>
    t(
      localMode() === "whispercpp"
        ? "error.whispercpp"
        : localMode() === "nemotron"
          ? "error.nemotron"
          : "error.whisper",
    )

  const insertDelta = (text: string) => {
    if (!text) return
    const composer = ctx.screen.current()?.composer
    if (!composer) return
    const existing = composer.text()
    const separator = nemotronInserted.length === 0 && existing.length > 0 && !/\s$/.test(existing) ? " " : ""
    composer.insert(separator + text)
  }

  const startNemotron = async () => {
    const session = ctx.sessions.current()?.key
    if (!session) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: t("read.noSession"),
      })
      return
    }

    try {
      const { id } = (await ctx.client.rpc(VoiceRpc).nemotronStart({
        language: nemotron.value.language,
        model: nemotron.value.model,
      })) as { id: string }
      nemotronId = id
      nemotronInserted = ""
      targetSession = session

      nemotronStream = await startPcmStreaming({
        chunkMs: nemotron.value.chunkMs,
        deviceId: recorderPrefs.value.deviceId,
        onChunk: async (pcm) => {
          if (targetSession !== session) return
          const update = (await ctx.client.rpc(VoiceRpc).nemotronFeed({ id, pcm })) as {
            committed: string
            tentative: string
          }
          if (targetSession !== session) return
          if (update.committed.length > nemotronInserted.length) {
            insertDelta(update.committed.slice(nemotronInserted.length))
            nemotronInserted = update.committed
          }
        },
      })
      setWhisperState("recording")
    } catch (cause) {
      if (nemotronId) void ctx.client.rpc(VoiceRpc).nemotronCancel({ id: nemotronId }).catch(() => {})
      nemotronId = undefined
      setWhisperState("idle")
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: errorMessage(cause, localError()),
      })
    }
  }

  const stopNemotron = async () => {
    const current = nemotronStream
    const id = nemotronId
    nemotronStream = undefined
    nemotronId = undefined
    if (!current || !id) {
      setWhisperState("idle")
      return
    }

    setWhisperState("transcribing")
    try {
      await current.stop()
      const result = (await ctx.client.rpc(VoiceRpc).nemotronStop({ id })) as { text: string }
      const final = result.text.trim()

      if (targetSession && ctx.sessions.current()?.key !== targetSession) {
        ctx.toast.show({ variant: "error", title: t("error.title"), description: t("toast.discarded") })
        return
      }

      if (!final) {
        ctx.toast.show({
          variant: "default",
          title: t("pill.title"),
          description: t("nemotron.empty"),
        })
        return
      }

      if (final.startsWith(nemotronInserted)) {
        insertDelta(final.slice(nemotronInserted.length))
      } else if (final.length > nemotronInserted.length) {
        insertDelta(final.slice(nemotronInserted.length))
      }
      nemotronInserted = final
      ctx.screen.current()?.composer.focus()
    } catch (cause) {
      const message = errorMessage(cause, localError())
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: message.includes("FFMPEG_MISSING") ? t("error.ffmpeg") : message,
      })
    } finally {
      setWhisperState("idle")
    }
  }

  const startLocal = async () => {
    if (whisperState() !== "idle") return
    speaker.cancel()

    if (localMode() === "nemotron") {
      await startNemotron()
      return
    }

    targetSession = ctx.sessions.current()?.key
    try {
      recording = await startRecording(recorderPrefs.value.deviceId)
      setWhisperState("recording")
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: errorMessage(cause, localError()),
      })
    }
  }

  const cancelLocal = () => {
    const stream = nemotronStream
    nemotronStream = undefined
    stream?.cancel()
    if (nemotronId) {
      const id = nemotronId
      nemotronId = undefined
      void ctx.client.rpc(VoiceRpc).nemotronCancel({ id }).catch(() => {})
    }

    if (nemotronInserted) {
      const composer = ctx.screen.current()?.composer
      const inserted = nemotronInserted
      nemotronInserted = ""
      if (composer) {
        const text = composer.text()
        if (text.endsWith(inserted)) composer.setText(text.slice(0, -inserted.length))
      }
    }

    const current = recording
    recording = undefined
    if (current) void current.stop().catch(() => {})
    setWhisperState("idle")
  }

  const stopLocal = async () => {
    if (localMode() === "nemotron") {
      await stopNemotron()
      return
    }

    const current = recording
    recording = undefined

    if (!current) {
      setWhisperState("idle")
      return
    }

    setWhisperState("transcribing")
    const mode = localMode()

    try {
      const blob = await current.stop()
      const audio = await blobToBase64(blob)
      const terms = termsForSession(ctx.sessions.current())
      const prompt = buildWhisperPrompt(terms)
      const hotwords = buildHotwords(terms)
      const result = (mode === "whispercpp"
        ? await ctx.client.rpc(VoiceRpc).whisperCppTranscribe({
            audio,
            mime: blob.type,
            language: whisperCpp.value.language,
            model: whisperCpp.value.model,
            threads: whisperCpp.value.threads,
            prompt,
          })
        : mode === "nemotron"
          ? await ctx.client.rpc(VoiceRpc).nemotronTranscribe({
              audio,
              mime: blob.type,
              language: nemotron.value.language,
              model: nemotron.value.model,
            })
          : await ctx.client.rpc(VoiceRpc).whisperTranscribe({
              audio,
              mime: blob.type,
              language: whisper.value.language,
              python: whisper.value.python,
              model: whisper.value.model,
              prompt,
              hotwords,
            })) as { text: string; language: string }

      const text = result.text.trim()

      if (!text) {
        ctx.toast.show({
          variant: "default",
          title: t("pill.title"),
          description: t(
            mode === "whispercpp" ? "whispercpp.empty" : mode === "nemotron" ? "nemotron.empty" : "whisper.empty",
          ),
        })
        return
      }

      const composer = ctx.screen.current()?.composer
      if (composer) {
        const existing = composer.text()
        const separator = existing.length > 0 && !/\s$/.test(existing) ? " " : ""
        composer.insert(separator + text)
        composer.focus()
      }
    } catch (cause) {
      const message = errorMessage(cause, localError())
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: message.includes("FFMPEG_MISSING") ? t("error.ffmpeg") : message,
      })
    } finally {
      setWhisperState("idle")
    }
  }

  const toggle = () => {
    if (localMode()) {
      if (whisperState() === "recording") void stopLocal()
      else if (whisperState() === "idle") void startLocal()
      return
    }

    if (engine.value.mode === "windows") {
      toggleWindows()
      return
    }

    const status = dictation.state()?.status ?? "idle"
    if (status === "starting" || status === "listening") stop()
    else start()
  }

  const read = () => {
    if (whisperState() === "recording") cancelLocal()

    if (speaker.speaking()) {
      speaker.cancel()
      return
    }

    if (!ctx.sessions.current()) {
      ctx.toast.show({ variant: "error", title: t("read.title"), description: t("read.noSession") })
      return
    }

    const status = dictation.state()?.status ?? "idle"
    if (status === "starting" || status === "listening") void dictation.stop().catch(() => {})

    void (async () => {
      try {
        const text = await speaker.lastAssistantText()
        if (!text.trim()) {
          ctx.toast.show({ variant: "default", title: t("read.title"), description: t("read.empty") })
          return
        }
        const started = await speaker.speak(text)
        if (!started) {
          ctx.toast.show({ variant: "default", title: t("read.title"), description: t("read.empty") })
        }
      } catch (cause) {
        ctx.toast.show({
          variant: "error",
          title: t("read.title"),
          description: cause instanceof Error ? cause.message : t("read.error"),
        })
      }
    })()
  }

  const readActions = (): ReadAction[] => {
    if (!speaker.speaking()) {
      return [{ id: "start", label: t("read.idle"), icon: "outline-audio", run: read }]
    }

    const paused = speaker.paused()
    const actions: ReadAction[] = [
      { id: "restart", label: t("read.restart"), icon: "outline-reset", run: () => void speaker.restart() },
    ]

    if (speaker.canPause()) {
      actions.push({
        id: "pause",
        label: paused ? t("read.resume") : t("read.pause"),
        icon: "outline-audio",
        run: () => speaker.togglePause(),
      })
    }

    actions.push({ id: "stop", label: t("read.stop"), icon: "xmark-small", run: () => speaker.cancel() })

    return actions
  }

  dictation.on("final", (data) => {
    const current = ctx.sessions.current()?.key

    if (targetSession && current && current !== targetSession) {
      ctx.toast.show({ variant: "error", title: t("error.title"), description: t("toast.discarded") })
      return
    }

    const composer = ctx.screen.current()?.composer
    if (!composer) return

    const existing = composer.text()
    const separator = prefs.value.trailingSpace && existing.length > 0 && !/\s$/.test(existing) ? " " : ""
    composer.insert(separator + data.text)

    if (prefs.value.autoFocus) composer.focus()
  })

  dictation.on("error", (data) => {
    ctx.toast.show({
      variant: "error",
      title: t("error.title"),
      description: reason(data.code, data.detail, data.available),
      persistent: data.code === "LANGUAGE_NOT_AVAILABLE" || data.code === "NO_RECOGNIZERS",
      duration: 8000,
    })
  })

  const view = (): ComposerPillView | undefined => {
    if (ctx.app.platform !== "desktop") return undefined

    if (engine.value.mode === "windows") {
      return windowsActive()
        ? {
            label: t("pill.dictating"),
            icon: "outline-wave-audio",
            tone: "danger",
            title: t("pill.stop"),
            run: toggle,
          }
        : {
            label: t("pill.idle"),
            icon: "outline-wave-audio",
            title: t("pill.winH"),
            run: toggle,
          }
    }

    if (engine.value.mode === "whisper" || engine.value.mode === "whispercpp" || engine.value.mode === "nemotron") {
      const title = t(
        engine.value.mode === "whispercpp"
          ? "pill.whispercpp"
          : engine.value.mode === "nemotron"
            ? "pill.nemotron"
            : "pill.whisper",
      )

      if (whisperState() === "recording") {
        return {
          label: t("pill.recording"),
          icon: "outline-wave-audio",
          tone: "danger",
          title: t("pill.stop"),
          run: toggle,
        }
      }

      if (whisperState() === "transcribing") {
        return {
          label: t("pill.transcribing"),
          icon: "outline-audio",
          title,
        }
      }

      return {
        label: t("pill.idle"),
        icon: "outline-wave-audio",
        title,
        run: toggle,
      }
    }

    const status = dictation.state()?.status ?? "idle"

    if (status === "starting") {
      return { label: t("pill.starting"), icon: "outline-wave-audio", title: t("pill.title"), run: toggle }
    }

    if (status === "listening") {
      return {
        label: t("pill.listening"),
        icon: "outline-wave-audio",
        tone: "danger",
        title: t("pill.stop"),
        run: toggle,
      }
    }

    if (status === "error") {
      return {
        label: t("pill.error"),
        icon: "outline-wave-audio",
        tone: "warning",
        title: t("pill.title"),
        run: toggle,
      }
    }

    return { label: t("pill.idle"), icon: "outline-wave-audio", title: t("pill.title"), run: toggle }
  }

  const readView = (): ComposerPillView | undefined => {
    if (ctx.app.platform !== "desktop") return undefined

    const speaking = speaker.speaking()
    const paused = speaker.paused()
    const rows: ComposerPillRow[] = speaking
      ? readActions().map((action): ComposerPillRow => ({
          id: action.id,
          label: action.label,
          icon: action.icon,
          tone: action.id === "stop" ? "danger" : undefined,
          run: action.run,
        }))
      : []

    return {
      label: speaking ? (paused ? t("read.paused") : t("read.speaking")) : t("read.idle"),
      icon: "outline-audio",
      tone: speaking ? "success" : undefined,
      title: t("read.title"),
      rows: rows.length > 0 ? rows : undefined,
      run: speaking ? undefined : read,
    }
  }

  const editTerms = async (target: "global" | "project", session: MountedSession) => {
    const key = session.directory
    const current =
      target === "global" ? (prefs.value.terms ?? "") : ((prefs.value.projectTerms ?? {})[key] ?? "")
    const value = await ctx.dialogs.prompt({
      title: target === "global" ? t("terms.global") : t("terms.project"),
      description: t("terms.description"),
      placeholder: t("terms.placeholder"),
      value: current,
      submit: t("terms.save"),
    })

    if (value === undefined) return
    if (target === "global") {
      prefs.update((draft) => {
        draft.terms = value
      })
    } else {
      prefs.update((draft) => {
        draft.projectTerms = { ...(draft.projectTerms ?? {}), [key]: value }
      })
    }
  }

  const termsView = (input: ComposerPillProps): ComposerPillView | undefined => {
    if (ctx.app.platform !== "desktop") return undefined
    if (engine.value.mode !== "whisper" && engine.value.mode !== "whispercpp") return undefined

    const key = input.session.directory
    return {
      label: t("terms.short"),
      icon: "outline-text",
      title: t("terms.title"),
      rows: [
        {
          id: "global",
          label: t("terms.global"),
          icon: "outline-text",
          detail: String(termCount(prefs.value.terms)),
          run: () => void editTerms("global", input.session),
        },
        {
          id: "project",
          label: t("terms.project"),
          icon: "outline-text",
          detail: String(termCount((prefs.value.projectTerms ?? {})[key])),
          run: () => void editTerms("project", input.session),
        },
      ],
    }
  }

  ctx.add(ComposerPill, () => ({ id: "dictate", show: () => view() }))

  ctx.add(ComposerPill, () => ({
    id: "terms",
    order: 2,
    show: termsView,
  }))

  ctx.add(ComposerPill, () => ({
    id: "read",
    order: 1,
    show: () => readView(),
    menu: (input) => <ReadMenu actions={readActions} close={input.close} />,
  }))

  ctx.add(Command, (): Command => ({
    id: "toggle",
    get title() {
      return t("command.toggle")
    },
    get description() {
      return t("command.toggle.description")
    },
    keywords: "voice dictation microphone speech dictado voz microfono",
    get group() {
      return t("pill.title")
    },
    section: "prompt",
    bind: "mod+shift+m",
    slash: { name: "dictado" },
    editable: true,
    enabled: ctx.app.platform === "desktop",
    run: toggle,
  }))

  // A second, hidden shortcut so the default keybind can be changed without
  // losing the old one. Both toggle the same dictation action.
  ctx.add(Command, (): Command => ({
    id: "dictate-hotkey",
    hidden: true,
    get title() {
      return t("command.dictate")
    },
    section: "prompt",
    bind: "mod+shift+d",
    editable: true,
    enabled: ctx.app.platform === "desktop",
    run: toggle,
  }))

  ctx.add(Command, (): Command => ({
    id: "dictate-ctrl-space",
    hidden: true,
    get title() {
      return t("command.dictate")
    },
    section: "prompt",
    bind: "ctrl+space",
    editable: true,
    enabled: ctx.app.platform === "desktop",
    run: toggle,
  }))

  ctx.add(Command, (): Command => ({
    id: "configure",
    get title() {
      return t("command.configure")
    },
    keywords: "voice dictation microphone speech dictado voz microfono",
    get group() {
      return t("pill.title")
    },
    enabled: ctx.app.platform === "desktop",
    run: () => ctx.layout.settings(ctx.id),
  }))

  ctx.add(Command, (): Command => ({
    id: "cancel",
    get title() {
      return t("command.cancel")
    },
    keywords: "voice dictation cancel microphone dictado cancelar",
    get group() {
      return t("pill.title")
    },
    slash: { name: "dictado-cancelar" },
    enabled: ctx.app.platform === "desktop",
    run: cancelLocal,
  }))

  ctx.add(Command, (): Command => ({
    id: "read",
    get title() {
      return t("command.read")
    },
    get description() {
      return t("command.read.description")
    },
    keywords: "read aloud speech voice leer voz altavoz lectura",
    get group() {
      return t("pill.title")
    },
    section: "prompt",
    bind: "mod+shift+l",
    slash: { name: "leer" },
    editable: true,
    enabled: ctx.app.platform === "desktop",
    run: read,
  }))

  ctx.add(SettingsPage, {
    id: ctx.id,
    icon: "outline-audio",
    get title() {
      return t("settings.title")
    },
    get entries() {
      return [
        { id: "ui-locale", title: t("settings.uiLocale"), keywords: "language idioma interface interfaz português english" },
        { id: "microphone", title: t("settings.microphone"), keywords: "microphone micrófono input entrada audio" },
        { id: "microphone-level", title: t("settings.microphone.test"), keywords: "microphone level nivel test" },
        { id: "engine", title: t("settings.engine"), keywords: "engine motor dictation dictado winh voz" },
        { id: "winh", title: t("settings.winh"), keywords: "winh windows voice typing dictado" },
        { id: "language", title: t("settings.language"), keywords: "voice language idioma voz" },
        { id: "confidence", title: t("settings.confidence"), keywords: "voice confidence confianza" },
        { id: "terms-global", title: t("terms.settings.global"), keywords: "terms vocabulary glossary vocabulario glosario" },
        { id: "terms-project-value", title: t("terms.settings.project"), keywords: "terms project glossary vocabulario proyecto" },
        { id: "test", title: t("settings.test"), keywords: "voice microphone microphone test microfono" },
        { id: "voice", title: t("speech.voice"), keywords: "read aloud voice voz lectura altavoz" },
        { id: "tts-engine", title: t("speech.engine"), keywords: "voice engine motor edge neural sistema" },
        { id: "tts-language", title: t("speech.language"), keywords: "read aloud language idioma lectura" },
        { id: "whisper-python", title: t("whisper.python"), keywords: "whisper python venv entorno" },
        { id: "whisper-model", title: t("whisper.model"), keywords: "whisper model modelo" },
        { id: "whisper-language", title: t("whisper.language"), keywords: "whisper language idioma" },
        { id: "whisper-test", title: t("whisper.test"), keywords: "whisper check comprobar" },
        { id: "whispercpp-model", title: t("whispercpp.model"), keywords: "whisper.cpp model modelo" },
        { id: "whispercpp-language", title: t("whispercpp.language"), keywords: "whisper.cpp language idioma" },
        { id: "whispercpp-threads", title: t("whispercpp.threads"), keywords: "whisper.cpp threads hilos cpu" },
        { id: "whispercpp-ffmpeg", title: t("whispercpp.ffmpeg"), keywords: "whisper.cpp ffmpeg audio convertir" },
        { id: "whispercpp-install", title: t("whispercpp.install"), keywords: "whisper.cpp download descargar instalar" },
        { id: "whispercpp-test", title: t("whispercpp.test"), keywords: "whisper.cpp check comprobar" },
        { id: "nemotron-model", title: t("nemotron.model"), keywords: "nemotron model modelo" },
        { id: "nemotron-language", title: t("nemotron.language"), keywords: "nemotron language idioma" },
        { id: "nemotron-chunk", title: t("nemotron.chunk"), keywords: "nemotron stream chunk latency" },
        { id: "nemotron-ffmpeg", title: t("whispercpp.ffmpeg"), keywords: "nemotron ffmpeg audio" },
        { id: "nemotron-install", title: t("nemotron.install"), keywords: "nemotron download descargar instalar" },
        { id: "nemotron-test", title: t("nemotron.test"), keywords: "nemotron check comprobar" },
        { id: "rate", title: t("speech.rate"), keywords: "read aloud speed velocidad lectura" },
        { id: "skip-code", title: t("speech.skipCode"), keywords: "read aloud code codigo lectura" },
        { id: "preview", title: t("speech.preview"), keywords: "read aloud test voice probar voz" },
      ]
    },
    render: () => <VoiceSettings speaker={speaker} />,
  })
}
