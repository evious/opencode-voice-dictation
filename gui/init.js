const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const { encode } = require("./base64")
const { createTranslator } = require("./i18n")
const { createSpeaker } = require("./speaker")
const { createSettings } = require("./settings")
const { sendVoiceTypingShortcut, startSystemSpeech, diagnoseSystemSpeech } = require("./dictation")
const { errorMessage } = require("./errors")
const { buildHotwords, buildWhisperPrompt, mergeTerms, termCount } = require("./terms")
const { baseLanguage } = require("./languages")

function makeStore(raw, defaults) {
  const store = {
    raw,
    get() {
      const saved = raw.Get()
      return saved && typeof saved === "object" ? { ...defaults, ...saved } : { ...defaults }
    },
    set(value) {
      raw.Set(value)
    },
    patch(change) {
      raw.Set({ ...store.get(), ...change })
    },
    version() {
      return raw.Version()
    },
    changed: raw.Changed,
  }
  return store
}

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const StoreService = ctx.GetService("Store")
  const Toast = ctx.GetService("Toast")
  const Dialog = ctx.GetService("Dialog")
  const Composer = ctx.GetService("Composer")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")
  const App = ctx.GetService("App")
  const Audio = ctx.GetService("Audio")
  const Process = ctx.GetService("Process")
  const Timeline = ctx.GetService("Timeline")
  const Workspace = ctx.GetService("Workspace")
  let DebugConsole
  try {
    DebugConsole = ctx.GetService("Console")
  } catch {}

  const changed = ctx.CreateSignal()
  const touch = () => changed.Fire()

  const prefs = makeStore(StoreService.Value("prefs", {}), {
    locale: "auto",
    uiLocale: "auto",
    minConfidence: 0.4,
    trailingSpace: true,
    autoFocus: true,
    terms: "",
    projectTerms: {},
  })
  const speech = makeStore(StoreService.Value("speech", {}), {
    voiceURI: "",
    rate: 1,
    skipCode: true,
  })
  const recorder = makeStore(StoreService.Value("recorder", {}), {
    deviceId: "",
  })
  const engine = makeStore(StoreService.Value("engine", {}), {
    mode: "windows",
  })
  const tts = makeStore(StoreService.Value("tts", {}), {
    engine: "edge",
    voice: "",
    language: "auto",
  })
  const whisper = makeStore(StoreService.Value("whisper", {}), {
    python: "~/peopleby/voice_to_text/api_voice/demo/whisperx-env/bin/python",
    model: "large-v3-turbo",
    language: "",
  })
  const whisperCppPrefs = makeStore(StoreService.Value("whispercpp", {}), {
    model: "base-q5_1",
    language: "auto",
    threads: 0,
  })
  const nemotron = makeStore(StoreService.Value("nemotron", {}), {
    model: "q5_k_m",
    language: "auto",
    chunkMs: 240,
  })
  const piper = makeStore(StoreService.Value("piper", {}), {
    python: "",
    voice: "",
  })

  const stores = [
    prefs,
    speech,
    recorder,
    engine,
    tts,
    whisper,
    whisperCppPrefs,
    nemotron,
    piper,
  ]
  for (const store of stores) store.changed.Connect(() => touch())

  const appLocale = () => App.Locale()
  const t = createTranslator(appLocale, () => prefs.get().uiLocale)
  App.LocaleChanged.Connect(() => touch())

  const rpc = async (method, input, options) => {
    const res = await Server.RpcAsync("voice-dictation.voice", method, input || {}, options)
    if (!res || !res.ok) {
      let message = res && res.error
      if (!message && res && res.json && typeof res.json.message === "string") message = res.json.message
      if (!message && res && res.text) message = res.text
      throw new Error(message || `RPC ${method} failed${res && res.status ? ` (${res.status})` : ""}`)
    }
    // The HTTP RPC endpoint answers `{ "output": <result> }`.
    const body = res.json
    if (body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "output")) {
      return body.output
    }
    return body
  }

  const debugLog = (message) => {
    const line = `[${new Date().toISOString()}] ${message}`
    try {
      if (DebugConsole && typeof DebugConsole.Log === "function") DebugConsole.Log(line)
    } catch {}
    try {
      void rpc("debugLog", { message: line }).catch(() => {})
    } catch {}
  }

  const showToast = (variant, title, description, persistent, duration) => {
    Toast.Show({
      variant,
      title,
      description,
      persistent: persistent || undefined,
      duration: duration || undefined,
    })
  }

  const patchPrefs = (change) => {
    prefs.patch(change)
    touch()
  }

  const recenterReading = (progress, highlight) => {
    if (!progress || !progress.sessionId || !progress.messageId) return false
    try {
      return Timeline.ScrollToMessage(progress.sessionId, progress.messageId, { highlight: !!highlight })
    } catch {
      return false
    }
  }

  const speaker = createSpeaker({
    audio: Audio,
    toast: Toast,
    server: Server,
    sessions: Sessions,
    timeline: Timeline,
    stores: { speech, tts, piper },
    t,
    appLocale,
    changed,
    rpc,
    debug: debugLog,
  })

  const settings = createSettings({
    ctx,
    ui,
    services: {
      audio: Audio,
      sessions: Sessions,
      processService: Process,
      dialog: Dialog,
      workspace: Workspace,
    },
    stores: {
      prefs,
      speech,
      recorder,
      tts,
      engine,
      whisper,
      whispercpp: whisperCppPrefs,
      nemotron,
      piper,
    },
    t,
    changed,
    rpc,
    speaker,
    diagnose: () => diagnoseSystemSpeech(Process),
    sendWinH: () => sendVoiceTypingShortcut(Process),
    appLocale,
    appPlatform: App.Platform,
    toast: Toast,
  })

  // ---- Dictation ---------------------------------------------------------

  let windowsActive = false
  let systemStatus = "idle"
  let systemErrorCode = ""
  let systemGeneration = 0
  let systemHandle
  let whisperState = "idle"
  let recordingHandle
  let targetSessionKey

  const currentSessionKey = () => {
    const session = Sessions.Routed()
    if (!session) return undefined
    return `${session.serverId || "local"}|${session.id}`
  }

  const localMode = () => {
    const mode = engine.get().mode
    return mode === "whisper" || mode === "whispercpp" || mode === "nemotron" ? mode : undefined
  }

  const reason = (code, detail, available) => {
    switch (code) {
      case "LANGUAGE_NOT_AVAILABLE":
        return t("error.language", {
          locale: detail || prefs.get().locale,
          available: available && available.length > 0 ? available.join(", ") : "—",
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

  const localError = () => {
    const mode = localMode()
    return t(
      mode === "whispercpp" ? "error.whispercpp" : mode === "nemotron" ? "error.nemotron" : "error.whisper",
    )
  }

  const stopSystem = () => {
    systemGeneration++
    if (systemHandle) {
      try {
        systemHandle.stop()
      } catch {}
      systemHandle = undefined
    }
    systemStatus = "idle"
    systemErrorCode = ""
    touch()
  }

  const startSystem = () => {
    stopSystem()
    const gen = systemGeneration
    const target = currentSessionKey()
    const savedPrefs = prefs.get()
    systemStatus = "starting"
    systemErrorCode = ""
    touch()

    const locale =
      savedPrefs.locale === "auto" ? baseLanguage(appLocale()) : savedPrefs.locale

    try {
      systemHandle = startSystemSpeech(
        Process,
        {
          locale: locale || "es-ES",
          minConfidence: savedPrefs.minConfidence,
          auto: savedPrefs.locale === "auto",
        },
        {
          onReady() {
            if (gen !== systemGeneration) return
            systemStatus = "listening"
            touch()
          },
          onFinal(text) {
            if (gen !== systemGeneration) return
            const current = currentSessionKey()
            if (target && current && current !== target) {
              showToast("error", t("error.title"), t("toast.discarded"))
              return
            }
            const existing = Composer.Text()
            const currentPrefs = prefs.get()
            const separator =
              currentPrefs.trailingSpace && existing.length > 0 && !/\s$/.test(existing) ? " " : ""
            Composer.InsertText(separator + text)
            if (currentPrefs.autoFocus) Composer.Focus()
          },
          onError(code, detail, available) {
            if (gen !== systemGeneration) return
            systemStatus = "error"
            systemErrorCode = code
            touch()
            showToast(
              "error",
              t("error.title"),
              reason(code, detail, available),
              code === "LANGUAGE_NOT_AVAILABLE" || code === "NO_RECOGNIZERS",
              8,
            )
          },
          onExit(code, detail) {
            if (gen !== systemGeneration) return
            systemHandle = undefined
            if (systemStatus === "error") return
            systemStatus = "error"
            systemErrorCode = code === null ? "ENGINE_EXIT" : `ENGINE_EXIT_${code}`
            touch()
            showToast("error", t("error.title"), reason("ENGINE_EXIT", detail || "", []), false, 8)
          },
        },
      )
    } catch (cause) {
      systemStatus = "error"
      systemErrorCode = "ENGINE_START_FAILED"
      touch()
      showToast(
        "error",
        t("error.title"),
        errorMessage(cause, t("error.unknown", { code: "ENGINE_START_FAILED" })),
      )
    }
  }

  const toggleWindows = async () => {
    speaker.cancel()
    Composer.Focus()
    try {
      await sendVoiceTypingShortcut(Process)
      windowsActive = !windowsActive
      touch()
    } catch (cause) {
      windowsActive = false
      touch()
      showToast(
        "error",
        t("pill.title"),
        cause instanceof Error ? `${t("error.winh")} ${cause.message}` : t("error.winh"),
      )
    }
  }

  const startLocal = async () => {
    if (whisperState !== "idle") return
    speaker.cancel()
    targetSessionKey = currentSessionKey()

    try {
      const handle = await Audio.StartCaptureAsync({
        deviceId: recorder.get().deviceId || undefined,
        sampleRate: 16000,
        channels: 1,
        format: "wav",
        maxSeconds: 300,
      })
      if (!handle) throw new Error(t("error.mic"))
      recordingHandle = handle
      whisperState = "recording"
      touch()
    } catch (cause) {
      whisperState = "idle"
      touch()
      showToast("error", t("pill.title"), errorMessage(cause, localError()))
    }
  }

  const cancelLocal = () => {
    const handle = recordingHandle
    recordingHandle = undefined
    if (handle) {
      try {
        handle.Cancel()
      } catch {}
    }
    whisperState = "idle"
    touch()
  }

  const stopLocal = async () => {
    if (whisperState !== "recording") {
      if (whisperState !== "transcribing") {
        whisperState = "idle"
        touch()
      }
      return
    }

    const handle = recordingHandle
    recordingHandle = undefined
    const mode = localMode()
    whisperState = "transcribing"
    touch()

    try {
      const bytes = await handle.StopAsync()
      const audio = encode(bytes)
      const session = Sessions.Routed()
      const directory = session ? session.directory : ""
      const project = directory ? (prefs.get().projectTerms || {})[directory] || "" : ""
      const terms = mergeTerms(project, prefs.get().terms)
      const prompt = buildWhisperPrompt(terms)
      const hotwords = buildHotwords(terms)

      const result =
        mode === "whispercpp"
          ? await rpc(
              "whisperCppTranscribe",
              {
                audio,
                mime: "audio/wav",
                language: whisperCppPrefs.get().language,
                model: whisperCppPrefs.get().model,
                threads: whisperCppPrefs.get().threads,
                prompt,
              },
              { timeout: 300 },
            )
          : mode === "nemotron"
            ? await rpc(
                "nemotronTranscribe",
                {
                  audio,
                  mime: "audio/wav",
                  language: nemotron.get().language,
                  model: nemotron.get().model,
                },
                { timeout: 300 },
              )
            : await rpc(
                "whisperTranscribe",
                {
                  audio,
                  mime: "audio/wav",
                  language: whisper.get().language,
                  python: whisper.get().python,
                  model: whisper.get().model,
                  prompt,
                  hotwords,
                },
                { timeout: 300 },
              )

      const text = String((result && result.text) || "").trim()
      if (!text) {
        showToast(
          "default",
          t("pill.title"),
          t(
            mode === "whispercpp"
              ? "whispercpp.empty"
              : mode === "nemotron"
                ? "nemotron.empty"
                : "whisper.empty",
          ),
        )
        return
      }

      const current = currentSessionKey()
      if (targetSessionKey && current && current !== targetSessionKey) {
        showToast("error", t("error.title"), t("toast.discarded"))
        return
      }

      const existing = Composer.Text()
      const separator = existing.length > 0 && !/\s$/.test(existing) ? " " : ""
      Composer.InsertText(separator + text)
      Composer.Focus()
    } catch (cause) {
      const message = errorMessage(cause, localError())
      showToast(
        "error",
        t("pill.title"),
        message.includes("FFMPEG_MISSING") ? t("error.ffmpeg") : message,
      )
    } finally {
      whisperState = "idle"
      touch()
    }
  }

  const toggle = () => {
    if (localMode()) {
      if (whisperState === "recording") void stopLocal()
      else if (whisperState === "idle") void startLocal()
      return
    }

    if (engine.get().mode === "windows") {
      void toggleWindows()
      return
    }

    if (systemStatus === "starting" || systemStatus === "listening") stopSystem()
    else startSystem()
  }

  const read = () => {
    debugLog(`read() called speaking=${speaker.speaking()} engine=${engine.get().mode} tts=${tts.get().engine}`)
    if (whisperState === "recording") cancelLocal()

    if (speaker.speaking()) {
      debugLog("read() cancels active read")
      speaker.cancel()
      return
    }

    if (!Sessions.Routed()) {
      showToast("error", t("read.title"), t("read.noSession"))
      return
    }

    if (systemStatus === "starting" || systemStatus === "listening") stopSystem()

    void (async () => {
      try {
        const message = await speaker.lastAssistantMessage()
        debugLog(`read() message len=${message.text.length} session=${message.sessionId} messageId=${message.messageId}`)
        if (!message.text.trim()) {
          showToast("default", t("read.title"), t("read.empty"))
          return
        }
        if (message.messageId) recenterReading(message, true)
        const started = await speaker.speak(message.text, message)
        debugLog(`read() speak returned started=${started}`)
        if (!started) showToast("default", t("read.title"), t("read.empty"))
      } catch (cause) {
        debugLog(`read() ERROR ${cause instanceof Error ? cause.stack || cause.message : String(cause)}`)
        showToast(
          "error",
          t("read.title"),
          cause instanceof Error && cause.message ? cause.message : t("read.error"),
        )
      }
    })()
  }

  const readActions = () => {
    if (!speaker.speaking()) {
      return [{ id: "start", label: t("read.idle"), icon: "speaker", run: read }]
    }

    const paused = speaker.paused()
    const actions = [
      { id: "restart", label: t("read.restart"), icon: "restart", run: () => void speaker.restart() },
    ]

    if (speaker.canPause()) {
      actions.push({
        id: "pause",
        label: paused ? t("read.resume") : t("read.pause"),
        icon: paused ? "play" : "pause",
        run: () => speaker.togglePause(),
      })
    }

    actions.push({ id: "stop", label: t("read.stop"), icon: "stop", run: () => speaker.cancel() })
    return actions
  }

  const editTerms = async (target, directory) => {
    const current =
      target === "global" ? prefs.get().terms || "" : (prefs.get().projectTerms || {})[directory] || ""
    const value = await Dialog.PromptAsync({
      title: target === "global" ? t("terms.global") : t("terms.project"),
      body: t("terms.description"),
      placeholder: t("terms.placeholder"),
      initial: current,
      confirmLabel: t("terms.save"),
    })
    if (value === undefined || value === null) return

    if (target === "global") {
      patchPrefs({ terms: value })
    } else {
      patchPrefs({
        projectTerms: { ...(prefs.get().projectTerms || {}), [directory]: value },
      })
    }
  }

  /** @returns {ComposerPillView | undefined} */
  const view = () => {
    const mode = engine.get().mode

    if (mode === "windows") {
      return windowsActive
        ? {
            label: t("pill.dictating"),
            icon: "mic",
            tone: "danger",
            title: t("pill.stop"),
          }
        : {
            label: t("pill.idle"),
            icon: "mic",
            title: t("pill.winH"),
          }
    }

    if (mode === "whisper" || mode === "whispercpp" || mode === "nemotron") {
      const title = t(
        mode === "whispercpp" ? "pill.whispercpp" : mode === "nemotron" ? "pill.nemotron" : "pill.whisper",
      )

      if (whisperState === "recording") {
        return {
          label: t("pill.recording"),
          icon: "mic",
          tone: "danger",
          title: t("pill.stop"),
        }
      }

      if (whisperState === "transcribing") {
        return { label: t("pill.transcribing"), icon: "speaker", title }
      }

      return { label: t("pill.idle"), icon: "mic", title }
    }

    if (systemStatus === "starting") {
      return { label: t("pill.starting"), icon: "mic", title: t("pill.title") }
    }

    if (systemStatus === "listening") {
      return {
        label: t("pill.listening"),
        icon: "mic",
        tone: "danger",
        title: t("pill.stop"),
      }
    }

    if (systemStatus === "error") {
      return {
        label: t("pill.error"),
        icon: "mic",
        tone: "warning",
        title: t("pill.title"),
      }
    }

    return { label: t("pill.idle"), icon: "mic", title: t("pill.title") }
  }

  /** @returns {ComposerPillView} */
  const readView = () => {
    const speaking = speaker.speaking()
    const paused = speaker.paused()
    /** @type {ComposerPillRow[]} */
    const rows = speaking
      ? readActions().map((action) => ({
          id: action.id,
          label: action.label,
          icon: action.icon,
          tone: action.id === "stop" ? "danger" : undefined,
          run: action.run,
        }))
      : []

    return {
      label: speaking ? (paused ? t("read.paused") : t("read.speaking")) : t("read.idle"),
      icon: "speaker",
      tone: speaking ? "success" : undefined,
      title: t("read.title"),
      rows: rows.length > 0 ? rows : undefined,
    }
  }

  const termsView = (props) => {
    const mode = engine.get().mode
    if (mode !== "whisper" && mode !== "whispercpp") return null

    return {
      label: t("terms.short"),
      icon: "terms",
      title: t("terms.title"),
    }
  }

  const termsMenu = (_view, props) => {
    const mode = engine.get().mode
    if (mode !== "whisper" && mode !== "whispercpp") return null

    const directory = props && props.directory ? props.directory : ""
    return ui.col({ gap: 4, w: "full" }, [
      ui.button({
        key: "global",
        text: `${t("terms.global")} (${termCount(prefs.get().terms)})`,
        icon: "terms",
        variant: "ghost",
        w: "full",
        onPress: () => {
          void editTerms("global", directory)
        },
      }),
      ui.button({
        key: "project",
        text: `${t("terms.project")} (${termCount((prefs.get().projectTerms || {})[directory])})`,
        icon: "terms",
        variant: "ghost",
        w: "full",
        onPress: () => {
          void editTerms("project", directory)
        },
      }),
    ])
  }

  ctx.AddComposerPill({
    id: "dictate",
    order: 0,
    show: () => view(),
    run: () => toggle(),
  })

  ctx.AddComposerPill({
    id: "read",
    order: 1,
    show: () => readView(),
    run: () => read(),
  })

  ctx.AddComposerPill({
    id: "terms",
    order: 2,
    show: termsView,
    renderMenu: termsMenu,
  })

  let readingOverlayMinimized = false

  const handleWordLink = (event) => {
    const href = String((event && event.href) || "")
    const match = /^voice-word:(\d+)$/.exec(href)
    if (!match) return
    const offset = Number(match[1])
    debugLog(`word click seek offset=${offset}`)
    void speaker.speakFromOffset(offset)
  }

  const readingOverlay = (view) => {
    const progress = speaker.progress()
    if (!progress || !progress.active || !progress.sessionId) return null
    const blocks = Array.isArray(progress.blocks) && progress.blocks.length > 0 ? progress.blocks : [progress.text]
    const fullText = progress.fullText || blocks.join(" ")
    const wordStart = progress.wordStart
    const wordEnd = progress.wordEnd
    const hasWord = wordStart !== null && wordStart !== undefined
    const currentPos = hasWord ? wordStart : progress.blockStarts[progress.index] || 0
    const fallbackStart = progress.blockStarts[progress.index] || 0
    const paused = speaker.paused()
    const canPause = speaker.canPause()
    const progressLabel = t("reading.overlay.progress", { index: progress.index + 1, total: progress.total })
    const speed = speech.get().rate || 1
    const changeRate = (rate) => {
      speech.patch({ rate })
      touch()
      void speaker.speakFromOffset(hasWord ? wordStart : fallbackStart)
    }
    const pauseLabel = paused ? t("read.resume") : t("read.pause")
    const pauseButton = ui.iconButton({
      icon: paused ? "play" : "pause",
      label: pauseLabel,
      help: pauseLabel,
      variant: "ghost",
      disabled: !canPause || !speaker.speaking(),
      onPress: () => speaker.togglePause(),
    })
    const recenterButton = ui.button({
      text: t("reading.overlay.recenter"),
      icon: "speaker",
      variant: "ghost",
      onPress: () => recenterReading(progress, true),
    })
    const minimizeButton = ui.button({
      text: "—",
      label: t("reading.overlay.minimize"),
      variant: "ghost",
      onPress: () => {
        readingOverlayMinimized = true
        touch()
      },
    })
    const expandButton = ui.button({
      text: "□",
      label: t("reading.overlay.expand"),
      variant: "ghost",
      onPress: () => {
        readingOverlayMinimized = false
        touch()
      },
    })
    const closeButton = ui.button({
      text: "×",
      label: t("read.stop"),
      variant: "ghost",
      onPress: () => speaker.cancel(),
    })

    if (readingOverlayMinimized) {
      const words = Array.isArray(progress.words) ? progress.words : []
      const word = words.find((item) => item.start <= currentPos && currentPos < item.end)
      const snippet = word ? word.text : fullText.slice(currentPos, currentPos + 60)
      return ui.col(
        {
          gap: 6,
          pad: 8,
          w: 256,
          maxW: 280,
          fill: "bg-strong",
          border: "border-base",
          borderWidth: 1,
          radius: 10,
        },
        [
          ui.row({ gap: 6, align: "center", justify: "between", w: "full" }, [
            ui.text(t("reading.overlay.title"), { weight: "bold", size: 12 }),
            ui.row({ gap: 4, align: "center" }, [
              ui.text(progressLabel, { color: "text-muted", size: 11 }),
              expandButton,
              closeButton,
            ]),
          ]),
          ui.text(snippet || progress.text, { wrap: true, w: "full", color: "accent", weight: "bold", size: 14, maxLines: 2 }),
          ui.row({ gap: 6, align: "center", wrap: true, w: "full" }, [
            pauseButton,
            ...(progress.pending ? [ui.text(t("reading.overlay.generating"), { color: "text-muted", size: 11 })] : []),
          ]),
        ],
      )
    }

    const sentences = []
    let sentenceStart = 0
    for (let index = 0; index < fullText.length; index++) {
      if (!/[.!?…\n]/.test(fullText[index])) continue
      let end = index + 1
      while (end < fullText.length && /[.!?…]/.test(fullText[end])) end++
      while (end < fullText.length && /\s/.test(fullText[end])) end++
      sentences.push({ start: sentenceStart, end })
      sentenceStart = end
      index = end - 1
    }
    if (sentenceStart < fullText.length) sentences.push({ start: sentenceStart, end: fullText.length })

    const sentenceNodes = sentences.map(({ start, end }) => {
      const text = fullText.slice(start, end)
      const trailing = text.match(/\s*$/)?.[0]?.length || 0
      const contentEnd = end - trailing
      const active = hasWord && wordStart >= start && wordStart < end
      const past = !active && contentEnd <= currentPos
      const version = active ? `a:${wordStart}:${wordEnd}` : past ? "past" : "future"
      return view.Memo(`sentence-${start}`, version, () => {
        /** @type {any[]} */
        const items = []
        const matcher = /\S+|\s+/g
        let match
        while ((match = matcher.exec(text))) {
          const token = match[0]
          if (/^\s+$/.test(token)) {
            items.push(token)
            continue
          }
          const tokenStart = start + match.index
          const tokenEnd = tokenStart + token.length
          const isCurrent = hasWord && wordStart < tokenEnd && (wordEnd || wordStart + 1) > tokenStart
          /** @type {any} */
          const segment = { text: token, href: `voice-word:${tokenStart}` }
          if (isCurrent) {
            segment.bold = true
            segment.color = "accent"
            segment.underline = true
          } else if (past || tokenEnd <= currentPos) {
            segment.color = "text-muted"
          } else {
            segment.color = "text-base"
          }
          items.push(segment)
        }
        return ui.rich(items, {
          wrap: true,
          w: "full",
          size: 14,
          lineHeight: 24,
          onLink: handleWordLink,
        })
      })
    })

    const speedButtons = [0.8, 1, 1.2, 1.5].map((value) => {
      const active = Math.abs(Number(speed) - value) < 0.01
      const label = `${String(value).replace(".", ",")}×`
      return ui.button({
        key: `speed-${value}`,
        text: active ? `${label} ✓` : label,
        variant: active ? "primary" : "ghost",
        pressed: active,
        onPress: () => changeRate(value),
      })
    })
    return ui.col(
      {
        gap: 8,
        pad: 12,
        w: "30%",
        minW: 340,
        maxW: 560,
        fill: "bg-strong",
        border: "border-base",
        borderWidth: 1,
        radius: 10,
      },
      [
        ui.row({ gap: 8, align: "center", justify: "between", w: "full" }, [
          ui.text(t("reading.overlay.title"), { weight: "bold" }),
          ui.row({ gap: 4, align: "center" }, [
            ui.text(progressLabel, { color: "text-muted" }),
            minimizeButton,
            closeButton,
          ]),
        ]),
        ui.col(
          {
            key: "reading-transcript-scroll",
            gap: 2,
            w: "full",
            maxH: 420,
            scrollY: true,
            pr: 4,
          },
          sentenceNodes,
        ),
        ui.row({ gap: 6, align: "center", wrap: true, w: "full" }, [
          ui.text(t("reading.overlay.speed"), { color: "text-muted", size: 12 }),
          ...speedButtons,
        ]),
        ui.row({ gap: 6, align: "center", wrap: true, w: "full" }, [
          pauseButton,
          recenterButton,
          ...(progress.pending ? [ui.text(t("reading.overlay.generating"), { color: "text-muted", size: 11 })] : []),
        ]),
      ],
    )
  }

  ctx.AddSlot({
    id: "voice-reading-overlay",
    at: "window.overlay",
    render: (view) => readingOverlay(view),
  })

  ctx.AddCommand({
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
    enabled: true,
    run: () => toggle(),
  })

  ctx.AddCommand({
    id: "dictate-hotkey",
    hidden: true,
    get title() {
      return t("command.dictate")
    },
    section: "prompt",
    bind: "mod+shift+d",
    editable: true,
    enabled: true,
    run: () => toggle(),
  })

  ctx.AddCommand({
    id: "dictate-ctrl-space",
    hidden: true,
    get title() {
      return t("command.dictate")
    },
    section: "prompt",
    bind: "ctrl+space",
    editable: true,
    enabled: true,
    run: () => toggle(),
  })

  ctx.AddCommand({
    id: "configure",
    get title() {
      return t("command.configure")
    },
    keywords: "voice dictation microphone speech dictado voz microfono",
    get group() {
      return t("pill.title")
    },
    enabled: true,
    run: () => Layout.OpenSettings(ctx.id),
  })

  ctx.AddCommand({
    id: "cancel",
    get title() {
      return t("command.cancel")
    },
    keywords: "voice dictation cancel microphone dictado cancelar",
    get group() {
      return t("pill.title")
    },
    slash: { name: "dictado-cancelar" },
    enabled: true,
    run: () => cancelLocal(),
  })

  ctx.AddCommand({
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
    enabled: true,
    run: () => read(),
  })

  ctx.AddSettingsPage({
    id: ctx.id,
    icon: "speaker",
    get title() {
      return t("settings.title")
    },
    get description() {
      return t("settings.description")
    },
    get entries() {
      return settings.entries()
    },
    render: (view) => settings.renderSettings(view),
  })

  settings.initialize()

  ctx.Disposing.Connect(() => {
    systemGeneration++
    if (systemHandle) {
      try {
        systemHandle.stop()
      } catch {}
      systemHandle = undefined
    }
    cancelLocal()
    speaker.cancel()
    settings.dispose()
  })
})
