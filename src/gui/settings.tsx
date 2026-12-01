import { createSignal, onMount, Show } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { Dictation, VoiceTyping } from "./contract"
import type { definition } from "./definition"
import type { Speaker } from "./speak"
import { errorMessage } from "./errors"
import { createTranslator } from "./i18n"
import { resolveVoiceLanguage, voicesForLanguage } from "../voice-language"
import { VoiceRpc } from "../rpc"

const FALLBACK_LOCALES = [
  "es-ES",
  "es-MX",
  "es-AR",
  "es-CO",
  "pt-BR",
  "pt-PT",
  "en-US",
  "en-GB",
  "fr-FR",
  "de-DE",
  "it-IT",
]

/**
 * Settings page. It only reads and writes the declared store; the engine is
 * asked for installed languages when the page mounts.
 */
export function VoiceSettings(props: { speaker: Speaker }) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const prefs = ctx.stores.prefs
  const t = createTranslator(ctx, () => prefs.value.uiLocale)
  const voiceLanguage = () => resolveVoiceLanguage(prefs.value.uiLocale, ctx.locale.locale())
  const speechPrefs = ctx.stores.speech
  const ttsPrefs = ctx.stores.tts
  const enginePrefs = ctx.stores.engine
  const whisperPrefs = ctx.stores.whisper
  const whisperCppPrefs = ctx.stores.whispercpp
  const nemotronPrefs = ctx.stores.nemotron
  const dictation = ctx.main(Dictation)
  const voiceTyping = ctx.main(VoiceTyping)

  const [locales, setLocales] = createSignal<readonly string[]>([])
  const [busy, setBusy] = createSignal(false)
  const [whisperBusy, setWhisperBusy] = createSignal(false)
  const [whisperCppBusy, setWhisperCppBusy] = createSignal(false)
  const [whisperCppCheckBusy, setWhisperCppCheckBusy] = createSignal(false)
  const [whisperCppFfmpegBusy, setWhisperCppFfmpegBusy] = createSignal(false)
  const [nemotronBusy, setNemotronBusy] = createSignal(false)
  const [nemotronCheckBusy, setNemotronCheckBusy] = createSignal(false)
  const [nemotronStatus, setNemotronStatus] = createSignal<
    { installed: boolean; model: string; size: number; runtime: boolean; backend: string; error: string } | undefined
  >(undefined)
  const [ffmpeg, setFfmpeg] = createSignal<{ available: boolean; version: string } | undefined>(undefined)
  const [platform, setPlatform] = createSignal("")

  type WhisperCppStatus = {
    installed: boolean
    ready: boolean
    model: string
    error: string
    ffmpeg: boolean
    ffmpegVersion: string
    ffmpegPath: string
  }

  const readWhisperCppStatus = async (): Promise<WhisperCppStatus> => {
    const status = (await ctx.client.rpc(VoiceRpc).whisperCppStatus({
      model: whisperCppPrefs.value.model,
    })) as WhisperCppStatus

    setFfmpeg({ available: status.ffmpeg, version: status.ffmpegVersion })
    return status
  }

  const readNemotronStatus = async () => {
    const status = (await ctx.client.rpc(VoiceRpc).nemotronStatus({
      model: nemotronPrefs.value.model,
    })) as { installed: boolean; model: string; size: number; runtime: boolean; backend: string; error: string }
    setNemotronStatus(status)
    void readWhisperCppStatus().catch(() => {})
    return status
  }

  const ffmpegDescription = () => {
    const status = ffmpeg()
    if (!status) return t("whispercpp.ffmpeg.description")
    return status.available
      ? t("whispercpp.ffmpeg.ready", { version: status.version })
      : t("whispercpp.ffmpeg.missing")
  }

  const nemotronDescription = () => {
    const status = nemotronStatus()
    if (!status) return t("nemotron.runtime.description")
    if (!status.installed) return t("nemotron.test.missing")
    if (!status.runtime) return t("nemotron.test.error", { error: status.error || "transcribe.cpp unavailable" })
    return t("nemotron.test.ready", { model: status.model, backend: status.backend || "auto" })
  }

  onMount(() => {
    props.speaker.setConfig({ engine: ttsPrefs.value.engine, voice: ttsPrefs.value.voice })

    void ctx.client
      .rpc(VoiceRpc)
      .uiSettings({})
      .then((value) => {
        const { locale } = value as { locale: string }
        if (["auto", "es", "en", "pt"].includes(locale) && locale !== prefs.value.uiLocale) {
          patch({ uiLocale: locale })
          void props.speaker.applyVoiceLanguage(resolveVoiceLanguage(locale, ctx.locale.locale()))
        }
      })
      .catch(() => {})

    const loadLocales = () => {
      void dictation
        .diagnose()
        .then((result) => {
          if (result.locales.length > 0) setLocales(result.locales)
        })
        .catch(() => {})
    }

    void ctx.client
      .rpc(VoiceRpc)
      .capabilities({})
      .then((value) => {
        const caps = value as { platform: string; engines: string[] }
        setPlatform(caps.platform)
        if (!caps.engines.includes(enginePrefs.value.mode) && caps.engines.length > 0) {
          patchEngine(caps.engines[0] ?? "windows")
        }
        if (caps.platform === "win32") loadLocales()
        if (caps.platform === "linux" || enginePrefs.value.mode === "whispercpp") {
          void readWhisperCppStatus().catch(() => {})
        }
        if (enginePrefs.value.mode === "nemotron") {
          void readNemotronStatus().catch(() => {})
        }
      })
      .catch(() => {
        if (platform() === "win32") loadLocales()
      })

    void props.speaker.refreshVoices().then(() => props.speaker.applyVoiceLanguage(voiceLanguage()))
  })

  const engineOptions = () => {
    if (platform() === "macos") {
      return [{ value: "nemotron", label: t("engine.nemotron") }]
    }

    if (platform() === "linux") {
      return [
        { value: "whispercpp", label: t("engine.whispercpp") },
        { value: "nemotron", label: t("engine.nemotron") },
      ]
    }

    return [
      { value: "windows", label: t("engine.windows") },
      { value: "system", label: t("engine.system") },
      { value: "whisper", label: t("engine.whisper") },
      { value: "whispercpp", label: t("engine.whispercpp") },
      { value: "nemotron", label: t("engine.nemotron") },
    ]
  }

  const localeOptions = () => {
    const list = locales()
    const current = prefs.value.locale
    const merged = list.includes(current) ? list : [current, ...list]
    return merged.map((value) => ({ value, label: value }))
  }

  const voiceOptions = () => {
    const list = props.speaker.voices()
    const filtered = ttsPrefs.value.engine === "edge" ? voicesForLanguage(list, voiceLanguage()) : list
    const options = filtered.map((voice) => ({ value: voice.id, label: voice.label }))
    if (ttsPrefs.value.engine === "edge") return options
    return [{ value: "", label: t("speech.voice.auto") }, ...options]
  }

  const voiceValue = () =>
    ttsPrefs.value.engine === "edge" ? ttsPrefs.value.voice : speechPrefs.value.voiceURI

  const selectVoice = (value: string) => {
    if (ttsPrefs.value.engine === "edge") {
      ttsPrefs.update((draft) => {
        draft.voice = value
      })
      props.speaker.setConfig({ voice: value })
      return
    }
    patchSpeech({ voiceURI: value })
  }

  const patch = (change: { uiLocale?: string; locale?: string; minConfidence?: number; trailingSpace?: boolean; autoFocus?: boolean }) => {
    prefs.update((draft) => {
      if (change.uiLocale !== undefined) draft.uiLocale = change.uiLocale
      if (change.locale !== undefined) draft.locale = change.locale
      if (change.minConfidence !== undefined) draft.minConfidence = change.minConfidence
      if (change.trailingSpace !== undefined) draft.trailingSpace = change.trailingSpace
      if (change.autoFocus !== undefined) draft.autoFocus = change.autoFocus
    })
  }

  const setUiLocale = (value: string) => {
    patch({ uiLocale: value })
    void props.speaker.applyVoiceLanguage(resolveVoiceLanguage(value, ctx.locale.locale()))
    void ctx.client
      .rpc(VoiceRpc)
      .setUiLocale({ locale: value })
      .catch(() => {
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("settings.uiLocale.error"),
        })
      })
  }

  const patchSpeech = (change: { voiceURI?: string; rate?: number; skipCode?: boolean }) => {
    speechPrefs.update((draft) => {
      if (change.voiceURI !== undefined) draft.voiceURI = change.voiceURI
      if (change.rate !== undefined) draft.rate = change.rate
      if (change.skipCode !== undefined) draft.skipCode = change.skipCode
    })
  }

  const patchEngine = (mode: string) => {
    enginePrefs.update((draft) => {
      draft.mode = mode
    })
    if (mode === "whispercpp") void readWhisperCppStatus().catch(() => {})
    if (mode === "nemotron") void readNemotronStatus().catch(() => {})
  }

  const patchWhisper = (change: { python?: string; model?: string; language?: string }) => {
    whisperPrefs.update((draft) => {
      if (change.python !== undefined) draft.python = change.python
      if (change.model !== undefined) draft.model = change.model
      if (change.language !== undefined) draft.language = change.language
    })
  }

  const patchWhisperCpp = (change: { model?: string; language?: string; threads?: number }) => {
    whisperCppPrefs.update((draft) => {
      if (change.model !== undefined) draft.model = change.model
      if (change.language !== undefined) draft.language = change.language
      if (change.threads !== undefined) draft.threads = change.threads
    })
  }

  const patchNemotron = (change: { model?: string; language?: string; chunkMs?: number }) => {
    nemotronPrefs.update((draft) => {
      if (change.model !== undefined) draft.model = change.model
      if (change.language !== undefined) draft.language = change.language
      if (change.chunkMs !== undefined) draft.chunkMs = change.chunkMs
    })
    if (change.model !== undefined) void readNemotronStatus().catch(() => {})
  }

  const installNemotron = async () => {
    setNemotronBusy(true)
    try {
      const result = (await ctx.client.rpc(VoiceRpc).nemotronInstall({
        model: nemotronPrefs.value.model,
      })) as { ok: boolean; model: string; error: string }

      if (result.ok) {
        ctx.toast.show({
          variant: "success",
          title: t("pill.title"),
          description: t("nemotron.install.ok", { model: result.model }),
        })
        await readNemotronStatus().catch(() => {})
      } else {
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("nemotron.install.error", { error: result.error || "?" }),
          persistent: true,
        })
      }
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: t("nemotron.install.error", {
          error: cause instanceof Error ? cause.message : String(cause),
        }),
        persistent: true,
      })
    } finally {
      setNemotronBusy(false)
    }
  }

  const checkNemotron = async () => {
    setNemotronCheckBusy(true)
    try {
      const status = await readNemotronStatus()
      if (!status.installed) {
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("nemotron.test.missing"),
        })
        return
      }
      if (!status.runtime) {
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("nemotron.test.error", { error: status.error || "transcribe.cpp unavailable" }),
          persistent: true,
        })
        return
      }
      ctx.toast.show({
        variant: "success",
        title: t("pill.title"),
        description: t("nemotron.test.ready", {
          model: status.model,
          backend: status.backend || "auto",
        }),
      })
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: t("nemotron.test.error", {
          error: cause instanceof Error ? cause.message : String(cause),
        }),
        persistent: true,
      })
    } finally {
      setNemotronCheckBusy(false)
    }
  }

  const installWhisperCpp = async () => {
    setWhisperCppBusy(true)
    try {
      const result = (await ctx.client.rpc(VoiceRpc).whisperCppInstall({
        model: whisperCppPrefs.value.model,
      })) as { ok: boolean; model: string; error: string }

      if (result.ok) {
        ctx.toast.show({
          variant: "success",
          title: t("pill.title"),
          description: t("whispercpp.install.ok", { model: result.model }),
        })
        await readWhisperCppStatus().catch(() => {})
      } else {
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("whispercpp.install.error", { error: result.error || "?" }),
          persistent: true,
        })
      }
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: t("whispercpp.install.error", {
          error: errorMessage(cause, "?"),
        }),
        persistent: true,
      })
    } finally {
      setWhisperCppBusy(false)
    }
  }

  const checkWhisperCpp = async () => {
    setWhisperCppCheckBusy(true)
    try {
      const status = await readWhisperCppStatus()

      if (status.error) {
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("whispercpp.test.error", { error: status.error }),
          persistent: true,
        })
      } else if (!status.installed) {
        ctx.toast.show({
          variant: "default",
          title: t("pill.title"),
          description: t("whispercpp.test.missing"),
        })
      } else if (!status.ffmpeg) {
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("whispercpp.ffmpeg.missing"),
          persistent: true,
        })
      } else {
        ctx.toast.show({
          variant: "success",
          title: t("pill.title"),
          description: t("whispercpp.test.ready", { model: status.model }),
        })
      }
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: t("whispercpp.test.error", {
          error: errorMessage(cause, "?"),
        }),
      })
    } finally {
      setWhisperCppCheckBusy(false)
    }
  }

  const installFfmpeg = async () => {
    setWhisperCppFfmpegBusy(true)
    try {
      const result = (await ctx.client.rpc(VoiceRpc).whisperCppInstallFfmpeg({})) as {
        ok: boolean
        error: string
        command: string
      }

      if (result.ok) {
        ctx.toast.show({
          variant: "success",
          title: t("pill.title"),
          description: t("whispercpp.ffmpeg.install.ok"),
        })
        await readWhisperCppStatus().catch(() => {})
      } else {
        const manual = result.command
          ? ` ${t("whispercpp.ffmpeg.install.manual", { command: result.command })}`
          : ""

        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("whispercpp.ffmpeg.install.error", { error: result.error || "?" }) + manual,
          persistent: true,
        })
      }
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: t("whispercpp.ffmpeg.install.error", {
          error: errorMessage(cause, "?"),
        }),
        persistent: true,
      })
    } finally {
      setWhisperCppFfmpegBusy(false)
    }
  }

  const testWhisper = async () => {
    setWhisperBusy(true)
    try {
      const status = (await ctx.client.rpc(VoiceRpc).whisperStatus({
        python: whisperPrefs.value.python,
        model: whisperPrefs.value.model,
      })) as { ready: boolean; model: string; device: string; error: string }

      if (status.ready) {
        ctx.toast.show({
          variant: "success",
          title: t("pill.title"),
          description: t("whisper.test.ready", { model: status.model, device: status.device }),
        })
      } else {
        ctx.toast.show({
          variant: "error",
          title: t("pill.title"),
          description: t("whisper.test.error", { error: status.error || "?" }),
        })
      }
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: t("whisper.test.error", {
          error: cause instanceof Error ? cause.message : String(cause),
        }),
      })
    } finally {
      setWhisperBusy(false)
    }
  }

  const patchTts = (engine: string) => {
    ttsPrefs.update((draft) => {
      draft.engine = engine
    })
    props.speaker.setConfig({ engine })
    void props.speaker.refreshVoices().then(() => props.speaker.applyVoiceLanguage(voiceLanguage()))
  }

  const testWinH = async () => {
    try {
      await voiceTyping.toggle()
      ctx.toast.show({
        variant: "default",
        title: t("settings.winh"),
        description: t("settings.winh.sent"),
      })
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("pill.title"),
        description: cause instanceof Error ? cause.message : t("error.winh"),
      })
    }
  }

  const preview = async () => {
    try {
      await props.speaker.preview()
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("read.title"),
        description: cause instanceof Error ? cause.message : t("read.error"),
      })
    }
  }

  const test = async () => {
    setBusy(true)
    try {
      const result = await dictation.diagnose()

      if (result.locales.length === 0) {
        ctx.toast.show({
          variant: "error",
          title: t("error.title"),
          description: t("settings.test.failed", { reason: t("common.reason.no-recognizers") }),
          persistent: true,
        })
        return
      }

      if (!result.microphone) {
        ctx.toast.show({
          variant: "error",
          title: t("error.title"),
          description: t("settings.test.failed", { reason: t("common.reason.no-microphone") }),
          persistent: true,
        })
        return
      }

      if (result.locales.length > 0 && !locales().length) setLocales(result.locales)

      ctx.toast.show({
        variant: "success",
        title: t("error.title"),
        description: t("settings.test.success", { locale: result.selected || result.locales[0] || prefs.value.locale }),
      })
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: t("error.title"),
        description: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <ui.SettingsLayout title={t("settings.title")} description={t("settings.description")}>
      <ui.SettingsSection title={t("settings.section")}>
        <ui.SettingsRow
          id="ui-locale"
          title={t("settings.uiLocale")}
          description={t("settings.uiLocale.description")}
        >
          <ui.Select
            label={t("settings.uiLocale")}
            value={prefs.value.uiLocale}
            options={[
              { value: "auto", label: t("settings.uiLocale.auto") },
              { value: "es", label: "Español" },
              { value: "en", label: "English" },
              { value: "pt", label: "Português" },
            ]}
            onChange={(value) => setUiLocale(value)}
          />
        </ui.SettingsRow>

        <ui.SettingsRow
          id="engine"
          title={t("settings.engine")}
          description={t("settings.engine.description")}
        >
          <ui.Select
            label={t("settings.engine")}
            value={enginePrefs.value.mode}
            options={engineOptions()}
            onChange={(value) => patchEngine(value)}
          />
        </ui.SettingsRow>

        <Show when={enginePrefs.value.mode === "windows"}>
          <ui.SettingsRow
            id="winh"
            title={t("settings.winh")}
            description={t("settings.winh.description")}
          >
            <ui.Button onClick={() => void testWinH()}>{t("settings.winh.run")}</ui.Button>
          </ui.SettingsRow>
        </Show>

        <Show when={enginePrefs.value.mode === "whisper"}>
          <ui.SettingsRow
            id="whisper-python"
            title={t("whisper.python")}
            description={t("whisper.python.description")}
          >
            <ui.TextInput
              label={t("whisper.python")}
              value={whisperPrefs.value.python}
              onInput={(value) => patchWhisper({ python: value })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="whisper-model"
            title={t("whisper.model")}
            description={t("whisper.model.description")}
          >
            <ui.Select
              label={t("whisper.model")}
              value={whisperPrefs.value.model}
              options={[
                { value: "large-v3-turbo", label: "large-v3-turbo" },
                { value: "large-v3", label: "large-v3" },
                { value: "medium", label: "medium" },
              ]}
              onChange={(value) => patchWhisper({ model: value })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="whisper-language"
            title={t("whisper.language")}
            description={t("whisper.language.description")}
          >
            <ui.Select
              label={t("whisper.language")}
              value={whisperPrefs.value.language}
              options={[
                { value: "", label: t("whisper.language.auto") },
                { value: "es", label: "Español" },
                { value: "en", label: "English" },
                { value: "pt", label: "Português" },
              ]}
              onChange={(value) => patchWhisper({ language: value })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="whisper-test"
            title={t("whisper.test")}
            description={t("whisper.test.description")}
          >
            <ui.Button busy={whisperBusy()} onClick={() => void testWhisper()}>
              {t("whisper.test.run")}
            </ui.Button>
          </ui.SettingsRow>
        </Show>

        <Show when={enginePrefs.value.mode === "whispercpp"}>
          <ui.SettingsRow
            id="whispercpp-model"
            title={t("whispercpp.model")}
            description={t("whispercpp.model.description")}
          >
            <ui.Select
              label={t("whispercpp.model")}
              value={whisperCppPrefs.value.model}
              options={[
                { value: "base-q5_1", label: "base-q5_1 · 57 MB" },
                { value: "small-q5_1", label: "small-q5_1 · 180 MB" },
                { value: "medium-q5_0", label: "medium-q5_0 · 514 MB" },
                { value: "large-v3-turbo-q5_0", label: "large-v3-turbo-q5_0 · 547 MB" },
              ]}
              onChange={(value) => patchWhisperCpp({ model: value })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="whispercpp-language"
            title={t("whispercpp.language")}
            description={t("whispercpp.language.description")}
          >
            <ui.Select
              label={t("whispercpp.language")}
              value={whisperCppPrefs.value.language}
              options={[
                { value: "auto", label: t("whispercpp.language.auto") },
                { value: "es", label: "Español" },
                { value: "en", label: "English" },
                { value: "pt", label: "Português" },
              ]}
              onChange={(value) => patchWhisperCpp({ language: value })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="whispercpp-threads"
            title={t("whispercpp.threads")}
            description={t("whispercpp.threads.description")}
          >
            <ui.Select
              label={t("whispercpp.threads")}
              value={String(whisperCppPrefs.value.threads)}
              options={[
                { value: "0", label: t("whispercpp.threads.auto") },
                { value: "2", label: "2" },
                { value: "4", label: "4" },
                { value: "6", label: "6" },
                { value: "8", label: "8" },
                { value: "10", label: "10" },
                { value: "12", label: "12" },
                { value: "16", label: "16" },
              ]}
              onChange={(value) => patchWhisperCpp({ threads: Number(value) || 0 })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="whispercpp-ffmpeg"
            title={t("whispercpp.ffmpeg")}
            description={ffmpegDescription()}
          >
            <Show when={ffmpeg()?.available === false}>
              <ui.Button busy={whisperCppFfmpegBusy()} onClick={() => void installFfmpeg()}>
                {t("whispercpp.ffmpeg.install")}
              </ui.Button>
            </Show>
            <Show when={ffmpeg()?.available !== false}>
              <ui.Button onClick={() => void readWhisperCppStatus().catch(() => {})}>
                {t("whispercpp.test.run")}
              </ui.Button>
            </Show>
          </ui.SettingsRow>

          <ui.SettingsRow
            id="whispercpp-install"
            title={t("whispercpp.install")}
            description={t("whispercpp.install.description")}
          >
            <ui.Button busy={whisperCppBusy()} onClick={() => void installWhisperCpp()}>
              {t("whispercpp.install.run")}
            </ui.Button>
          </ui.SettingsRow>

          <ui.SettingsRow
            id="whispercpp-test"
            title={t("whispercpp.test")}
            description={t("whispercpp.test.description")}
          >
            <ui.Button busy={whisperCppCheckBusy()} onClick={() => void checkWhisperCpp()}>
              {t("whispercpp.test.run")}
            </ui.Button>
          </ui.SettingsRow>
        </Show>

        <Show when={enginePrefs.value.mode === "nemotron"}>
          <ui.SettingsRow
            id="nemotron-model"
            title={t("nemotron.model")}
            description={t("nemotron.model.description")}
          >
            <ui.Select
              label={t("nemotron.model")}
              value={nemotronPrefs.value.model}
              options={[
                { value: "q8_0", label: "Q8_0 · 751 MB" },
                { value: "q5_k_m", label: "Q5_K_M · 560 MB" },
                { value: "q4_k_m", label: "Q4_K_M · 496 MB" },
              ]}
              onChange={(value) => patchNemotron({ model: value })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="nemotron-language"
            title={t("nemotron.language")}
            description={t("nemotron.language.description")}
          >
            <ui.Select
              label={t("nemotron.language")}
              value={nemotronPrefs.value.language}
              options={[
                { value: "auto", label: t("whispercpp.language.auto") },
                { value: "es", label: "Español" },
                { value: "en", label: "English" },
                { value: "pt", label: "Português" },
              ]}
              onChange={(value) => patchNemotron({ language: value })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="nemotron-chunk"
            title={t("nemotron.chunk")}
            description={t("nemotron.chunk.description")}
          >
            <ui.Select
              label={t("nemotron.chunk")}
              value={String(nemotronPrefs.value.chunkMs)}
              options={[
                { value: "240", label: "240 ms" },
                { value: "480", label: "480 ms" },
                { value: "1120", label: "1120 ms" },
              ]}
              onChange={(value) => patchNemotron({ chunkMs: Number(value) || 240 })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="nemotron-ffmpeg"
            title={t("whispercpp.ffmpeg")}
            description={ffmpegDescription()}
          >
            <Show when={ffmpeg()?.available === false}>
              <ui.Button busy={whisperCppFfmpegBusy()} onClick={() => void installFfmpeg()}>
                {t("whispercpp.ffmpeg.install")}
              </ui.Button>
            </Show>
            <Show when={ffmpeg()?.available !== false}>
              <ui.Button onClick={() => void readWhisperCppStatus().catch(() => {})}>
                {t("whispercpp.test.run")}
              </ui.Button>
            </Show>
          </ui.SettingsRow>

          <ui.SettingsRow
            id="nemotron-runtime"
            title={t("nemotron.runtime")}
            description={nemotronDescription()}
          />

          <ui.SettingsRow
            id="nemotron-install"
            title={t("nemotron.install")}
            description={t("nemotron.install.description")}
          >
            <ui.Button busy={nemotronBusy()} onClick={() => void installNemotron()}>
              {t("nemotron.install.run")}
            </ui.Button>
          </ui.SettingsRow>

          <ui.SettingsRow
            id="nemotron-test"
            title={t("nemotron.test")}
            description={t("nemotron.test.description")}
          >
            <ui.Button busy={nemotronCheckBusy()} onClick={() => void checkNemotron()}>
              {t("nemotron.test.run")}
            </ui.Button>
          </ui.SettingsRow>
        </Show>

        <Show when={enginePrefs.value.mode === "system"}>
          <ui.SettingsRow
            id="language"
            title={t("settings.language")}
            description={t("settings.language.description")}
          >
            <ui.Select
              label={t("settings.language")}
              value={prefs.value.locale}
              options={localeOptions().length > 0 ? localeOptions() : FALLBACK_LOCALES.map((value) => ({ value, label: value }))}
              onChange={(value) => patch({ locale: value })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow
            id="confidence"
            title={t("settings.confidence")}
            description={t("settings.confidence.description")}
          >
            <ui.Select
              label={t("settings.confidence")}
              value={String(prefs.value.minConfidence)}
              options={[
                { value: "0.2", label: t("confidence.low") },
                { value: "0.4", label: t("confidence.normal") },
                { value: "0.6", label: t("confidence.high") },
              ]}
              onChange={(value) => patch({ minConfidence: Number(value) || 0.4 })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow id="space" title={t("settings.space")} description={t("settings.space.description")}>
            <ui.Switch
              label={t("settings.space")}
              hideLabel
              checked={prefs.value.trailingSpace}
              onChange={(checked) => patch({ trailingSpace: checked })}
            />
          </ui.SettingsRow>

          <ui.SettingsRow id="focus" title={t("settings.focus")} description={t("settings.focus.description")}>
            <ui.Switch
              label={t("settings.focus")}
              hideLabel
              checked={prefs.value.autoFocus}
              onChange={(checked) => patch({ autoFocus: checked })}
            />
          </ui.SettingsRow>
        </Show>
      </ui.SettingsSection>

      <ui.SettingsSection title={t("speech.section")}>
        <ui.SettingsRow
          id="tts-engine"
          title={t("speech.engine")}
          description={t("speech.engine.description")}
        >
          <ui.Select
            label={t("speech.engine")}
            value={ttsPrefs.value.engine}
            options={[
              { value: "edge", label: t("speech.engine.edge") },
              { value: "system", label: t("speech.engine.system") },
            ]}
            onChange={(value) => patchTts(value)}
          />
        </ui.SettingsRow>

        <ui.SettingsRow
          id="voice"
          title={t("speech.voice")}
          description={t("speech.voice.description")}
        >
          <ui.Select
            label={t("speech.voice")}
            value={voiceValue()}
            options={voiceOptions()}
            onChange={(value) => selectVoice(value)}
          />
        </ui.SettingsRow>

        <Show when={props.speaker.error()}>
          <ui.SettingsRow
            id="tts-error"
            title={t("speech.edge.error")}
            description={props.speaker.error()}
          />
        </Show>

        <ui.SettingsRow
          id="rate"
          title={t("speech.rate")}
          description={t("speech.rate.description")}
        >
          <ui.Select
            label={t("speech.rate")}
            value={String(speechPrefs.value.rate)}
            options={[
              { value: "0.8", label: t("speech.rate.slow") },
              { value: "1", label: t("speech.rate.normal") },
              { value: "1.2", label: t("speech.rate.fast") },
              { value: "1.5", label: t("speech.rate.faster") },
            ]}
            onChange={(value) => patchSpeech({ rate: Number(value) || 1 })}
          />
        </ui.SettingsRow>

        <ui.SettingsRow
          id="skip-code"
          title={t("speech.skipCode")}
          description={t("speech.skipCode.description")}
        >
          <ui.Switch
            label={t("speech.skipCode")}
            hideLabel
            checked={speechPrefs.value.skipCode}
            onChange={(checked) => patchSpeech({ skipCode: checked })}
          />
        </ui.SettingsRow>

        <ui.SettingsRow
          id="preview"
          title={t("speech.preview")}
          description={t("speech.preview.description")}
        >
          <ui.Button onClick={() => void preview()}>{t("read.idle")}</ui.Button>
        </ui.SettingsRow>
      </ui.SettingsSection>

      <Show when={platform() !== "linux"}>
        <ui.SettingsSection title={t("settings.test.section")}>
          <ui.SettingsRow id="test" title={t("settings.test")} description={t("settings.test.description")}>
            <ui.Button busy={busy()} onClick={() => void test()}>
              {t("settings.test.run")}
            </ui.Button>
          </ui.SettingsRow>
        </ui.SettingsSection>
      </Show>
    </ui.SettingsLayout>
  )
}
