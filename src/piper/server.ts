import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, delimiter, dirname, join } from "node:path"

export interface PiperCatalogVoice {
  id: string
  name: string
  locale: string
  gender: string
  quality: string
  size: number
  license: string
  verified: boolean
  sourceUrl: string
  modelCardUrl: string
}

export interface PiperVoice extends PiperCatalogVoice {
  installed: boolean
  custom: boolean
}

export interface PiperStatus {
  installed: boolean
  python: string
  module: string
  version: string
  error: string
}

export interface PiperInstallResult {
  ok: boolean
  voice: string
  error: string
}

export interface PiperImportResult {
  ok: boolean
  voice: string
  error: string
}

export interface PiperDeleteResult {
  ok: boolean
  error: string
}

export interface PiperInstallProgress {
  active: boolean
  voice: string
  received: number
  total: number
  error: string
  message: string
}

const VOICE_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main"
const MODEL_CARD_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main"

function catalogVoice(input: Omit<PiperCatalogVoice, "sourceUrl" | "modelCardUrl"> & { file: string }): PiperCatalogVoice {
  const parts = input.file.split("/")
  const stem = parts[parts.length - 1] || input.id
  return {
    id: input.id,
    name: input.name,
    locale: input.locale,
    gender: input.gender,
    quality: input.quality,
    size: input.size,
    license: input.license,
    verified: input.verified,
    sourceUrl: `${VOICE_BASE}/${input.file}/${stem}.onnx`,
    modelCardUrl: `${MODEL_CARD_BASE}/${input.file}/MODEL_CARD`,
  }
}

/** Pinned Piper catalog. Licenses were checked against Piper's COMMERCIAL_USE.md. */
export const PIPER_CATALOG: readonly PiperCatalogVoice[] = [
  catalogVoice({
    id: "es_ES-davefx-medium",
    name: "Spanish (Spain) — davefx, medium",
    locale: "es-ES",
    gender: "male",
    quality: "medium",
    size: 63_221_984,
    license: "CC0",
    verified: true,
    file: "es/es_ES/davefx/medium/es_ES-davefx-medium",
  }),
  catalogVoice({
    id: "es_ES-sharvard-medium",
    name: "Spanish (Spain) — sharvard, medium",
    locale: "es-ES",
    gender: "male",
    quality: "medium",
    size: 76_753_841,
    license: "CC BY 3.0",
    verified: true,
    file: "es/es_ES/sharvard/medium/es_ES-sharvard-medium",
  }),
  catalogVoice({
    id: "es_ES-carlfm-x_low",
    name: "Spanish (Spain) — carlfm, x_low",
    locale: "es-ES",
    gender: "male",
    quality: "x_low",
    size: 28_130_791,
    license: "Public domain",
    verified: true,
    file: "es/es_ES/carlfm/x_low/es_ES-carlfm-x_low",
  }),
  catalogVoice({
    id: "es_MX-claude-high",
    name: "Spanish (Mexico) — claude, high",
    locale: "es-MX",
    gender: "male",
    quality: "high",
    size: 63_122_309,
    license: "Unverified — base model not documented",
    verified: false,
    file: "es/es_MX/claude/high/es_MX-claude-high",
  }),
  catalogVoice({
    id: "es_MX-ald-medium",
    name: "Spanish (Mexico) — ald, medium",
    locale: "es-MX",
    gender: "female",
    quality: "medium",
    size: 0,
    license: "Unverified — dataset rights unclear",
    verified: false,
    file: "es/es_MX/ald/medium/es_MX-ald-medium",
  }),
  catalogVoice({
    id: "es_AR-daniela-high",
    name: "Spanish (Argentina) — daniela, high",
    locale: "es-AR",
    gender: "female",
    quality: "high",
    size: 0,
    license: "Unverified — fine-tuned from lessac",
    verified: false,
    file: "es/es_AR/daniela/high/es_AR-daniela-high",
  }),
  catalogVoice({
    id: "en_US-lessac-medium",
    name: "English (US) — lessac, medium",
    locale: "en-US",
    gender: "female",
    quality: "medium",
    size: 63_201_294,
    license: "Unverified — lessac training corpus is research-only",
    verified: false,
    file: "en/en_US/lessac/medium/en_US-lessac-medium",
  }),
]

function dataRoot(): string {
  if (process.platform === "win32") {
    return process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
  }
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support")
  return join(homedir(), ".local", "share")
}

export function piperRootDir(): string {
  const override = process.env.OPENCODE_VOICE_DICTATION_PIPER_DIR
  if (override && override.trim()) return override
  return join(dataRoot(), "opencode-voice-dictation", "piper")
}

function isWsl(): boolean {
  if (process.platform !== "linux") return false
  if (process.env.WSL_DISTRO_NAME) return true
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"))
  } catch {
    return false
  }
}

interface VoiceRoot {
  dir: string
  kind: string
}

function localKind(): string {
  if (isWsl()) return "wsl"
  if (process.platform === "win32") return "windows"
  if (process.platform === "darwin") return "macos"
  return "linux"
}

function windowsPiperDirs(): string[] {
  if (!isWsl()) return []
  const users = "/mnt/c/Users"
  if (!existsSync(users)) return []
  const found: string[] = []
  try {
    for (const entry of readdirSync(users, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (["Public", "Default", "Default User", "All Users", "TEMP"].includes(entry.name)) continue
      const dir = join(users, entry.name, "AppData", "Local", "opencode-voice-dictation", "piper")
      if (existsSync(dir)) found.push(dir)
    }
  } catch {}
  return found
}

let wslPeerCache: VoiceRoot[] | undefined

function wslPiperDirs(): VoiceRoot[] {
  if (process.platform !== "win32") return []
  if (wslPeerCache) return wslPeerCache
  const found: VoiceRoot[] = []
  try {
    const listing = spawnSync("wsl.exe", ["-l", "-q"], { windowsHide: true, timeout: 5000 })
    if (!listing.error && listing.stdout) {
      const raw = Buffer.isBuffer(listing.stdout) ? listing.stdout : Buffer.from(String(listing.stdout))
      const text = raw.includes(0) ? raw.toString("utf16le") : raw.toString("utf8")
      const distros = text
        .split(/\r?\n/)
        .map((value) => value.replace(/\0/g, "").trim())
        .filter((value) => value.length > 0)
      for (const distro of distros.slice(0, 4)) {
        const home = spawnSync("wsl.exe", ["-d", distro, "-e", "sh", "-lc", 'printf %s "$HOME"'], {
          windowsHide: true,
          timeout: 5000,
        })
        if (home.error || !home.stdout) continue
        const homeRaw = Buffer.isBuffer(home.stdout) ? home.stdout : Buffer.from(String(home.stdout))
        const homePath = homeRaw.toString("utf8").replace(/\0/g, "").trim()
        if (!homePath.startsWith("/")) continue
        const unc = `\\\\wsl.localhost\\${distro}${homePath.replace(/\//g, "\\")}\\.local\\share\\opencode-voice-dictation\\piper`
        if (existsSync(unc)) found.push({ dir: unc, kind: "wsl" })
      }
    }
  } catch {}
  wslPeerCache = found
  return found
}

function peerRoots(): VoiceRoot[] {
  const roots: VoiceRoot[] = []
  const extra = process.env.OPENCODE_VOICE_DICTATION_PIPER_EXTRA_DIRS
  if (extra) {
    const kind = process.env.OPENCODE_VOICE_DICTATION_PIPER_EXTRA_KIND || (isWsl() ? "windows" : "peer")
    for (const part of extra.split(delimiter)) {
      const value = part.trim()
      if (value) roots.push({ dir: value, kind })
    }
  }
  if (!process.env.OPENCODE_VOICE_DICTATION_PIPER_DIR) {
    for (const dir of windowsPiperDirs()) roots.push({ dir, kind: "windows" })
    for (const root of wslPiperDirs()) roots.push(root)
  }
  const seen = new Set<string>()
  return roots.filter((root) => {
    if (seen.has(root.dir)) return false
    seen.add(root.dir)
    return true
  })
}

function piperRootEntries(): VoiceRoot[] {
  const local = { dir: piperRootDir(), kind: localKind() }
  return [local, ...peerRoots().filter((root) => root.dir !== local.dir)]
}

/** The local data folder plus shared folders (Windows voices from WSL or WSL voices from Windows). */
export function piperSearchDirs(): string[] {
  return piperRootEntries().map((root) => root.dir)
}

function safeId(id: string): string {
  return String(id || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
}

function catalogEntry(id: string): PiperCatalogVoice | undefined {
  return PIPER_CATALOG.find((voice) => voice.id === id)
}

function modelPath(id: string): string {
  return join(piperRootDir(), `${id}.onnx`)
}

function configPath(id: string): string {
  return join(piperRootDir(), `${id}.onnx.json`)
}

function modelCardPath(id: string): string {
  return join(piperRootDir(), `${id}.MODEL_CARD`)
}

function resolveVoiceFiles(id: string): { model: string; config: string; dir: string } | undefined {
  for (const dir of piperSearchDirs()) {
    const model = join(dir, `${id}.onnx`)
    const config = join(dir, `${id}.onnx.json`)
    if (existsSync(model) && existsSync(config)) return { model, config, dir }
  }
  return undefined
}

function installed(id: string): boolean {
  return !!resolveVoiceFiles(id)
}

function parseLocale(id: string, config?: Record<string, unknown>): string {
  const match = /^([a-z]{2,3})_([A-Z]{2})/.exec(id)
  if (match) return `${match[1]}-${match[2]}`
  const espeak = config && typeof config.espeak === "object" ? (config.espeak as Record<string, unknown>) : undefined
  const voice = espeak && typeof espeak.voice === "string" ? espeak.voice : ""
  const base = voice.split(/[-_]/)[0]
  return base ? base.toLowerCase() : "und"
}

function qualityOf(id: string): string {
  const parts = id.split("-")
  return parts.length > 1 ? (parts[parts.length - 1] ?? "custom") : "custom"
}

export function listPiperVoices(): PiperVoice[] {
  const catalog = PIPER_CATALOG.map((voice) => ({
    ...voice,
    installed: installed(voice.id),
    custom: false,
  }))
  const known = new Set(catalog.map((voice) => voice.id))
  const seen = new Set<string>()
  const custom: PiperVoice[] = []
  for (const dir of piperSearchDirs()) {
    if (!existsSync(dir)) continue
    let entries: string[] = []
    try {
      entries = readdirSync(dir)
    } catch {
      entries = []
    }
    for (const name of entries) {
      if (!name.endsWith(".onnx")) continue
      const id = name.slice(0, -".onnx".length)
      const clean = safeId(id)
      if (!clean || clean !== id || known.has(id) || seen.has(id)) continue
      const model = join(dir, name)
      const configFile = join(dir, `${id}.onnx.json`)
      if (!existsSync(configFile)) continue
      seen.add(id)
      let config: Record<string, unknown> | undefined
      try {
        const parsed = JSON.parse(readFileSync(configFile, "utf8"))
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) config = parsed as Record<string, unknown>
      } catch {
        config = undefined
      }
      let size = 0
      try {
        size = statSync(model).size
      } catch {
        size = 0
      }
      custom.push({
        id,
        name: id,
        locale: parseLocale(id, config),
        gender: "custom",
        quality: qualityOf(id),
        size,
        license: "User-provided",
        verified: false,
        sourceUrl: "",
        modelCardUrl: "",
        installed: true,
        custom: true,
      })
    }
  }
  return [...catalog, ...custom]
}

function candidatePythons(configured: string | undefined): string[] {
  const custom = String(configured || "").trim()
  if (custom) return [custom]
  return process.platform === "win32" ? ["python", "py"] : ["python3", "python"]
}

interface RunResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  error: string
}

function runProcess(
  program: string,
  args: string[],
  options: { input?: string; timeout?: number; onOutput?: (chunk: string) => void } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    let child: ChildProcess
    let stdout = ""
    let stderr = ""
    let settled = false
    let timer: NodeJS.Timeout | undefined

    const finish = (result: RunResult) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }

    try {
      child = spawn(program, args, {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      })
    } catch (cause) {
      finish({
        ok: false,
        code: null,
        stdout: "",
        stderr: "",
        error: cause instanceof Error ? cause.message : String(cause),
      })
      return
    }

    const append = (chunk: Buffer | string, stream: "stdout" | "stderr") => {
      const text = chunk.toString()
      if (stream === "stdout") stdout += text
      else stderr += text
      if (options.onOutput) options.onOutput(text)
    }

    child.stdout?.on("data", (chunk) => append(chunk, "stdout"))
    child.stderr?.on("data", (chunk) => append(chunk, "stderr"))
    child.on("error", (cause) => {
      finish({ ok: false, code: null, stdout, stderr, error: cause.message })
    })
    child.on("close", (code) => {
      finish({ ok: code === 0, code, stdout, stderr, error: code === 0 ? "" : stderr.trim() || `exit ${String(code)}` })
    })

    if (options.timeout && options.timeout > 0) {
      timer = setTimeout(() => {
        try {
          child.kill()
        } catch {}
        finish({ ok: false, code: null, stdout, stderr, error: "timed out" })
      }, options.timeout * 1000)
    }

    if (options.input !== undefined) {
      try {
        child.stdin?.end(options.input)
      } catch {}
    } else {
      try {
        child.stdin?.end()
      } catch {}
    }
  })
}

let cachedPiperStatus: { key: string; at: number; status: PiperStatus } | undefined

const PIPER_WORKER_SCRIPT = [
  "import base64, io, json, sys, wave",
  "voices = {}",
  "def send(obj):",
  "    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\\n')",
  "    sys.stdout.flush()",
  "def load_types(module_name):",
  "    names = []",
  "    if module_name:",
  "        names.append(module_name)",
  "    for name in ('piper_tts', 'piper'):",
  "        if name not in names:",
  "            names.append(name)",
  "    last_error = None",
  "    for name in names:",
  "        try:",
  "            mod = __import__(name, fromlist=['PiperVoice', 'SynthesisConfig'])",
  "            return getattr(mod, 'PiperVoice'), getattr(mod, 'SynthesisConfig', None)",
  "        except Exception as exc:",
  "            last_error = exc",
  "    raise RuntimeError(str(last_error) if last_error else 'Piper Python module is not installed.')",
  "for raw in sys.stdin:",
  "    raw = raw.strip()",
  "    if not raw:",
  "        continue",
  "    request_id = None",
  "    try:",
  "        request = json.loads(raw)",
  "        request_id = request.get('id')",
  "        PiperVoice, SynthesisConfig = load_types(request.get('module') or '')",
  "        model_path = request.get('model') or ''",
  "        config_path = request.get('config') or ''",
  "        key = model_path + '\\0' + config_path",
  "        if key not in voices:",
  "            if len(voices) >= 2:",
  "                voices.clear()",
  "            voices[key] = PiperVoice.load(model_path, config_path=config_path)",
  "        voice = voices[key]",
  "        length_scale = float(request.get('lengthScale') or 1.0)",
  "        sentence_silence = float(request.get('sentenceSilence') or 0.05)",
  "        buffer = io.BytesIO()",
  "        with wave.open(buffer, 'wb') as wav_file:",
  "            syn_config = None",
  "            if SynthesisConfig is not None:",
  "                try:",
  "                    syn_config = SynthesisConfig(length_scale=length_scale, sentence_silence=sentence_silence)",
  "                except TypeError:",
  "                    syn_config = SynthesisConfig(length_scale=length_scale)",
  "            try:",
  "                voice.synthesize_wav(request.get('text') or '', wav_file, syn_config)",
  "            except TypeError:",
  "                voice.synthesize_wav(request.get('text') or '', wav_file)",
  "        send({'id': request_id, 'ok': True, 'audio': base64.b64encode(buffer.getvalue()).decode('ascii')})",
  "    except Exception as exc:",
  "        send({'id': request_id, 'ok': False, 'error': str(exc)})",
].join("\n")

interface PiperWorkerPending {
  resolve: (value: string) => void
  reject: (cause: Error) => void
  timer: NodeJS.Timeout
}

interface PiperWorker {
  child: ChildProcess
  pending: Map<number, PiperWorkerPending>
  nextId: number
  buffer: string
}

const piperWorkers = new Map<string, PiperWorker>()

function piperWorkerKey(python: string, module: string): string {
  return `${python}\0${module}`
}

function rejectPiperWorker(worker: PiperWorker, message: string): void {
  for (const pending of worker.pending.values()) {
    clearTimeout(pending.timer)
    pending.reject(new Error(message))
  }
  worker.pending.clear()
}

function disposePiperWorker(key: string): void {
  const worker = piperWorkers.get(key)
  if (!worker) return
  piperWorkers.delete(key)
  rejectPiperWorker(worker, "Piper worker stopped.")
  try {
    worker.child.kill()
  } catch {}
}

export function disposePiperWorkers(): void {
  for (const key of [...piperWorkers.keys()]) disposePiperWorker(key)
}

function getPiperWorker(python: string, module: string): PiperWorker | undefined {
  const key = piperWorkerKey(python, module)
  const existing = piperWorkers.get(key)
  if (existing && existing.child.exitCode === null && !existing.child.killed) return existing
  if (existing) piperWorkers.delete(key)
  let child: ChildProcess
  try {
    child = spawn(python, ["-c", PIPER_WORKER_SCRIPT], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" },
    })
  } catch {
    return undefined
  }
  const worker: PiperWorker = { child, pending: new Map(), nextId: 1, buffer: "" }
  piperWorkers.set(key, worker)
  child.stdout?.on("data", (chunk: Buffer | string) => {
    worker.buffer += chunk.toString()
    while (true) {
      const newline = worker.buffer.indexOf("\n")
      if (newline < 0) break
      const line = worker.buffer.slice(0, newline).trim()
      worker.buffer = worker.buffer.slice(newline + 1)
      if (!line) continue
      let message: { id?: number; ok?: boolean; audio?: string; error?: string }
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      const pending = typeof message.id === "number" ? worker.pending.get(message.id) : undefined
      if (!pending) continue
      worker.pending.delete(message.id as number)
      clearTimeout(pending.timer)
      if (message.ok && typeof message.audio === "string" && message.audio.length > 0) {
        pending.resolve(message.audio)
      } else {
        pending.reject(new Error(concisePiperError(message.error || "Piper failed to synthesize speech.", "Piper failed to synthesize speech.")))
      }
    }
  })
  child.stderr?.on("data", () => {})
  child.on("error", (cause) => {
    rejectPiperWorker(worker, cause.message)
    if (piperWorkers.get(key) === worker) piperWorkers.delete(key)
  })
  child.on("exit", (code) => {
    rejectPiperWorker(worker, `Piper worker exited (${code === null ? "signal" : String(code)}).`)
    if (piperWorkers.get(key) === worker) piperWorkers.delete(key)
  })
  return worker
}

function piperWorkerRequest(worker: PiperWorker, payload: Record<string, unknown>, timeoutSec: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = worker.nextId++
    const timer = setTimeout(() => {
      worker.pending.delete(id)
      reject(new Error("Piper timed out."))
    }, timeoutSec * 1000)
    worker.pending.set(id, { resolve, reject, timer })
    try {
      worker.child.stdin?.write(`${JSON.stringify({ id, ...payload })}\n`)
    } catch (cause) {
      worker.pending.delete(id)
      clearTimeout(timer)
      reject(cause instanceof Error ? cause : new Error(String(cause)))
    }
  })
}

const piperAudioCache = new Map<string, string>()
let piperAudioCacheChars = 0
const PIPER_AUDIO_CACHE_MAX_CHARS = 24_000_000

function getCachedPiperAudio(key: string): string | undefined {
  const value = piperAudioCache.get(key)
  if (value === undefined) return undefined
  piperAudioCache.delete(key)
  piperAudioCache.set(key, value)
  return value
}

function cachePiperAudio(key: string, value: string): void {
  if (!value) return
  const previous = piperAudioCache.get(key)
  if (previous !== undefined) {
    piperAudioCacheChars -= previous.length
    piperAudioCache.delete(key)
  }
  piperAudioCache.set(key, value)
  piperAudioCacheChars += value.length
  while (piperAudioCacheChars > PIPER_AUDIO_CACHE_MAX_CHARS && piperAudioCache.size > 1) {
    const oldest = piperAudioCache.entries().next().value as [string, string] | undefined
    if (!oldest) break
    piperAudioCache.delete(oldest[0])
    piperAudioCacheChars -= oldest[1].length
  }
}

export async function piperStatus(configuredPython?: string): Promise<PiperStatus> {
  const pythons = candidatePythons(configuredPython)
  const cacheKey = pythons.join("\0")
  if (
    cachedPiperStatus &&
    cachedPiperStatus.key === cacheKey &&
    cachedPiperStatus.status.installed &&
    Date.now() - cachedPiperStatus.at < 60_000
  ) {
    return { ...cachedPiperStatus.status }
  }
  for (const python of pythons) {
    for (const moduleName of ["piper_tts", "piper"]) {
      const result = await runProcess(python, ["-m", moduleName, "--help"], { timeout: 15 })
      if (result.ok) {
        let version = ""
        const versionResult = await runProcess(python, ["-m", moduleName, "--version"], { timeout: 15 })
        if (versionResult.ok) {
          version = (versionResult.stdout || versionResult.stderr).trim().split(/\r?\n/)[0] || ""
        }
        const status = { installed: true, python, module: moduleName, version, error: "" }
        cachedPiperStatus = { key: cacheKey, at: Date.now(), status }
        return { ...status }
      }
    }
  }
  cachedPiperStatus = undefined
  return {
    installed: false,
    python: pythons[0] || "python",
    module: "",
    version: "",
    error: "Piper is not installed. Run: pip install piper-tts",
  }
}
let progress: PiperInstallProgress = {
  active: false,
  voice: "",
  received: 0,
  total: 0,
  error: "",
  message: "",
}
let installChild: ChildProcess | undefined

export function piperInstallProgress(): PiperInstallProgress {
  return { ...progress }
}

function removeTemporaryDownloads(): void {
  const dir = piperRootDir()
  if (!existsSync(dir)) return
  try {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".piper-download-")) {
        rmSync(join(dir, name), { recursive: true, force: true })
      }
    }
  } catch {}
}

function temporaryBytes(): number {
  const dir = piperRootDir()
  let total = 0
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(".piper-download-")) continue
      const folder = join(dir, name)
      try {
        for (const file of readdirSync(folder)) {
          try {
            total += statSync(join(folder, file)).size
          } catch {}
        }
      } catch {}
    }
  } catch {}
  return total
}

export function cancelPiperInstall(): { ok: boolean } {
  if (installChild) {
    try {
      installChild.kill()
    } catch {}
    installChild = undefined
  }
  progress = { active: false, voice: progress.voice, received: 0, total: progress.total, error: "", message: "cancelled" }
  removeTemporaryDownloads()
  return { ok: true }
}

function downloadModuleFor(moduleName: string): string {
  return moduleName === "piper_tts" ? "piper_tts.download_voices" : "piper.download_voices"
}

export async function installPiperVoice(voiceId: string, configuredPython?: string): Promise<PiperInstallResult> {
  const id = safeId(voiceId)
  const entry = catalogEntry(id)
  if (!entry) return { ok: false, voice: id, error: `Unknown Piper voice: ${voiceId}` }
  if (progress.active) return { ok: false, voice: id, error: "Another Piper voice download is already running." }

  const status = await piperStatus(configuredPython)
  if (!status.installed) return { ok: false, voice: id, error: status.error }

  const dir = piperRootDir()
  mkdirSync(dir, { recursive: true })
  const downloadModule = downloadModuleFor(status.module)
  progress = { active: true, voice: id, received: 0, total: entry.size, error: "", message: "" }

  let stderr = ""
  const child = spawn(
    status.python,
    ["-m", downloadModule, id, "--data-dir", dir],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  )
  installChild = child

  const poll = setInterval(() => {
    if (!progress.active) return
    const received = temporaryBytes()
    if (received > 0) progress.received = received
  }, 400)

  const result = await new Promise<RunResult>((resolve) => {
    let settled = false
    let cancelled = false
    const finish = (value: RunResult) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString().trim()
      if (text) progress.message = text.split(/\r?\n/).slice(-1)[0] || ""
    })
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString()
      stderr += text
      const trimmed = text.trim()
      if (trimmed) progress.message = trimmed.split(/\r?\n/).slice(-1)[0] || ""
    })
    child.on("error", (cause) => {
      cancelled = !installChild
      finish({ ok: false, code: null, stdout: "", stderr, error: cause.message })
    })
    child.on("close", (code) => {
      if (installChild !== child) cancelled = true
      finish({ ok: !cancelled && code === 0, code, stdout: "", stderr, error: cancelled ? "cancelled" : code === 0 ? "" : stderr.trim() || `exit ${String(code)}` })
    })
  })

  clearInterval(poll)
  if (installChild === child) installChild = undefined

  const resultId = id
  if (!result.ok) {
    progress = { active: false, voice: id, received: 0, total: entry.size, error: result.error, message: "" }
    removeTemporaryDownloads()
    return { ok: false, voice: id, error: result.error }
  }

  try {
    const card = await fetch(entry.modelCardUrl)
    if (card.ok) writeFileSync(modelCardPath(resultId), await card.text(), "utf8")
  } catch {
    // MODEL_CARD is a license reminder, not required to synthesize.
  }

  if (!installed(resultId)) {
    const error = "Piper finished but the voice files were not found."
    progress = { active: false, voice: id, received: 0, total: entry.size, error, message: "" }
    return { ok: false, voice: id, error }
  }

  progress = { active: false, voice: id, received: entry.size, total: entry.size, error: "", message: "" }
  return { ok: true, voice: id, error: "" }
}

function normalizeSelectedPath(path: string): string {
  const value = String(path || "").trim()
  if (!value) return value
  if (isWsl()) {
    const drive = /^([A-Za-z]):[\\/](.*)$/.exec(value)
    if (drive) return `/mnt/${(drive[1] || "").toLowerCase()}/${(drive[2] || "").replace(/\\/g, "/")}`
  }
  return value
}

export function importPiperVoice(inputPath: string): PiperImportResult {
  const resolved = normalizeSelectedPath(inputPath)
  if (!resolved) return { ok: false, voice: "", error: "No voice file was selected." }
  if (!resolved.toLowerCase().endsWith(".onnx")) {
    return { ok: false, voice: "", error: "Select a Piper .onnx voice model." }
  }
  if (!existsSync(resolved)) return { ok: false, voice: "", error: "The selected voice file does not exist." }

  const sourceConfig = `${resolved}.json`
  if (!existsSync(sourceConfig)) {
    return { ok: false, voice: "", error: "The .onnx.json config file was not found next to the model." }
  }

  let config: Record<string, unknown>
  try {
    const parsed = JSON.parse(readFileSync(sourceConfig, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object")
    config = parsed as Record<string, unknown>
  } catch {
    return { ok: false, voice: "", error: "The voice .onnx.json config is not valid JSON." }
  }

  const rawId = basename(resolved).replace(/\.onnx$/i, "")
  const id = safeId(rawId)
  if (!id) return { ok: false, voice: "", error: "Could not derive a voice name from the file." }
  if (installed(id)) return { ok: false, voice: id, error: "A voice with this name already exists. Delete it first." }

  try {
    mkdirSync(piperRootDir(), { recursive: true })
    copyFileSync(resolved, modelPath(id))
    copyFileSync(sourceConfig, configPath(id))
    for (const candidate of [
      join(dirname(resolved), "MODEL_CARD"),
      join(dirname(resolved), `${rawId}.MODEL_CARD`),
    ]) {
      if (existsSync(candidate)) {
        copyFileSync(candidate, modelCardPath(id))
        break
      }
    }
  } catch (cause) {
    rmSync(modelPath(id), { force: true })
    rmSync(configPath(id), { force: true })
    rmSync(modelCardPath(id), { force: true })
    return { ok: false, voice: id, error: cause instanceof Error ? cause.message : String(cause) }
  }

  return { ok: true, voice: id, error: "" }
}

export function deletePiperVoice(voiceId: string): PiperDeleteResult {
  const id = safeId(voiceId)
  if (!id || id !== String(voiceId || "").trim()) return { ok: false, error: "Invalid voice id." }
  if (progress.active && progress.voice === id) cancelPiperInstall()
  const local = existsSync(modelPath(id)) || existsSync(configPath(id))
  if (!local) {
    const shared = resolveVoiceFiles(id)
    if (shared && shared.dir !== piperRootDir()) {
      return { ok: false, error: "This voice is shared from Windows and cannot be deleted from WSL." }
    }
  }
  try {
    rmSync(modelPath(id), { force: true })
    rmSync(configPath(id), { force: true })
    rmSync(modelCardPath(id), { force: true })
    return { ok: true, error: "" }
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
}

function installedIdsIn(dir: string): string[] {
  if (!existsSync(dir)) return []
  const ids = new Set<string>()
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".onnx")) continue
      const id = name.slice(0, -".onnx".length)
      if (!id || safeId(id) !== id) continue
      if (!existsSync(join(dir, `${id}.onnx.json`))) continue
      ids.add(id)
    }
  } catch {}
  return [...ids].sort()
}

export interface PiperSyncStatus {
  available: boolean
  localKind: string
  peerKind: string
  localCount: number
  peerCount: number
  localOnly: string[]
  peerOnly: string[]
  localDir: string
  peerDir: string
}

export function piperSyncStatus(): PiperSyncStatus {
  const local = { dir: piperRootDir(), kind: localKind() }
  const peer = peerRoots()[0]
  if (!peer) {
    return {
      available: false,
      localKind: local.kind,
      peerKind: "",
      localCount: 0,
      peerCount: 0,
      localOnly: [],
      peerOnly: [],
      localDir: local.dir,
      peerDir: "",
    }
  }
  const localIds = installedIdsIn(local.dir)
  const peerIds = installedIdsIn(peer.dir)
  const ids = [...new Set([...localIds, ...peerIds])].sort()
  const localOnly: string[] = []
  const peerOnly: string[] = []
  for (const id of ids) {
    const direction = syncDirectionFor(id, local.dir, peer.dir)
    if (direction === "toPeer") localOnly.push(id)
    else if (direction === "toLocal") peerOnly.push(id)
  }
  return {
    available: true,
    localKind: local.kind,
    peerKind: peer.kind,
    localCount: localIds.length,
    peerCount: peerIds.length,
    localOnly,
    peerOnly,
    localDir: local.dir,
    peerDir: peer.dir,
  }
}

function fileSizeOrMissing(path: string): number {
  try {
    const info = statSync(path)
    return info.isFile() ? info.size : -1
  } catch {
    return -1
  }
}

/** Which side should be copied to repair missing or incomplete files. */
function syncDirectionFor(id: string, localDir: string, peerDir: string): "toPeer" | "toLocal" | null {
  const files = [`${id}.onnx`, `${id}.onnx.json`, `${id}.MODEL_CARD`]
  let toPeer = false
  let toLocal = false
  for (const file of files) {
    const localSize = fileSizeOrMissing(join(localDir, file))
    const peerSize = fileSizeOrMissing(join(peerDir, file))
    if (file.endsWith(".MODEL_CARD")) {
      if (localSize >= 0 && peerSize < 0) toPeer = true
      if (peerSize >= 0 && localSize < 0) toLocal = true
      continue
    }
    if (localSize >= 0 && peerSize < 0) toPeer = true
    else if (peerSize >= 0 && localSize < 0) toLocal = true
    else if (localSize >= 0 && peerSize >= 0 && localSize !== peerSize) {
      if (localSize > peerSize) toPeer = true
      else toLocal = true
    }
  }
  if (toPeer && !toLocal) return "toPeer"
  if (toLocal && !toPeer) return "toLocal"
  return null
}

export interface PiperSyncResult {
  ok: boolean
  copiedToLocal: string[]
  copiedToPeer: string[]
  error: string
}

function copyVoiceFiles(id: string, fromDir: string, toDir: string): void {
  mkdirSync(toDir, { recursive: true })
  copyFileSync(join(fromDir, `${id}.onnx`), join(toDir, `${id}.onnx`))
  copyFileSync(join(fromDir, `${id}.onnx.json`), join(toDir, `${id}.onnx.json`))
  const card = join(fromDir, `${id}.MODEL_CARD`)
  if (existsSync(card)) copyFileSync(card, join(toDir, `${id}.MODEL_CARD`))
}

export function syncPiperVoices(input?: { direction?: string }): PiperSyncResult {
  const status = piperSyncStatus()
  if (!status.available) {
    return {
      ok: false,
      copiedToLocal: [],
      copiedToPeer: [],
      error: "No shared Windows/WSL Piper voice folder was detected.",
    }
  }
  const direction = input?.direction || "both"
  const local = status.localDir
  const peer = status.peerDir
  const copiedToLocal: string[] = []
  const copiedToPeer: string[] = []
  try {
    if (direction === "both" || direction === "toLocal") {
      for (const id of status.peerOnly) {
        copyVoiceFiles(id, peer, local)
        copiedToLocal.push(id)
      }
    }
    if (direction === "both" || direction === "toPeer") {
      for (const id of status.localOnly) {
        copyVoiceFiles(id, local, peer)
        copiedToPeer.push(id)
      }
    }
    return { ok: true, copiedToLocal, copiedToPeer, error: "" }
  } catch (cause) {
    return {
      ok: false,
      copiedToLocal,
      copiedToPeer,
      error: cause instanceof Error ? cause.message : String(cause),
    }
  }
}

/** Piper uses length_scale where higher is slower; speech.rate is the inverse. */
export function rateToLengthScale(rate: number): number {
  const value = Number.isFinite(rate) && rate > 0 ? rate : 1
  return Math.max(0.5, Math.min(2, Math.round((1 / value) * 10000) / 10000))
}

function concisePiperError(value: unknown, fallback: string): string {
  const text = String(value || "").replace(/\x1b\[[0-9;]*m/g, "")
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const last = lines[lines.length - 1] || fallback
  return last.slice(0, 500)
}

async function synthesizePiperProcess(
  status: PiperStatus,
  files: { model: string; config: string },
  text: string,
  lengthScale: number,
): Promise<string> {
  const out = join(tmpdir(), `opencode-piper-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`)
  const args = [
    "-m",
    status.module,
    "-m",
    files.model,
    "-c",
    files.config,
    "-f",
    out,
    "--length-scale",
    String(lengthScale),
    "--sentence-silence",
    "0.05",
  ]
  const result = await runProcess(status.python, args, { input: `${text}\n`, timeout: 180 })
  try {
    if (!result.ok) {
      throw new Error(concisePiperError(result.error || result.stderr, "Piper failed to synthesize speech."))
    }
    if (!existsSync(out)) throw new Error("Piper produced no audio.")
    return readFileSync(out).toString("base64")
  } finally {
    rmSync(out, { force: true })
  }
}

export async function synthesizePiper(input: {
  text: string
  voice: string
  rate: number
  python?: string
}): Promise<string> {
  const id = safeId(input.voice)
  const files = id ? resolveVoiceFiles(id) : undefined
  if (!id || !files) throw new Error(`Piper voice is not installed: ${input.voice}`)
  const status = await piperStatus(input.python)
  if (!status.installed) throw new Error(status.error)

  const text = String(input.text || "").replace(/\s*\n+\s*/g, " ").trim()
  if (!text) throw new Error("No text to read.")
  const lengthScale = rateToLengthScale(input.rate)
  const cacheKey = `${files.model}\0${lengthScale}\0${text}`
  const cached = getCachedPiperAudio(cacheKey)
  if (cached) return cached

  const worker = getPiperWorker(status.python, status.module)
  if (worker) {
    try {
      const audio = await piperWorkerRequest(
        worker,
        {
          text,
          module: status.module,
          model: files.model,
          config: files.config,
          lengthScale,
          sentenceSilence: 0.05,
        },
        180,
      )
      cachePiperAudio(cacheKey, audio)
      return audio
    } catch (cause) {
      if (worker.child.exitCode === null && !worker.child.killed) throw cause
    }
  }

  const audio = await synthesizePiperProcess(status, files, text, lengthScale)
  cachePiperAudio(cacheKey, audio)
  return audio
}
