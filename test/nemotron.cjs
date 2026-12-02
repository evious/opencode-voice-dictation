#!/usr/bin/env node
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")
const { tmpdir } = require("node:os")
const ts = require("typescript")

const root = join(__dirname, "..")
const home = join(tmpdir(), `nemotron-test-${process.pid}`)
const modelDir =
  process.platform === "darwin"
    ? join(home, "Library", "Application Support", "opencode-voice-dictation", "nemotron")
    : join(home, ".local", "share", "opencode-voice-dictation", "nemotron")
const modelFile = join(modelDir, "nemotron-3.5-asr-streaming-0.6b-Q5_K_M.gguf")

mkdirSync(modelDir, { recursive: true })
writeFileSync(modelFile, "fake model")
process.env.HOME = home

const fakeModel = {
  backend: "fake-vulkan",
  capabilities: { languages: ["en-US", "es-ES", "pt-BR", "ru-RU", "zh-CN", "fr-FR"] },
  async transcribe(_pcm, options) {
    return { text: "texto de prueba", language: options.language ?? "" }
  },
  createSession() {
    return {
      async stream() {
        return {
          async feed() {
            return { isFinal: false }
          },
          async finalize() {
            return { isFinal: true }
          },
          get text() {
            return { committed: "texto", tentative: " parcial", full: "texto parcial" }
          },
          reset() {},
        }
      },
      dispose() {},
    }
  },
  dispose() {},
}

function loadTs(file, requireFn) {
  const source = readFileSync(file, "utf8")
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const module = { exports: {} }
  new Function("exports", "module", "require", output)(module.exports, module, requireFn)
  return module.exports
}

const mocks = {
  "transcribe-cpp": {
    TranscribeModel: {
      async load() {
        return fakeModel
      },
    },
  },
  "../whispercpp/server.js": {
    detectFfmpeg: async () => ({ available: true, path: "ffmpeg", version: "test", error: "" }),
  },
}

// The language catalog has no imports of its own, so it loads as TypeScript.
mocks["../languages.js"] = loadTs(join(root, "src", "languages.ts"), (name) => require(name))

const { NemotronEngine, listNemotronModels, resolveNemotronLanguage } = loadTs(
  join(root, "src", "nemotron", "server.ts"),
  (name) => {
    if (name in mocks) return mocks[name]
    return require(name)
  },
)

let failures = 0

async function test(name, fn) {
  try {
    await fn()
    console.log(`ok - ${name}`)
  } catch (error) {
    console.error(`FAIL - ${name}: ${error.message}`)
    failures++
  }
}

async function run() {
  await test("Nemotron status finds the installed GGUF", async () => {
    const engine = new NemotronEngine()
    const status = await engine.status("q5_k_m")
    if (!status.installed) throw new Error("model not installed")
    if (!status.runtime) throw new Error("runtime not available")
    if (!status.model.endsWith("Q5_K_M.gguf")) throw new Error(status.model)
    const models = listNemotronModels()
    const q5 = models.find((entry) => entry.model === "q5_k_m")
    if (!q5?.installed) throw new Error("model list missing q5")
    if (q5.size <= 0) throw new Error("model size missing")
    engine.dispose()
  })

  await test("Nemotron streaming returns committed and tentative text", async () => {
    const engine = new NemotronEngine()
    const id = await engine.start({ language: "es", model: "q5_k_m" })
    const pcm = Buffer.alloc(4 * 160).toString("base64")
    const update = await engine.feed(id, pcm)
    if (update.committed !== "texto") throw new Error(update.committed)
    if (update.tentative !== " parcial") throw new Error(update.tentative)
    const final = await engine.stop(id)
    if (final.text !== "texto parcial") throw new Error(final.text)
    engine.dispose()
  })

  await test("Nemotron resolves base codes to locales from the model", () => {
    const supported = ["en-US", "es-ES", "ru-RU", "zh-CN", "fr-FR"]
    if (resolveNemotronLanguage("ru", supported) !== "ru-RU") throw new Error("ru")
    if (resolveNemotronLanguage("zh", supported) !== "zh-CN") throw new Error("zh")
    if (resolveNemotronLanguage("fr-FR", supported) !== "fr-FR") throw new Error("exact")
    if (resolveNemotronLanguage("auto", supported) !== undefined) throw new Error("auto must omit the hint")
    if (resolveNemotronLanguage("", supported) !== undefined) throw new Error("empty must omit the hint")

    let failed = false
    try {
      resolveNemotronLanguage("de", supported)
    } catch {
      failed = true
    }
    if (!failed) throw new Error("unsupported language must throw")
  })

  rmSync(home, { recursive: true, force: true })
  if (failures > 0) process.exit(1)
}

run()
