#!/usr/bin/env node
const { readFileSync } = require("node:fs")
const { join } = require("node:path")

const root = join(__dirname, "..")
const guiDir = join(root, "gui")

// ---- Tiny CommonJS loader for gui/*.js (the package is "type": "module") ----

function loadGui() {
  const cache = new Map()

  function loadFile(file) {
    if (cache.has(file)) return cache.get(file).exports
    const module = { exports: {} }
    cache.set(file, module)
    const source = readFileSync(file, "utf8")
    new Function("exports", "module", "require", source)(module.exports, module, (spec) => {
      if (spec === "@opencode/plugin") return fakePlugin
      if (spec === "@opencode/ui") return fakeUi
      if (spec.startsWith(".")) {
        const path = join(guiDir, spec.endsWith(".js") ? spec : `${spec}.js`)
        return loadFile(path)
      }
      return require(spec)
    })
    return module.exports
  }

  return loadFile
}

// ---- Fake signals, stores and host services ----

function makeSignal() {
  const listeners = new Set()
  let version = 0
  return {
    Connect(callback) {
      listeners.add(callback)
      return {
        Connected: true,
        Disconnect() {
          listeners.delete(callback)
        },
      }
    },
    Once(callback) {
      const connection = this.Connect((...args) => {
        connection.Disconnect()
        callback(...args)
      })
      return connection
    },
    Wait() {
      return new Promise((resolve) => this.Once((...args) => resolve(args.length <= 1 ? args[0] : args)))
    },
    Fire(...args) {
      version++
      for (const callback of [...listeners]) callback(...args)
    },
    Version() {
      return version
    },
  }
}

function makeEditor(initial) {
  const Changed = makeSignal()
  let text = initial || ""
  let version = 0
  let selection = { start: text.length, stop: text.length }
  return {
    Text: () => text,
    SetText(value) {
      text = String(value)
      selection = { start: text.length, stop: text.length }
      version++
      Changed.Fire(text)
    },
    Version: () => version,
    Selection: () => ({ ...selection }),
    SetSelection(start, stop) {
      selection = { start: Number(start) || 0, stop: Number(stop) || 0 }
      version++
    },
    SelectAll() {
      selection = { start: 0, stop: text.length }
    },
    Changed,
    Insert(value) {
      this.SetText(text + value)
    },
  }
}

const fakeUi = {}
for (const name of [
  "box",
  "row",
  "col",
  "frame",
  "spacer",
  "divider",
  "text",
  "icon",
  "button",
  "iconButton",
  "switch",
  "checkbox",
  "radio",
  "field",
  "select",
  "segmented",
  "loader",
  "pill",
  "settingsRow",
  "settingsList",
  "dialogHeader",
  "tooltip",
  "virtualList",
  "rich",
]) {
  fakeUi[name] = (props, children) => ({
    type: name,
    props: props || {},
    children: Array.isArray(children) ? children : children === undefined ? [] : [children],
  })
}

fakeUi.rich = (items, props) => ({
  type: "rich",
  items: Array.isArray(items) ? items : [],
  props: props || {},
  children: [],
})

function collectType(node, type, output = []) {
  if (!node || typeof node !== "object") return output
  if (node.type === type) output.push(node)
  for (const child of node.children || []) collectType(child, type, output)
  return output
}

const fakePlugin = {
  defineWindow(setup) {
    return { kind: "window", setup }
  },
  defineApp(setup) {
    return { kind: "app", setup }
  },
}

function findRow(node, id) {
  if (!node || typeof node !== "object") return undefined
  if (node.type === "settingsRow" && node.props.id === id) return node
  for (const child of node.children || []) {
    const found = findRow(child, id)
    if (found) return found
  }
  return undefined
}

function collectRows(node, output = []) {
  if (!node || typeof node !== "object") return output
  if (node.type === "settingsRow") output.push(node)
  for (const child of node.children || []) collectRows(child, output)
  return output
}

function findType(node, type) {
  if (!node || typeof node !== "object") return undefined
  if (node.type === type) return node
  for (const child of node.children || []) {
    const found = findType(child, type)
    if (found) return found
  }
  return undefined
}

function findButton(node, text) {
  if (!node || typeof node !== "object") return undefined
  if (node.type === "button" && node.props.text === text) return node
  for (const child of node.children || []) {
    const found = findButton(child, text)
    if (found) return found
  }
  return undefined
}

function makeHost(options = {}) {
  const calls = { rpc: [], toasts: [], prompts: [], confirms: [], process: [], composer: {}, audio: {}, openedSettings: [], pickedFiles: [], timelineScrolls: [], slots: [] }
  const services = {}
  const disposers = []

  const toast = {
    Show(spec) {
      calls.toasts.push(spec)
      return { Dismiss() {}, Update() {} }
    },
  }
  services.Toast = toast

  services.Store = {
    Value(name, defaultValue) {
      let value = { ...defaultValue }
      const Changed = makeSignal()
      let version = 0
      return {
        Get: () => value,
        Set(next) {
          value = next
          version++
          Changed.Fire(next)
        },
        Version: () => version,
        Changed,
      }
    },
  }

  services.Server = {
    EncodeUri: (text) => encodeURIComponent(text),
    async RequestAsync(method, path) {
      calls.rpc.push({ kind: "http", method, path })
      return {
        ok: true,
        json: {
          data: [{ id: "msg_1", type: "assistant", content: [{ type: "text", text: options.assistantText || "Hola desde el asistente." }] }],
        },
      }
    },
    async RpcAsync(rpcId, method, input) {
      calls.rpc.push({ kind: "rpc", rpcId, method, input })
      if (options.rpc && options.rpc[method]) {
        const custom = await options.rpc[method](input)
        return custom && custom.ok === false ? custom : { ok: true, json: { output: custom } }
      }
      let output
      switch (method) {
        case "capabilities":
          output = { platform: "win32", engines: ["windows", "system", "whisper", "whispercpp", "nemotron"] }
          break
        case "uiSettings":
          output = { locale: "auto" }
          break
        case "speechLanguages":
          output = [{ code: "es", native: "Español", english: "Spanish" }]
          break
        case "edgeVoices":
          output = [{ id: "es-ES-ElviraNeural", label: "Elvira", locale: "es-ES" }]
          break
        case "piperStatus":
          output = { installed: true, python: "python", module: "piper_tts", version: "piper 1.0.0", error: "" }
          break
        case "piperVoices":
          output = options.piperVoices || [
            {
              id: "es_ES-davefx-medium",
              name: "Spanish (Spain) — davefx, medium",
              locale: "es-ES",
              gender: "male",
              quality: "medium",
              size: 63221984,
              license: "CC0",
              verified: true,
              sourceUrl: "",
              modelCardUrl: "",
              installed: false,
              custom: false,
            },
            {
              id: "mi_voz",
              name: "mi_voz",
              locale: "es-MX",
              gender: "custom",
              quality: "custom",
              size: 1000,
              license: "User-provided",
              verified: false,
              sourceUrl: "",
              modelCardUrl: "",
              installed: true,
              custom: true,
            },
          ]
          break
        case "piperInstallProgress":
          output = { active: false, voice: "", received: 0, total: 0, error: "", message: "" }
          break
        case "piperInstallVoice":
          output = { ok: true, voice: input.voice, error: "" }
          break
        case "piperSyncStatus":
          output = options.piperSync || {
            available: true,
            localKind: "windows",
            peerKind: "wsl",
            localCount: 4,
            peerCount: 1,
            localOnly: ["a", "b", "c"],
            peerOnly: ["d"],
            localDir: "C:\\piper",
            peerDir: "\\wsl.localhost\\Ubuntu\\home\\piper",
          }
          break
        case "piperSyncVoices":
          output = { ok: true, copiedToLocal: ["d"], copiedToPeer: ["a", "b", "c"], error: "" }
          break
        case "piperImportVoice":
          output = { ok: true, voice: "mi_voz", error: "" }
          break
        case "piperDeleteVoice":
          output = { ok: true, error: "" }
          break
        case "piperCancelInstall":
          output = { ok: true }
          break
        case "piperSpeak":
          output = Buffer.from("wav-bytes").toString("base64")
          break
        case "edgeSpeak":
          output = Buffer.from("mp3-bytes").toString("base64")
          break
        case "whisperCppModels":
        case "nemotronModels":
          output = []
          break
        case "whisperCppStatus":
          output = { installed: false, ready: false, model: "base-q5_1", error: "", ffmpeg: false, ffmpegVersion: "", ffmpegPath: "" }
          break
        case "nemotronStatus":
          output = { installed: false, model: "q5_k_m", size: 0, runtime: false, backend: "", error: "" }
          break
        case "whisperCppInstallProgress":
        case "nemotronInstallProgress":
          output = { active: false, received: 0, total: 0, file: "", error: "" }
          break
        case "whisperCppTranscribe":
          output = { text: "hola desde whispercpp", language: "es" }
          break
        case "nemotronTranscribe":
          output = { text: "hola desde nemotron", language: "es" }
          break
        case "whisperTranscribe":
          output = { text: "hola desde whisperx", language: "es" }
          break
        case "setUiLocale":
          output = { locale: input.locale }
          break
        default:
          output = {}
      }
      return { ok: true, json: { output } }
    },
  }

  services.Dialog = {
    async PromptAsync(spec) {
      calls.prompts.push(spec)
      return options.promptValue === undefined ? "nuevo termino" : options.promptValue
    },
    async ConfirmAsync(spec) {
      calls.confirms.push(spec)
      return options.confirmValue === undefined ? true : options.confirmValue
    },
    Open() {},
    Close() {},
    IsOpen: () => false,
  }

  services.Workspace = {
    async PickFileAsync(opts) {
      calls.pickedFiles.push(opts || {})
      if (options.pickFiles === null) return null
      return options.pickFiles || ["C:\\voices\\mi_voz.onnx"]
    },
  }

  let composerText = options.composerText || ""
  services.Composer = {
    Text: () => composerText,
    SetText(value) {
      composerText = value
    },
    InsertText(value) {
      composerText += value
      calls.composer.inserted = (calls.composer.inserted || "") + value
    },
    Focus() {
      calls.composer.focus = (calls.composer.focus || 0) + 1
    },
    Active: () => true,
    Directory: () => "C:\\proj",
  }

  const session = { id: "ses_1", serverId: "local", directory: "C:\\proj" }
  services.Sessions = {
    Routed: () => (options.noSession ? null : session),
    List: () => [session, { id: "ses_2", serverId: "local", directory: "C:\\other" }],
    Changed: makeSignal(),
    RoutedChanged: makeSignal(),
  }

  services.Layout = {
    OpenSettings(pageId) {
      calls.openedSettings.push(pageId)
    },
  }

  services.App = {
    Platform: options.platform || "windows",
    Version: "2.6.1",
    Locale: () => options.locale || "es",
    LocaleChanged: makeSignal(),
  }

  const levelSignal = makeSignal()
  services.Audio = {
    async VoicesAsync() {
      calls.audio.voices = (calls.audio.voices || 0) + 1
      return options.systemVoices || [{ id: "voice-es", name: "Voz ES", locale: "es-ES" }]
    },
    async PlayBytesAsync(bytes, mime) {
      calls.audio.playBytes = calls.audio.playBytes || []
      calls.audio.playBytes.push({ bytes, mime })
      if (options.playBytes) return options.playBytes(bytes, mime)
      return true
    },
    async SpeakAsync(text, opts) {
      calls.audio.speak = calls.audio.speak || []
      calls.audio.speak.push({ text, opts })
      if (options.speak) return options.speak(text, opts)
      return true
    },
    StopSpeaking() {
      calls.audio.stopSpeaking = (calls.audio.stopSpeaking || 0) + 1
    },
    Stop() {
      calls.audio.stop = (calls.audio.stop || 0) + 1
    },
    Pause() {
      calls.audio.pause = (calls.audio.pause || 0) + 1
    },
    Resume() {
      calls.audio.resume = (calls.audio.resume || 0) + 1
    },
    async ListInputDevicesAsync() {
      return options.microphones || [{ id: "mic-1", name: "Micrófono USB", isDefault: true }]
    },
    async StartCaptureAsync(spec) {
      calls.audio.startCapture = calls.audio.startCapture || []
      calls.audio.startCapture.push(spec)
      if (options.startCapture) return options.startCapture(spec, levelSignal)
      const signal = makeSignal()
      return {
        StopAsync: async () => options.recordedBytes || Buffer.from("RIFF-fake-wav"),
        Cancel() {
          calls.audio.cancelled = (calls.audio.cancelled || 0) + 1
        },
        Recording: () => true,
        Level: signal,
      }
    },
  }

  services.Process = {
    async RunAsync(spec) {
      calls.process.push({ kind: "run", ...spec })
      if (options.processRun) return options.processRun(spec)
      const script = decodeEncodedCommand(spec)
      if (script.includes("diagnose")) {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify({ type: "diagnose", locales: ["es-ES", "en-US"], microphone: true, selected: "es-ES", error: "" }),
          stderr: "",
        }
      }
      return { ok: true, code: 0, stdout: "", stderr: "" }
    },
    Spawn(spec) {
      calls.process.push({ kind: "spawn", ...spec })
      const Output = makeSignal()
      const Exited = makeSignal()
      const handle = {
        Id: 42,
        Running: () => true,
        Kill() {
          handle.killed = true
          Exited.Fire({ code: 1, killed: true, timedOut: false })
        },
        Write: () => true,
        WaitAsync: () => Promise.resolve({ code: 0, killed: false, timedOut: false }),
        Output,
        Exited,
      }
      if (options.onSpawn) options.onSpawn(handle, spec)
      return handle
    },
  }

  let activeMessage = null
  services.Timeline = {
    Turns: () => options.turns || [{ id: "t1", role: "assistant", messageId: "msg_1", text: "Resumen del asistente." }],
    ActiveMessage: () => activeMessage,
    ScrollToMessage(sessionId, messageId, opts) {
      calls.timelineScrolls.push({ sessionId, messageId, opts: opts || {} })
      activeMessage = messageId
      return true
    },
    Changed: makeSignal(),
    ActiveMessageChanged: makeSignal(),
  }

  const disposersSignal = makeSignal()
  let editorIndex = 0
  const editors = []

  const ctx = {
    id: "voice-dictation",
    options: {},
    CreateSignal: () => makeSignal(),
    CreateEditor(initial) {
      const editor = makeEditor(initial)
      editor._index = editorIndex++
      editors.push(editor)
      return editor
    },
    GetService(name) {
      if (!services[name]) throw new Error(`missing service ${name}`)
      return services[name]
    },
    AddComposerPill(spec) {
      const contribution = { spec, Withdraw() {}, Refresh() {} }
      calls.pills = calls.pills || []
      calls.pills.push(contribution)
      return contribution
    },
    AddCommand(spec) {
      const contribution = { spec, Withdraw() {}, Refresh() {} }
      calls.commands = calls.commands || []
      calls.commands.push(contribution)
      return contribution
    },
    AddSettingsPage(spec) {
      const contribution = { spec, Withdraw() {}, Refresh() {} }
      calls.settingsPage = contribution
      return contribution
    },
    AddSlot(spec) {
      const contribution = { spec, Withdraw() {}, Refresh() {} }
      calls.slots.push(contribution)
      return contribution
    },
    Disposing: disposersSignal,
  }

  return { ctx, calls, services, editors, levelSignal, disposersSignal, session }
}

function decodeEncodedCommand(spec) {
  const args = spec.args || []
  const index = args.indexOf("-EncodedCommand")
  if (index < 0) return ""
  return Buffer.from(args[index + 1] || "", "base64").toString("utf16le")
}

const flush = async (rounds = 6) => {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

// ---- Test runner ----

let failures = 0
async function test(name, fn) {
  try {
    await fn()
    console.log(`ok - ${name}`)
  } catch (error) {
    console.error(`FAIL - ${name}: ${error.stack || error.message}`)
    failures++
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message || "assertion failed")
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message || "not equal"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}

const view = {
  Memo: (key, version, build) => build(),
  Handler: (fn) => fn,
}

const fakeTask = {
  delay() {
    return { cancel() {} }
  },
  wait: () => Promise.resolve(0.5),
  spawn: (fn, ...args) => {
    void fn(...args)
    return { cancel() {} }
  },
  cancel() {},
}
globalThis.task = fakeTask

async function boot(options) {
  const host = makeHost(options)
  const loadFile = loadGui()
  const entry = loadFile(join(guiDir, "init.js"))
  assertEqual(entry.kind, "window", "defineWindow result")
  entry.setup(host.ctx)
  await flush()
  return host
}

async function main() {
  await test("package exports the Psychoscript GUI manifest", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    assertEqual(pkg.exports["./gui-experimental"], "./gui/plugin.toml")
    assert(pkg.files.includes("gui"), "files includes gui")
    assert(/2\.6\./.test(pkg.dependencies["@opencode/plugin"]), "plugin dependency targets 2.6")
    const toml = readFileSync(join(guiDir, "plugin.toml"), "utf8")
    assert(toml.includes('id = "voice-dictation"'), "manifest id")
    assert(toml.includes('contract = '), "manifest contract")
    for (const capability of ["process", "microphone", "server-write"]) {
      assert(toml.includes(`"${capability}"`), `manifest capability ${capability}`)
    }
  })

  await test("catalogs have all six languages with the same keys", () => {
    const loadFile = loadGui()
    const catalogs = loadFile(join(guiDir, "catalogs.js"))
    const base = Object.keys(catalogs.en).sort()
    assert(base.length > 100, "english catalog size")
    for (const locale of ["es", "pt", "ru", "zh", "fr"]) {
      const keys = Object.keys(catalogs[locale]).sort()
      assertEqual(keys.length, base.length, `${locale} key count`)
      for (const key of base) assert(key in catalogs[locale], `${locale} missing ${key}`)
    }
    const { translate } = loadFile(join(guiDir, "i18n.js"))
    assertEqual(translate("es", "settings.microphone.level", { level: 42 }), "Nivel de entrada: 42 %")
    assertEqual(translate("xx", "pill.idle"), "Dictate")
  })

  await test("window half registers pills, commands and the settings page", async () => {
    const host = await boot()
    assertEqual(host.calls.pills.length, 3, "pills")
    assertEqual(host.calls.pills.map((entry) => entry.spec.id).join(","), "dictate,read,terms", "pill registration order")
    assertEqual(host.calls.pills.map((entry) => entry.spec.order).join(","), "0,1,2", "pill order")
    assertEqual(host.calls.commands.length, 6, "commands")
    assert(host.calls.settingsPage && host.calls.settingsPage.spec.id === "voice-dictation", "settings page")
    const commandIds = host.calls.commands.map((entry) => entry.spec.id)
    assert(commandIds.includes("toggle") && commandIds.includes("read") && commandIds.includes("configure"), "command ids")
    const bind = host.calls.commands.find((entry) => entry.spec.id === "toggle").spec.bind
    assertEqual(bind, "mod+shift+m")
    host.calls.commands.find((entry) => entry.spec.id === "configure").spec.run()
    assertEqual(host.calls.openedSettings[0], "voice-dictation")
  })

  await test("pills show translated labels and toggle Win+H", async () => {
    let host = await boot({ processRun: null })
    const pill = (id) => host.calls.pills.find((entry) => entry.spec.id === id).spec
    assertEqual(pill("dictate").show().label, "Dictar")
    assertEqual(pill("read").show().label, "Leer")
    assertEqual(pill("terms").show({ sessionId: "ses_1", directory: "C:\\proj" }), null)

    pill("dictate").run()
    await flush()
    assertEqual(host.calls.process.length, 1, "process run")
    assert(host.calls.process[0].program === "powershell.exe", "powershell")
    assert(decodeEncodedCommand(host.calls.process[0]).includes("WinH"), "Win+H script")
    assertEqual(pill("dictate").show().label, "Dictando…")
    assert(host.calls.composer.focus > 0, "focus composer")
  })

  await test("read pill reads the last assistant message with Edge audio", async () => {
    let resolvePlay
    const host = await boot({
      playBytes: () =>
        new Promise((resolve) => {
          resolvePlay = resolve
        }),
    })
    const pill = (id) => host.calls.pills.find((entry) => entry.spec.id === id).spec
    pill("read").run()
    await flush(10)
    assert(host.calls.rpc.some((call) => call.kind === "http" && call.path.includes("/api/session/ses_1/message?type=assistant&order=desc&limit=1")), "message list call")
    assert(host.calls.rpc.some((call) => call.kind === "rpc" && call.rpcId === "voice-dictation.voice" && call.method === "edgeSpeak"), "edgeSpeak call")
    assertEqual(host.calls.audio.playBytes.length, 1)
    assertEqual(host.calls.audio.playBytes[0].mime, "audio/mpeg")
    assertEqual(Buffer.from(host.calls.audio.playBytes[0].bytes).toString(), "mp3-bytes")
    const speaking = pill("read").show()
    assertEqual(speaking.label, "Leyendo…")
    assert(speaking.rows && speaking.rows.some((row) => row.id === "pause"), "pause row")
    speaking.rows.find((row) => row.id === "pause").run()
    assert(host.calls.audio.pause >= 1, "paused audio")
    assertEqual(pill("read").show().label, "Pausado")
    resolvePlay(true)
    await flush(10)
    assertEqual(pill("read").show().label, "Leer")
  })

  await test("system voices read with Audio.SpeakAsync", async () => {
    const host = await boot()
    const read = host.calls.commands.find((entry) => entry.spec.id === "read").spec
    // Switch the engine to system through the settings page select.
    host.calls.settingsPage.spec.render(view)
    await flush()
    const engineRow = findRow(host.calls.settingsPage.spec.render(view), "tts-engine")
    engineRow.children.length // keep reference
    const tree = host.calls.settingsPage.spec.render(view)
    const ttsRow = findRow(tree, "tts-engine")
    ttsRow.children[0].props.onChange({ value: "system" })
    await flush(10)
    read.run()
    await flush(12)
    assert(host.calls.audio.speak && host.calls.audio.speak.length === 1, "SpeakAsync called")
    assertEqual(host.calls.audio.speak[0].text, "Hola desde el asistente.")
    assertEqual(host.calls.audio.speak[0].opts.voice, "voice-es")
  })

  await test("settings page renders rows, loads data and switches engines", async () => {
    const host = await boot()
    const spec = host.calls.settingsPage.spec
    assertEqual(spec.title, "Dictado por voz")
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    const rows = collectRows(tree).map((row) => row.props.id)
    for (const id of ["ui-locale", "microphone", "microphone-level", "engine", "winh", "tts-engine", "tts-language", "voice", "rate", "skip-code", "preview", "test"]) {
      assert(rows.includes(id), `missing row ${id}`)
    }
    const micRow = findRow(tree, "microphone")
    const micSelect = micRow.children[0].children[0]
    assert(micSelect.props.options.some((option) => option.value === "mic-1"), "microphone loaded")

    const engineRow = findRow(tree, "engine")
    engineRow.children[0].props.onChange({ value: "whispercpp" })
    await flush(10)
    tree = spec.render(view)
    const whisperRows = collectRows(tree).map((row) => row.props.id)
    for (const id of ["whispercpp-model", "whispercpp-language", "whispercpp-threads", "whispercpp-ffmpeg", "whispercpp-install", "whispercpp-test"]) {
      assert(whisperRows.includes(id), `missing whispercpp row ${id}`)
    }
    const termsPill = host.calls.pills.find((entry) => entry.spec.id === "terms").spec
    const termsView = termsPill.show({ sessionId: "ses_1", directory: "C:\\proj" })
    assert(termsView && termsView.label === "Términos", "terms pill visible for whispercpp")
    assert(typeof termsPill.renderMenu === "function", "terms pill exposes renderMenu")
    assert(typeof termsPill.run !== "function" || termsPill.renderMenu, "terms pill click opens menu")
    const termsMenu = termsPill.renderMenu(view, { sessionId: "ses_1", directory: "C:\\proj" })
    assert(termsMenu && termsMenu.children.length === 2, "terms menu has global and project options")
    termsMenu.children[0].props.onPress()
    await flush(5)
    assertEqual(host.calls.prompts.length, 1)
    assertEqual(host.calls.prompts[0].initial, "")
    termsMenu.children[1].props.onPress()
    await flush(5)
    assertEqual(host.calls.prompts.length, 2)
    assertEqual(host.calls.prompts[1].initial, "")

    engineRow.children[0].props.onChange({ value: "system" })
    await flush(10)
    tree = spec.render(view)
    const systemRows = collectRows(tree).map((row) => row.props.id)
    for (const id of ["language", "confidence", "space", "focus", "terms-global", "terms-project", "terms-project-value"]) {
      assert(systemRows.includes(id), `missing system row ${id}`)
    }
  })

  await test("Piper settings install voices, import custom files and read WAV", async () => {
    const host = await boot()
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)

    const engineRow = findRow(tree, "tts-engine")
    assert(engineRow.children[0].props.options.some((option) => option.value === "piper"), "piper engine option")
    engineRow.children[0].props.onChange({ value: "piper" })
    await flush(10)
    tree = spec.render(view)

    for (const id of ["piper-status", "piper-sync", "piper-python", "piper-import", "piper-voice-es_ES-davefx-medium", "piper-voice-mi_voz"]) {
      assert(findRow(tree, id), `missing piper row ${id}`)
    }
    const syncRow = findRow(tree, "piper-sync")
    const confirmsBefore = host.calls.confirms.length
    syncRow.children[0].props.onPress()
    await flush(20)
    assert(host.calls.confirms.length > confirmsBefore, "sync confirm missing")
    assert(host.calls.rpc.some((call) => call.kind === "rpc" && call.method === "piperSyncVoices"), "piperSyncVoices")

    const installRow = findRow(tree, "piper-voice-es_ES-davefx-medium")
    installRow.children[0].props.onPress()
    await flush(20)
    assert(host.calls.confirms.length >= 2, "pip install confirm missing")
    assert(host.calls.confirms.some((confirm) => String(confirm.body || "").includes("CC0")), "license missing from confirm")
    assert(host.calls.rpc.some((call) => call.kind === "rpc" && call.method === "piperInstallVoice" && call.input.voice === "es_ES-davefx-medium"), "piperInstallVoice")

    const importRow = findRow(tree, "piper-import")
    importRow.children[0].props.onPress()
    await flush(20)
    assert(host.calls.pickedFiles.length === 1, "file picker not called")
    assert(host.calls.pickedFiles[0].extensions.includes("onnx"), "onnx filter")
    assert(host.calls.rpc.some((call) => call.kind === "rpc" && call.method === "piperImportVoice"), "piperImportVoice")

    const customRow = findRow(tree, "piper-voice-mi_voz")
    customRow.children[0].props.onPress()
    await flush(20)
    assert(host.calls.confirms.length >= 3, "delete confirm missing")
    assert(host.calls.rpc.some((call) => call.kind === "rpc" && call.method === "piperDeleteVoice" && call.input.voice === "mi_voz"), "piperDeleteVoice")

    const read = host.calls.pills.find((entry) => entry.spec.id === "read").spec
    read.run()
    await flush(30)
    assert(host.calls.rpc.some((call) => call.kind === "rpc" && call.method === "piperSpeak" && call.input.voice === "mi_voz"), "piperSpeak")
    assert(host.calls.audio.playBytes && host.calls.audio.playBytes.some((entry) => entry.mime === "audio/wav"), "WAV playback")
  })

  await test("Piper falls back to an installed voice when the reading language has no match", async () => {
    const host = await boot({ locale: "en" })
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    findRow(tree, "tts-engine").children[0].props.onChange({ value: "piper" })
    await flush(10)
    const read = host.calls.pills.find((entry) => entry.spec.id === "read").spec
    read.run()
    await flush(30)
    assert(host.calls.rpc.some((call) => call.kind === "rpc" && call.method === "piperSpeak" && call.input.voice === "mi_voz"), "fallback piperSpeak missing")
    assert(!host.calls.toasts.some((toast) => String(toast.description || "").includes("No Piper voices are installed")), "false no voices toast")
  })

  await test("Piper keeps the selected regional voice when reading language refreshes", async () => {
    const voices = [
      {
        id: "es_ES-davefx-medium",
        name: "Spanish (Spain) — davefx, medium",
        locale: "es-ES",
        gender: "male",
        quality: "medium",
        size: 63221984,
        license: "CC0",
        verified: true,
        sourceUrl: "",
        modelCardUrl: "",
        installed: true,
        custom: false,
      },
      {
        id: "es_AR-daniela-high",
        name: "Spanish (Argentina) — daniela, high",
        locale: "es-AR",
        gender: "female",
        quality: "high",
        size: 114199011,
        license: "Unverified",
        verified: false,
        sourceUrl: "",
        modelCardUrl: "",
        installed: true,
        custom: false,
      },
    ]
    const host = await boot({ locale: "es", piperVoices: voices })
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    findRow(tree, "tts-engine").children[0].props.onChange({ value: "piper" })
    await flush(10)
    tree = spec.render(view)
    findRow(tree, "voice").children[0].props.onChange({ value: "es_AR-daniela-high" })
    await flush(5)
    tree = spec.render(view)
    assertEqual(findRow(tree, "voice").children[0].props.value, "es_AR-daniela-high", "voice selection")
    findRow(tree, "tts-language").children[0].props.onChange({ value: "es" })
    await flush(15)
    tree = spec.render(view)
    assertEqual(findRow(tree, "voice").children[0].props.value, "es_AR-daniela-high", "regional voice overwritten")
  })

  await test("Piper read shows the real server error", async () => {
    const host = await boot({
      rpc: {
        piperSpeak: async () => ({ ok: false, error: "ValueError: missing voice file" }),
      },
    })
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    findRow(tree, "tts-engine").children[0].props.onChange({ value: "piper" })
    await flush(10)
    const read = host.calls.pills.find((entry) => entry.spec.id === "read").spec
    read.run()
    await flush(30)
    assert(
      host.calls.toasts.some((toast) => String(toast.description || "").includes("missing voice file")),
      "real Piper error not shown",
    )
  })

  await test("Piper prefetches the next chunk while the first is playing", async () => {
    const words = Array.from({ length: 120 }, (_, index) => `palabra${index}`).join(" ")
    const resolves = []
    const host = await boot({
      assistantText: `Primera frase. ${words}`,
      playBytes: () => new Promise((resolve) => resolves.push(resolve)),
    })
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    findRow(tree, "tts-engine").children[0].props.onChange({ value: "piper" })
    await flush(10)
    const read = host.calls.pills.find((entry) => entry.spec.id === "read").spec
    read.run()
    await flush(30)
    const calls = host.calls.rpc.filter((call) => call.kind === "rpc" && call.method === "piperSpeak")
    assert(calls.length >= 2, `expected prefetch, got ${calls.length} piperSpeak calls`)
    resolves[0](true)
    await flush(30)
    const after = host.calls.rpc.filter((call) => call.kind === "rpc" && call.method === "piperSpeak")
    assertEqual(after.length, 3, "prefetched Piper chunk should be reused, not synthesized twice")
    read.run()
    for (const resolve of resolves) resolve(false)
  })

  await test("Edge prefetches the whole response in the background", async () => {
    const host = await boot({
      assistantText: "Uno. Dos. Tres. Cuatro. Cinco.",
      rpc: {
        edgeSpeak: async (input) => Buffer.from(`audio:${input.text}`).toString("base64"),
      },
      playBytes: () => new Promise(() => {}),
    })
    const read = host.calls.pills.find((entry) => entry.spec.id === "read").spec
    read.run()
    await flush(60)
    const texts = host.calls.rpc
      .filter((call) => call.kind === "rpc" && call.method === "edgeSpeak")
      .map((call) => String(call.input.text))
    for (const sentence of ["Uno.", "Dos.", "Tres.", "Cuatro.", "Cinco."]) {
      assert(texts.includes(sentence), `missing background prefetch for ${sentence}: ${texts.join(" | ")}`)
    }
    read.run()
    await flush(10)
  })

  await test("Edge word click synthesizes from the clicked word instead of replaying the first chunk", async () => {
    const words = Array.from({ length: 80 }, (_, index) => `palabra${index}`).join(" ")
    const pending = []
    let plays = 0
    const host = await boot({
      assistantText: `Primera frase. ${words}`,
      rpc: {
        edgeSpeak: async (input) => Buffer.from(`audio:${input.text}`).toString("base64"),
      },
      playBytes: () => {
        plays++
        if (plays === 1) return new Promise((resolve) => pending.push(resolve))
        return Promise.resolve(true)
      },
    })
    const read = host.calls.pills.find((entry) => entry.spec.id === "read").spec
    read.run()
    await flush(30)
    const initialCalls = host.calls.rpc.filter((call) => call.kind === "rpc" && call.method === "edgeSpeak")
    assert(initialCalls.length >= 1, "initial Edge synthesis missing")
    const slot = host.calls.slots.find((entry) => entry.spec.id === "voice-reading-overlay")
    const overlay = slot.spec.render(view)
    const richNodes = collectType(overlay, "rich")
    const items = richNodes.flatMap((node) => node.items || [])
    const clickable = items.find((item) => item && item.text === "palabra40" && item.href)
    assert(clickable, "word link missing")
    const richWithLink = richNodes.find((node) => (node.items || []).some((item) => item && item.href === clickable.href))
    richWithLink.props.onLink({ href: clickable.href })
    await new Promise((resolve) => setTimeout(resolve, 450))
    await flush(40)
    const afterCalls = host.calls.rpc.filter((call) => call.kind === "rpc" && call.method === "edgeSpeak")
    assert(afterCalls.length > initialCalls.length, "clicked word should trigger new Edge synthesis")
    const sought = afterCalls.slice(initialCalls.length)
    assert(
      sought.some((call) => String(call.input.text).startsWith("palabra40")),
      "Edge did not synthesize from the clicked word",
    )
    assert(
      !sought.some((call) => String(call.input.text).startsWith("Primera")),
      "Edge reused audio text from the beginning",
    )
    for (const resolve of pending) resolve(false)
  })

  await test("reading scrolls to the message and shows the synchronized overlay", async () => {
    const words = Array.from({ length: 120 }, (_, index) => `palabra${index}`).join(" ")
    const resolves = []
    const host = await boot({
      assistantText: `Primera frase. ${words}`,
      playBytes: () => new Promise((resolve) => resolves.push(resolve)),
    })
    const read = host.calls.pills.find((entry) => entry.spec.id === "read").spec
    read.run()
    await flush(30)

    assert(host.calls.timelineScrolls.length >= 1, "ScrollToMessage not called")
    assertEqual(host.calls.timelineScrolls[0].sessionId, "ses_1", "scroll session")
    assertEqual(host.calls.timelineScrolls[0].messageId, "msg_1", "scroll message")
    assert(host.calls.timelineScrolls[0].opts.highlight === true, "message not highlighted")

    const slot = host.calls.slots.find((entry) => entry.spec.id === "voice-reading-overlay")
    assert(slot, "reading overlay slot missing")
    const overlay = slot.spec.render(view)
    assert(overlay, "reading overlay not rendered")
    const scrollContainer = collectType(overlay, "col").find(
      (node) => node.props.key === "reading-transcript-scroll" && node.props.scrollY === true,
    )
    assert(scrollContainer, "transcript scroll container missing")
    assert(Number(scrollContainer.props.maxH) > 0, "transcript scroll container needs a max height")
    assert(
      collectType(scrollContainer, "rich").length > 0,
      "transcript sentences should live inside the scroll container",
    )
    const richNodes = collectType(overlay, "rich")
    const richItems = richNodes.flatMap((node) => node.items || [])
    const overlayText = richItems.map((item) => (typeof item === "string" ? item : item && item.text ? item.text : "")).join("")
    assert(overlayText.includes("Primera") && overlayText.includes("palabra0"), "full text missing from overlay")
    const highlighted = richItems.find((item) => item && item.underline === true && item.color === "accent")
    assert(highlighted && highlighted.text.includes("Primera"), "current word should be visibly highlighted")
    const pauseIcon = collectType(overlay, "iconButton").find(
      (node) => node.props.icon === "pause" && (node.props.label === "Pausar" || node.props.label === "Reanudar"),
    )
    assert(pauseIcon, "pause icon control missing")
    assert(!findButton(overlay, "Pausar") && !findButton(overlay, "Reanudar"), "pause should be an icon, not a text button")
    assert(findButton(overlay, "—"), "minimize control missing")
    assert(findButton(overlay, "×"), "close control missing")
    assert(findButton(overlay, "1× ✓"), "active speed should be marked")
    assert(findButton(overlay, "1,2×"), "speed control missing")

    const clickable = richItems.find((item) => item && item.text === "palabra0" && item.href)
    assert(clickable, "word link missing from overlay")
    const richWithLink = richNodes.find((node) => (node.items || []).some((item) => item && item.href === clickable.href))
    richWithLink.props.onLink({ href: clickable.href })
    await flush(40)
    const afterClick = slot.spec.render(view)
    assert(afterClick, "overlay should stay open after clicking a word")
    const afterRich = collectType(afterClick, "rich")
    const afterItems = afterRich.flatMap((node) => node.items || [])
    const afterText = afterItems.map((item) => (typeof item === "string" ? item : item && item.text ? item.text : "")).join("")
    assert(afterText.includes("Primera") && afterText.includes("palabra0"), "full transcript should be preserved after click")
    const afterHighlight = afterItems.find((item) => item && item.underline === true && item.color === "accent")
    assert(afterHighlight && afterHighlight.text === "palabra0", "click should seek to the clicked word")
    assert(
      host.calls.rpc.some((call) => call.kind === "rpc" && call.method === "debugLog" && String(call.input.message).includes("word click seek")),
      "word click should be logged",
    )

    const minimize = findButton(afterClick, "—")
    assert(minimize, "minimize control missing after click")
    minimize.props.onPress()
    await flush(5)
    const minimized = slot.spec.render(view)
    assert(minimized && minimized.props.w === 256, "minimized overlay should be compact")
    assert(findButton(minimized, "□"), "expand control missing")
    assert(findButton(minimized, "×"), "close control missing in minimized card")

    findButton(minimized, "×").props.onPress()
    await flush(20)
    assertEqual(slot.spec.render(view), null, "overlay not cleared after close")
    for (const resolve of resolves) resolve(false)
  })

  await test("local whisper.cpp dictation records WAV and inserts text", async () => {
    const host = await boot()
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    findRow(tree, "engine").children[0].props.onChange({ value: "whispercpp" })
    await flush(10)

    const dictate = host.calls.pills.find((entry) => entry.spec.id === "dictate").spec
    dictate.run()
    await flush(10)
    assertEqual(host.calls.audio.startCapture.length, 1)
    assertEqual(host.calls.audio.startCapture[0].format, "wav")
    assertEqual(dictate.show().label, "Grabando…")
    dictate.run()
    await flush(15)
    const call = host.calls.rpc.find((entry) => entry.kind === "rpc" && entry.method === "whisperCppTranscribe")
    assert(call, "whisperCppTranscribe called")
    assertEqual(call.input.mime, "audio/wav")
    assertEqual(call.input.audio, Buffer.from("RIFF-fake-wav").toString("base64"))
    assertEqual(host.calls.composer.inserted, "hola desde whispercpp")
    assertEqual(dictate.show().label, "Dictar")
  })

  await test("Nemotron on Desktop uses batch transcription", async () => {
    const host = await boot()
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    findRow(tree, "engine").children[0].props.onChange({ value: "nemotron" })
    await flush(10)
    const dictate = host.calls.pills.find((entry) => entry.spec.id === "dictate").spec
    dictate.run()
    await flush(10)
    dictate.run()
    await flush(15)
    assert(host.calls.rpc.some((entry) => entry.kind === "rpc" && entry.method === "nemotronTranscribe"), "nemotronTranscribe called")
    assert(!host.calls.rpc.some((entry) => entry.method === "nemotronFeed"), "no streaming feed")
    assertEqual(host.calls.composer.inserted, "hola desde nemotron")
  })

  await test("System.Speech dictation parses PowerShell JSON events", async () => {
    const spawnedHandles = []
    const host = await boot({
      onSpawn(handle) {
        spawnedHandles.push(handle)
      },
    })
    const spawnedHandle = () => spawnedHandles[0]
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    findRow(tree, "engine").children[0].props.onChange({ value: "system" })
    await flush(10)

    const dictate = host.calls.pills.find((entry) => entry.spec.id === "dictate").spec
    dictate.run()
    await flush(5)
    assert(spawnedHandle(), "powershell spawned")
    const spawnCall = host.calls.process.find((entry) => entry.kind === "spawn")
    const script = decodeEncodedCommand(spawnCall)
    assert(script.includes("$Culture = ") && script.includes("System.Speech"), "dictation script")
    spawnedHandle().Output.Fire("stdout", '{"type":"ready","locale":"es-ES","requested":"es-ES"}\n')
    assertEqual(dictate.show().label, "Escuchando…")
    spawnedHandle().Output.Fire("stdout", '{"type":"final","text":"hola mundo","confidence":0.9,"locale":"es-ES"}\n')
    assertEqual(host.calls.composer.inserted, "hola mundo")
    spawnedHandle().Output.Fire("stdout", '{"type":"error","code":"NO_RECOGNIZERS","detail":"","available":[]}\n')
    assertEqual(dictate.show().label, "Reintentar dictado")
    assert(host.calls.toasts.some((toast) => toast.variant === "error"), "error toast")
    dictate.run()
    await flush(5)
    assert(spawnedHandle().killed, "old process killed on restart")
    assertEqual(spawnedHandles.length, 2, "new process spawned")
  })

  await test("Windows language pack test and microphone test use host services", async () => {
    const host = await boot()
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    const testButton = findRow(tree, "test").children[0]
    testButton.props.onPress()
    await flush(10)
    assert(host.calls.toasts.some((toast) => toast.variant === "success" && String(toast.description).includes("es-ES")), "diagnose toast")

    const micButton = findRow(tree, "microphone-level").children[0]
    micButton.props.onPress()
    await flush(10)
    assert(host.calls.audio.startCapture.some((call) => call.maxSeconds === 10), "mic level capture")
  })

  await test("non-Windows platforms hide Windows-only engines", async () => {
    const host = await boot({ platform: "macos", rpc: { capabilities: () => ({ platform: "macos", engines: ["nemotron"] }) } })
    const spec = host.calls.settingsPage.spec
    let tree = spec.render(view)
    await flush(10)
    tree = spec.render(view)
    const rows = collectRows(tree).map((row) => row.props.id)
    assert(!rows.includes("winh"), "no winh row")
    assert(!rows.includes("test"), "no Windows speech test section")
    const dictate = host.calls.pills.find((entry) => entry.spec.id === "dictate").spec
    assertEqual(dictate.show().icon, "mic")
  })

  if (failures > 0) {
    console.error(`\n${failures} GUI test(s) failed`)
    process.exit(1)
  }
  console.log("\nAll GUI tests passed")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
