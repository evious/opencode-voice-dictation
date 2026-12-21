#!/usr/bin/env node
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } = require("node:fs")
const { tmpdir } = require("node:os")
const { join } = require("node:path")
const ts = require("typescript")

const root = join(__dirname, "..")
const source = readFileSync(join(root, "src", "piper", "server.ts"), "utf8")
const output = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText
const piperModule = { exports: {} }
new Function("exports", "module", "require", output)(piperModule.exports, piperModule, require)
const piper = piperModule.exports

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

function assert(condition, message) {
  if (!condition) throw new Error(message || "assertion failed")
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "voice-dictation-piper-test-"))
  process.env.OPENCODE_VOICE_DICTATION_PIPER_DIR = dir

  try {
    await test("catalog marks verified and unverified Spanish voices", () => {
      const verified = piper.PIPER_CATALOG.filter((voice) => voice.verified)
      const unverified = piper.PIPER_CATALOG.filter((voice) => !voice.verified)
      assert(verified.some((voice) => voice.id === "es_ES-davefx-medium"), "missing verified Spanish voice")
      assert(verified.every((voice) => voice.license), "verified voice without license")
      assert(unverified.some((voice) => voice.locale.startsWith("es-")), "missing Spanish warning voices")
    })

    await test("rate maps inversely to Piper length_scale", () => {
      assert(piper.rateToLengthScale(1) === 1, "rate 1")
      assert(piper.rateToLengthScale(2) === 0.5, "rate 2")
      assert(piper.rateToLengthScale(0.5) === 2, "rate 0.5")
      assert(piper.rateToLengthScale(0) === 1, "invalid rate")
    })

    await test("lists catalog voices and custom imported voices", () => {
      const before = piper.listPiperVoices()
      assert(before.length >= 7, "catalog size")
      assert(before.every((voice) => !voice.installed), "fresh dir should not have installed voices")

      const sourceDir = join(dir, "source")
      mkdirSync(sourceDir, { recursive: true })
      const model = join(sourceDir, "mi_voz_premium.onnx")
      writeFileSync(model, Buffer.from("fake-onnx"))
      writeFileSync(`${model}.json`, JSON.stringify({ espeak: { voice: "es" }, audio: { sample_rate: 22050 } }))
      writeFileSync(join(sourceDir, "MODEL_CARD"), "license info")

      const imported = piper.importPiperVoice(model)
      assert(imported.ok && imported.voice === "mi_voz_premium", JSON.stringify(imported))
      assert(existsSync(join(dir, "mi_voz_premium.onnx")), "model not copied")
      assert(existsSync(join(dir, "mi_voz_premium.onnx.json")), "config not copied")
      assert(readFileSync(join(dir, "mi_voz_premium.MODEL_CARD"), "utf8") === "license info", "MODEL_CARD not copied")

      const after = piper.listPiperVoices()
      const custom = after.find((voice) => voice.id === "mi_voz_premium")
      assert(custom && custom.custom && custom.installed, "custom voice missing")
      assert(custom.locale === "es", `locale ${custom.locale}`)
    })

    await test("rejects missing config, invalid JSON and duplicate imports", () => {
      const sourceDir = join(dir, "source")
      const missingConfig = join(sourceDir, "missing_config.onnx")
      writeFileSync(missingConfig, "x")
      const missing = piper.importPiperVoice(missingConfig)
      assert(!missing.ok && /config/.test(missing.error), missing.error)

      const bad = join(sourceDir, "bad_json.onnx")
      writeFileSync(bad, "x")
      writeFileSync(`${bad}.json`, "{bad")
      const invalid = piper.importPiperVoice(bad)
      assert(!invalid.ok && /JSON/.test(invalid.error), invalid.error)

      const duplicate = piper.importPiperVoice(join(sourceDir, "mi_voz_premium.onnx"))
      assert(!duplicate.ok && /already exists/.test(duplicate.error), duplicate.error)
    })

    await test("deleting a managed voice preserves original imported files", () => {
      const deleted = piper.deletePiperVoice("mi_voz_premium")
      assert(deleted.ok, deleted.error)
      assert(!existsSync(join(dir, "mi_voz_premium.onnx")), "managed model remained")
      assert(existsSync(join(dir, "source", "mi_voz_premium.onnx")), "original imported model removed")
      assert(!piper.listPiperVoices().some((voice) => voice.id === "mi_voz_premium"), "voice still listed")
      const bad = piper.deletePiperVoice("../mi_voz_premium")
      assert(!bad.ok, "path-like id should be rejected")
    })

    await test("discovers shared Windows voices from WSL without copying or deleting them", () => {
      const shared = mkdtempSync(join(tmpdir(), "voice-dictation-piper-shared-"))
      try {
        writeFileSync(join(shared, "es_ES-davefx-medium.onnx"), "shared-model")
        writeFileSync(join(shared, "es_ES-davefx-medium.onnx.json"), JSON.stringify({ espeak: { voice: "es" } }))
        process.env.OPENCODE_VOICE_DICTATION_PIPER_EXTRA_DIRS = shared
        const voices = piper.listPiperVoices()
        const sharedVoice = voices.find((voice) => voice.id === "es_ES-davefx-medium")
        assert(sharedVoice && sharedVoice.installed, "shared Windows voice not discovered")
        const removed = piper.deletePiperVoice("es_ES-davefx-medium")
        assert(!removed.ok && /shared from Windows/.test(removed.error), removed.error)
        assert(existsSync(join(shared, "es_ES-davefx-medium.onnx")), "shared voice was deleted")
      } finally {
        delete process.env.OPENCODE_VOICE_DICTATION_PIPER_EXTRA_DIRS
        rmSync(shared, { recursive: true, force: true })
      }
    })

    await test("sync status and sync copies missing voices both directions", () => {
      const peer = mkdtempSync(join(tmpdir(), "voice-dictation-piper-peer-"))
      try {
        writeFileSync(join(peer, "es_ES-davefx-medium.onnx"), "peer-model")
        writeFileSync(join(peer, "es_ES-davefx-medium.onnx.json"), JSON.stringify({ espeak: { voice: "es" } }))
        writeFileSync(join(peer, "es_ES-davefx-medium.MODEL_CARD"), "peer-card")
        writeFileSync(join(dir, "mi_local.onnx"), "local-model")
        writeFileSync(join(dir, "mi_local.onnx.json"), JSON.stringify({ espeak: { voice: "es" } }))
        process.env.OPENCODE_VOICE_DICTATION_PIPER_EXTRA_DIRS = peer
        process.env.OPENCODE_VOICE_DICTATION_PIPER_EXTRA_KIND = "windows"

        const status = piper.piperSyncStatus ? piper.piperSyncStatus() : piper.piperSyncStatus()
        assert(status.available, "sync should be available")
        assert(status.peerKind === "windows", `peerKind ${status.peerKind}`)
        assert(status.localOnly.includes("mi_local"), "localOnly missing mi_local")
        assert(status.peerOnly.includes("es_ES-davefx-medium"), "peerOnly missing davefx")

        const result = piper.syncPiperVoices({ direction: "both" })
        assert(result.ok, result.error)
        assert(result.copiedToPeer.includes("mi_local"), "did not copy to peer")
        assert(result.copiedToLocal.includes("es_ES-davefx-medium"), "did not copy to local")
        assert(existsSync(join(peer, "mi_local.onnx")), "peer missing copied model")
        assert(existsSync(join(dir, "es_ES-davefx-medium.onnx")), "local missing copied model")
        assert(readFileSync(join(dir, "es_ES-davefx-medium.MODEL_CARD"), "utf8") === "peer-card", "MODEL_CARD not copied")
        const after = piper.piperSyncStatus()
        assert(after.localOnly.length === 0 && after.peerOnly.length === 0, "voices still out of sync")

        writeFileSync(join(peer, "mi_local.onnx"), "x")
        const repairStatus = piper.piperSyncStatus()
        assert(repairStatus.localOnly.includes("mi_local"), "partial peer file not detected")
        const repaired = piper.syncPiperVoices({ direction: "toPeer" })
        assert(repaired.ok && repaired.copiedToPeer.includes("mi_local"), "partial file not repaired")
        assert(readFileSync(join(peer, "mi_local.onnx"), "utf8") === "local-model", "peer model not restored")
      } finally {
        delete process.env.OPENCODE_VOICE_DICTATION_PIPER_EXTRA_DIRS
        delete process.env.OPENCODE_VOICE_DICTATION_PIPER_EXTRA_KIND
        rmSync(peer, { recursive: true, force: true })
      }
    })

    await test("status reports missing Piper without installing it", async () => {
      const status = await piper.piperStatus("voice-dictation-missing-python")
      assert(!status.installed, "missing python reported as installed")
      assert(/pip install piper-tts/.test(status.error), `error ${status.error}`)
    })
  } finally {
    delete process.env.OPENCODE_VOICE_DICTATION_PIPER_DIR
    rmSync(dir, { recursive: true, force: true })
  }

  if (failures > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
