const { decode } = require("./base64")
const { errorMessage } = require("./errors")
const { cleanForSpeech, chunkForSpeech, streamChunks, sentenceChunks } = require("./speech-text")
const { firstVoiceForLanguage, matchesLanguage, resolveVoiceLanguage } = require("./voice-language")
const { baseLanguage } = require("./languages")

/**
 * Read-aloud controller over the host Audio service.
 *
 * Edge voices come from the server RPC as base64 MP3 and play through
 * `Audio.PlayBytesAsync` (with Pause/Resume/Stop). System voices use
 * `Audio.SpeakAsync`, which has no real pause, like the old SAPI path.
 */
function createSpeaker(deps) {
  const { audio, toast, server, sessions, timeline, stores, t, appLocale, changed, rpc, debug } = deps
  const speechStore = stores.speech
  const ttsStore = stores.tts
  const piperStore = stores.piper

  let voicesList = []
  let errorText = ""
  let backendName = "none"
  let speakingFlag = false
  let pausedFlag = false
  let generation = 0
  let lastText = ""
  let lastCleaned = ""
  let transcript = null
  let lastRestart = { offset: -1, at: 0 }
  let readingTarget = { sessionId: "", messageId: "" }
  let wordTimer
  let wordTick
  let wordStartedAt = 0
  let wordElapsedBase = 0
  let wordPaused = false
  let activeAudioPromise = null
  const log = (message) => {
    try {
      if (debug) debug("speaker: " + message)
    } catch {}
  }
  const fire = () => {
    try {
      changed.Fire()
    } catch (cause) {
      log(`changed.Fire ERROR ${cause instanceof Error ? cause.stack || cause.message : String(cause)}`)
    }
  }
  let progressState = {
    active: false,
    text: "",
    previous: "",
    next: "",
    index: 0,
    total: 0,
    blocks: [],
    blockStarts: [],
    fullText: "",
    words: [],
    wordStart: null,
    wordEnd: null,
    pending: false,
    sessionId: "",
    messageId: "",
  }
  const edgeAudioCache = new Map()
  let edgeAudioCacheChars = 0
  const EDGE_AUDIO_CACHE_MAX_CHARS = 16_000_000
  const getCachedEdgeAudio = (key) => {
    const value = edgeAudioCache.get(key)
    if (value === undefined) return undefined
    edgeAudioCache.delete(key)
    edgeAudioCache.set(key, value)
    return value
  }
  const cacheEdgeAudio = (key, value) => {
    if (typeof value !== "string" || value.length === 0) return
    const previous = edgeAudioCache.get(key)
    if (previous !== undefined) {
      edgeAudioCacheChars -= previous.length
      edgeAudioCache.delete(key)
    }
    edgeAudioCache.set(key, value)
    edgeAudioCacheChars += value.length
    while (edgeAudioCacheChars > EDGE_AUDIO_CACHE_MAX_CHARS && edgeAudioCache.size > 1) {
      const oldest = edgeAudioCache.entries().next().value
      if (!oldest) break
      edgeAudioCache.delete(oldest[0])
      edgeAudioCacheChars -= oldest[1].length
    }
  }
  const edgePending = new Map()

  const piperAudioCache = new Map()
  let piperAudioCacheChars = 0
  const PIPER_AUDIO_CACHE_MAX_CHARS = 16_000_000
  const getCachedPiperAudio = (key) => {
    const value = piperAudioCache.get(key)
    if (value === undefined) return undefined
    piperAudioCache.delete(key)
    piperAudioCache.set(key, value)
    return value
  }
  const cachePiperAudio = (key, value) => {
    if (typeof value !== "string" || value.length === 0) return
    const previous = piperAudioCache.get(key)
    if (previous !== undefined) {
      piperAudioCacheChars -= previous.length
      piperAudioCache.delete(key)
    }
    piperAudioCache.set(key, value)
    piperAudioCacheChars += value.length
    while (piperAudioCacheChars > PIPER_AUDIO_CACHE_MAX_CHARS && piperAudioCache.size > 1) {
      const oldest = piperAudioCache.entries().next().value
      if (!oldest) break
      piperAudioCache.delete(oldest[0])
      piperAudioCacheChars -= oldest[1].length
    }
  }

  const engine = () => {
    const value = ttsStore.get().engine
    if (value === "edge" || value === "piper") return value
    return "system"
  }
  const voice = () => (engine() === "piper" ? piperStore.get().voice || "" : ttsStore.get().voice || "")
  const speech = () => speechStore.get()

  const setConfig = (input) => {
    const current = ttsStore.get()
    const patch = {}
    if (input.engine === "edge" || input.engine === "system" || input.engine === "piper") {
      if (current.engine !== input.engine) patch.engine = input.engine
    }
    if (input.voice !== undefined && input.engine !== "piper" && current.engine !== "piper" && current.voice !== input.voice) {
      patch.voice = input.voice
    }
    if (Object.keys(patch).length > 0) ttsStore.patch(patch)
  }

  const refreshVoices = async () => {
    if (engine() === "edge") {
      try {
        const list = await rpc("edgeVoices", {})
        const mapped = Array.isArray(list)
          ? list.map((item) => ({ id: item.id, label: item.label, locale: item.locale }))
          : []
        if (mapped.length > 0) {
          voicesList = mapped
          errorText = ""
        } else {
          errorText = t("speech.edge.error")
        }
      } catch (cause) {
        errorText = errorMessage(cause, t("speech.edge.error"))
      }
      backendName = "edge"
      fire()
      return
    }

    if (engine() === "piper") {
      const previous = voicesList
      errorText = ""
      try {
        const list = await rpc("piperVoices", {})
        if (Array.isArray(list)) {
          voicesList = list
            .filter((item) => item && item.installed)
            .map((item) => ({
              id: item.id,
              label: `${item.name || item.id} — ${item.locale || ""}`.trim(),
              locale: item.locale || "",
              custom: !!item.custom,
            }))
        } else if (previous.length === 0) {
          voicesList = []
        }
      } catch (cause) {
        if (previous.length === 0) voicesList = []
        errorText = errorMessage(cause, t("speech.piper.error"))
      }
      backendName = "piper"
      fire()
      return
    }

    errorText = ""
    try {
      const list = await audio.VoicesAsync()
      voicesList = (list || []).map((item) => ({
        id: item.id,
        label: `${item.name} — ${item.locale}`,
        locale: item.locale,
      }))
    } catch {
      voicesList = []
    }
    backendName = voicesList.length > 0 ? "system" : "none"
    fire()
  }

  const applyVoiceLanguage = async (language) => {
    if (engine() !== "edge" && engine() !== "piper") return
    if (voicesList.length === 0) await refreshVoices()
    const currentId = voice()
    const current = voicesList.find((item) => item.id === currentId)
    if (current && matchesLanguage(current.locale, language)) return
    const picked = firstVoiceForLanguage(voicesList, language)
    if (!picked || picked.id === currentId) return
    if (engine() === "piper") piperStore.patch({ voice: picked.id })
    else ttsStore.patch({ voice: picked.id })
    fire()
  }

  const clearWordInterval = () => {
    try {
      if (wordTimer && typeof clearInterval === "function") clearInterval(wordTimer)
    } catch (cause) {
      log(`clearInterval ERROR ${cause instanceof Error ? cause.message : String(cause)}`)
    }
    wordTimer = undefined
  }

  const stopWordTimer = () => {
    clearWordInterval()
    wordTick = undefined
    wordPaused = false
    wordElapsedBase = 0
  }

  const pauseWordTimer = () => {
    if (!wordTimer || wordPaused) return
    wordElapsedBase += Date.now() - wordStartedAt
    wordPaused = true
    clearWordInterval()
  }

  const resumeWordTimer = () => {
    if (!wordPaused || !wordTick) return
    wordStartedAt = Date.now()
    wordPaused = false
    try {
      if (typeof setInterval === "function") wordTimer = setInterval(wordTick, 90)
    } catch {}
  }

  const wavDurationMs = (bytes) => {
    try {
      if (!bytes || bytes.length < 44) return 0
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
      if (riff !== "RIFF") return 0
      let offset = 12
      while (offset + 8 <= bytes.length) {
        const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
        const size = view.getUint32(offset + 4, true)
        if (id === "fmt " && offset + 24 <= bytes.length) {
          const channels = view.getUint16(offset + 10, true)
          const sampleRate = view.getUint32(offset + 12, true)
          const bits = view.getUint16(offset + 22, true)
          let dataOffset = offset + 8 + size + (size % 2)
          while (dataOffset + 8 <= bytes.length) {
            const dataId = String.fromCharCode(bytes[dataOffset], bytes[dataOffset + 1], bytes[dataOffset + 2], bytes[dataOffset + 3])
            const dataSize = view.getUint32(dataOffset + 4, true)
            if (dataId === "data" && sampleRate > 0 && channels > 0 && bits > 0) {
              return (dataSize / (sampleRate * channels * (bits / 8))) * 1000
            }
            dataOffset += 8 + dataSize + (dataSize % 2)
          }
        }
        offset += 8 + size + (size % 2)
      }
    } catch {}
    return 0
  }

  const startWordTimer = (blockText, baseOffset, durationMs) => {
    stopWordTimer()
    const words = []
    const matcher = /\S+/g
    let match
    while ((match = matcher.exec(blockText))) {
      words.push({ start: match.index, end: match.index + match[0].length })
    }
    if (words.length === 0) return
    const totalChars = Math.max(1, blockText.length)
    const totalMs = Math.max(250, Number.isFinite(durationMs) && durationMs > 0 ? durationMs : totalChars * 65)
    wordStartedAt = Date.now()
    wordElapsedBase = 0
    wordPaused = false
    const tick = () => {
      const elapsed = wordElapsedBase + (wordPaused ? 0 : Date.now() - wordStartedAt)
      const charPos = Math.min(totalChars, (elapsed / totalMs) * totalChars)
      let word = words[words.length - 1]
      for (const candidate of words) {
        if (charPos <= candidate.end) {
          word = candidate
          break
        }
      }
      const nextStart = baseOffset + word.start
      const nextEnd = baseOffset + word.end
      if (progressState.wordStart === nextStart && progressState.wordEnd === nextEnd) return
      progressState = { ...progressState, wordStart: nextStart, wordEnd: nextEnd }
      fire()
    }
    wordTick = tick
    try {
      tick()
      if (typeof setInterval === "function") wordTimer = setInterval(tick, 90)
    } catch (cause) {
      log(`setInterval ERROR ${cause instanceof Error ? cause.message : String(cause)}`)
      wordTimer = undefined
    }
  }

  const blockStartsFor = (fullText, blocks, initialCursor = 0) => {
    const starts = []
    let cursor = initialCursor
    for (const block of blocks) {
      let index = fullText.indexOf(block, cursor)
      if (index < 0) index = Math.min(cursor, Math.max(0, fullText.length - 1))
      starts.push(index)
      cursor = index + block.length
    }
    return starts
  }

  const displayIndexFor = (starts, offset) => {
    if (!Array.isArray(starts) || starts.length === 0) return 0
    let found = 0
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= offset) found = i
      else break
    }
    return found
  }

  const displayBlocksFor = (fullText, mode) => {
    if (mode === "edge") return sentenceChunks(fullText, 320)
    if (mode === "piper") return streamChunks(fullText, 160, 320)
    return chunkForSpeech(fullText)
  }

  const tokenizeWords = (text) => {
    const words = []
    const matcher = /\S+/g
    let match
    while ((match = matcher.exec(text))) {
      words.push({ start: match.index, end: match.index + match[0].length, text: match[0] })
    }
    return words
  }

  const wordAtOffset = (text, offset) => {
    const words = tokenizeWords(text)
    for (const word of words) {
      if (offset >= word.start && offset < word.end) return word
    }
    return words.find((word) => word.start >= offset) || words[words.length - 1] || null
  }

  const setProgress = (index, blocks, target, fullText, starts, displayBlocks, displayStarts) => {
    log(`setProgress index=${index}/${blocks.length} textLen=${String(blocks[index] || "").length}`)
    const start = Array.isArray(starts) ? starts[index] || 0 : 0
    const fullBlocks = Array.isArray(displayBlocks) && displayBlocks.length > 0 ? displayBlocks : blocks
    const fullStarts = Array.isArray(displayStarts) && displayStarts.length > 0 ? displayStarts : starts
    const displayIndex = displayIndexFor(fullStarts, start)
    progressState = {
      active: true,
      text: blocks[index] || "",
      previous: fullBlocks[displayIndex - 1] || "",
      next: fullBlocks[displayIndex + 1] || "",
      index: displayIndex,
      total: fullBlocks.length,
      blocks: Array.isArray(fullBlocks) ? fullBlocks.slice() : [],
      blockStarts: Array.isArray(fullStarts) ? fullStarts.slice() : [],
      fullText: fullText || "",
      words: tokenizeWords(fullText || ""),
      wordStart: start,
      wordEnd: start + 1,
      pending: false,
      sessionId: target && target.sessionId ? target.sessionId : "",
      messageId: target && target.messageId ? target.messageId : "",
    }
    fire()
  }

  const clearProgressState = () => {
    stopWordTimer()
    if (!progressState.active) return
    log(`clearProgress previousIndex=${progressState.index}`)
    progressState = {
      active: false,
      text: "",
      previous: "",
      next: "",
      index: 0,
      total: 0,
      blocks: [],
      blockStarts: [],
      fullText: "",
      words: [],
      wordStart: null,
      wordEnd: null,
      pending: false,
      sessionId: progressState.sessionId,
      messageId: progressState.messageId,
    }
  }

  const abortPlayback = () => {
    log(`abortPlayback generation=${generation}->${generation + 1} speaking=${speakingFlag}`)
    stopWordTimer()
    generation++
    const pendingAudio = activeAudioPromise
    activeAudioPromise = null
    try {
      audio.StopSpeaking()
    } catch {}
    try {
      audio.Stop()
    } catch {}
    pausedFlag = false
    speakingFlag = false
    const wait = pendingAudio ? Promise.resolve(pendingAudio).catch(() => {}) : Promise.resolve()
    const settle = new Promise((resolve) => {
      try {
        setTimeout(resolve, 60)
      } catch {
        resolve()
      }
    })
    const timeout = new Promise((resolve) => {
      try {
        setTimeout(resolve, 350)
      } catch {
        resolve()
      }
    })
    return Promise.race([Promise.all([wait, settle]), timeout])
  }

  const cancel = () => {
    abortPlayback()
    clearProgressState()
    fire()
  }

  const canPause = () => backendName === "edge" || backendName === "piper"

  const pause = () => {
    if (!speakingFlag || pausedFlag || !canPause()) return
    audio.Pause()
    pauseWordTimer()
    pausedFlag = true
    fire()
  }

  const resume = () => {
    if (!speakingFlag || !pausedFlag || !canPause()) return
    audio.Resume()
    resumeWordTimer()
    pausedFlag = false
    fire()
  }

  const togglePause = () => {
    if (pausedFlag) resume()
    else pause()
  }

  const restart = () => {
    if (!lastText) return Promise.resolve(false)
    return speak(lastText, readingTarget)
  }

  const speakEdge = (fullText, target, startOffset = 0, displayBlocks, displayStarts) => {
    const language = resolveVoiceLanguage(ttsStore.get().language, appLocale())
    const selected = voice() || firstVoiceForLanguage(voicesList, language)?.id || "en-US-AriaNeural"
    const rate = speech().rate
    const playText = startOffset > 0 ? fullText.slice(startOffset).trim() : fullText
    const blocks = sentenceChunks(playText, 320)
    const blockStarts = blockStartsFor(fullText, blocks, startOffset)
    const fullBlocks = Array.isArray(displayBlocks) && displayBlocks.length > 0 ? displayBlocks : sentenceChunks(fullText, 320)
    const fullStarts = Array.isArray(displayStarts) && displayStarts.length > 0 ? displayStarts : blockStartsFor(fullText, fullBlocks)
    log(`speakEdge voice=${selected} rate=${rate} chunks=${blocks.length} lengths=${blocks.map((b) => b.length).join(",")}`)
    const edgeKeyFor = (text) => `${selected}\0${rate}\0${text}`
    const synth = (index) => {
      const text = blocks[index] || ""
      const cacheKey = edgeKeyFor(text)
      const cachedAudio = getCachedEdgeAudio(cacheKey)
      if (cachedAudio !== undefined) {
        log(`edge cache hit index=${index} bytes=${cachedAudio.length}`)
        return Promise.resolve(cachedAudio)
      }
      const existing = edgePending.get(cacheKey)
      if (existing) {
        log(`edge synth join index=${index} gen=${generation}`)
        return existing
      }
      let promise
      log(`edge synth start index=${index} chars=${text.length}`)
      promise = rpc("edgeSpeak", { text, voice: selected, rate })
        .then((value) => {
          log(`edge synth done index=${index} bytes=${typeof value === "string" ? value.length : 0}`)
          if (typeof value !== "string" || value.length === 0) throw new Error(t("error.edge"))
          cacheEdgeAudio(cacheKey, value)
          return value
        })
        .finally(() => {
          if (edgePending.get(cacheKey) === promise) edgePending.delete(cacheKey)
        })
      edgePending.set(cacheKey, promise)
      return promise
    }

    const gen = generation
    speakingFlag = true
    pausedFlag = false
    fire()

    const warm = async () => {
      let next = 0
      const worker = async () => {
        while (gen === generation) {
          const index = next++
          if (index >= blocks.length) return
          try {
            await synth(index)
          } catch (cause) {
            log(`edge prefetch ERROR index=${index}: ${errorMessage(cause, t("error.edge"))}`)
          }
        }
      }
      await Promise.all([worker(), worker()])
    }

    const play = async (index) => {
      log(`edge play enter index=${index} gen=${gen}/${generation}`)
      if (gen !== generation) return
      if (index >= blocks.length) {
        log("edge play finished")
        pausedFlag = false
        speakingFlag = false
        clearProgressState()
        fire()
        return
      }
      setProgress(index, blocks, target, fullText, blockStarts, fullBlocks, fullStarts)
      log(`edge play progress set index=${index}`)

      const text = blocks[index] || ""
      const cachedNow = getCachedEdgeAudio(edgeKeyFor(text)) !== undefined
      const currentPromise = synth(index)
      if (index + 1 < blocks.length) synth(index + 1).catch(() => {})
      if (!cachedNow) {
        progressState = { ...progressState, pending: true }
        fire()
      }
      let encoded
      try {
        encoded = await currentPromise
      } catch (cause) {
        log(`edge synth ERROR index=${index}: ${cause instanceof Error ? cause.stack || cause.message : String(cause)}`)
        if (gen === generation) {
          pausedFlag = false
          speakingFlag = false
          clearProgressState()
          fire()
          toast.Show({ variant: "error", title: t("read.title"), description: t("error.edge") })
        }
        return
      } finally {
        if (gen === generation && progressState.pending) {
          progressState = { ...progressState, pending: false }
          fire()
        }
      }

      if (gen !== generation) return

      let ok = false
      try {
        const bytes = decode(encoded)
        const durationMs = bytes.length > 0 ? (bytes.length * 8 * 1000) / 48000 : 0
        log(`edge playback start index=${index}`)
        startWordTimer(text, blockStarts[index] || 0, durationMs)
        const audioPromise = audio.PlayBytesAsync(bytes, "audio/mpeg")
        activeAudioPromise = audioPromise
        try {
          ok = await audioPromise
        } finally {
          if (activeAudioPromise === audioPromise) activeAudioPromise = null
        }
        stopWordTimer()
        log(`edge playback done index=${index} ok=${ok}`)
      } catch (cause) {
        log(`edge playback ERROR index=${index}: ${cause instanceof Error ? cause.stack || cause.message : String(cause)}`)
        ok = false
      }

      if (gen !== generation) return
      if (!ok) {
        pausedFlag = false
        speakingFlag = false
        clearProgressState()
        fire()
        return
      }

      return play(index + 1)
    }

    void play(0).catch((cause) => {
      log(`edge play ROOT ERROR: ${cause instanceof Error ? cause.stack || cause.message : String(cause)}`)
      if (gen === generation) {
        pausedFlag = false
        speakingFlag = false
        clearProgressState()
        fire()
      }
    })
    void warm()
    return true
  }

  const speakPiper = (fullText, target, startOffset = 0, displayBlocks, displayStarts) => {
    const language = resolveVoiceLanguage(ttsStore.get().language, appLocale())
    const saved = voice()
    const selected =
      (saved && voicesList.some((item) => item.id === saved) ? saved : "") ||
      firstVoiceForLanguage(voicesList, language)?.id ||
      voicesList[0]?.id ||
      ""
    if (!selected) throw new Error(errorText || t("speech.piper.noVoices"))
    const rate = speech().rate
    const python = piperStore.get().python || ""
    const playText = startOffset > 0 ? fullText.slice(startOffset).trim() : fullText
    const blocks = streamChunks(playText, 160, 320)
    const blockStarts = blockStartsFor(fullText, blocks, startOffset)
    const fullBlocks = Array.isArray(displayBlocks) && displayBlocks.length > 0 ? displayBlocks : streamChunks(fullText, 160, 320)
    const fullStarts = Array.isArray(displayStarts) && displayStarts.length > 0 ? displayStarts : blockStartsFor(fullText, fullBlocks)
    log(`speakPiper voice=${selected} rate=${rate} chunks=${blocks.length} lengths=${blocks.map((b) => b.length).join(",")}`)
    const cache = new Map()
    const pending = new Map()
    const synth = (index) => {
      if (cache.has(index)) return Promise.resolve(cache.get(index))
      const existing = pending.get(index)
      if (existing) return existing
      const text = blocks[index] || ""
      const cacheKey = `${selected}\0${rate}\0${python}\0${text}`
      const cachedAudio = getCachedPiperAudio(cacheKey)
      if (cachedAudio !== undefined) {
        log(`piper cache hit index=${index} bytes=${cachedAudio.length}`)
        cache.set(index, cachedAudio)
        return Promise.resolve(cachedAudio)
      }
      let promise
      log(`piper synth start index=${index}`)
      promise = rpc("piperSpeak", { text, voice: selected, rate, python }, { timeout: 300 })
        .then((value) => {
          log(`piper synth done index=${index} bytes=${typeof value === "string" ? value.length : 0}`)
          if (typeof value !== "string" || value.length === 0) throw new Error(t("speech.piper.error"))
          cache.set(index, value)
          cachePiperAudio(cacheKey, value)
          return value
        })
        .finally(() => {
          if (pending.get(index) === promise) pending.delete(index)
        })
      pending.set(index, promise)
      return promise
    }
    const gen = generation
    speakingFlag = true
    pausedFlag = false
    fire()

    const play = async (index) => {
      log(`piper play enter index=${index} gen=${gen}/${generation}`)
      if (gen !== generation) return
      if (index >= blocks.length) {
        log("piper play finished")
        pausedFlag = false
        speakingFlag = false
        clearProgressState()
        fire()
        return
      }
      setProgress(index, blocks, target, fullText, blockStarts, fullBlocks, fullStarts)
      log(`piper play progress set index=${index}`)

      const fail = (detail) => {
        log(`piper FAIL ${String(detail || "")}`)
        if (gen !== generation) return
        pausedFlag = false
        speakingFlag = false
        clearProgressState()
        fire()
        const lines = String(detail || "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
        const last = (lines[lines.length - 1] || t("speech.piper.error")).slice(0, 300)
        toast.Show({ variant: "error", title: t("read.title"), description: last })
      }

      const text = blocks[index] || ""
      const piperCachedNow =
        cache.has(index) || getCachedPiperAudio(`${selected}\0${rate}\0${python}\0${text}`) !== undefined
      const currentPromise = synth(index)
      if (index + 1 < blocks.length) synth(index + 1).catch(() => {})
      if (!piperCachedNow) {
        progressState = { ...progressState, pending: true }
        fire()
      }
      let encoded = ""
      try {
        encoded = await currentPromise
      } catch (cause) {
        fail(errorMessage(cause, t("speech.piper.error")))
        return
      } finally {
        if (gen === generation && progressState.pending) {
          progressState = { ...progressState, pending: false }
          fire()
        }
      }
      if (gen !== generation) return

      let ok = false
      try {
        log(`piper decode start index=${index} chars=${encoded.length}`)
        const bytes = decode(encoded)
        log(`piper decode done index=${index} bytes=${bytes.length}`)
        const durationMs = wavDurationMs(bytes) || (blocks[index] || "").length * 65
        log(`piper playback start index=${index} mime=audio/wav durationMs=${Math.round(durationMs)}`)
        startWordTimer(blocks[index] || "", blockStarts[index] || 0, durationMs)
        const audioPromise = audio.PlayBytesAsync(bytes, "audio/wav")
        activeAudioPromise = audioPromise
        try {
          ok = await audioPromise
        } finally {
          if (activeAudioPromise === audioPromise) activeAudioPromise = null
        }
        stopWordTimer()
        log(`piper playback done index=${index} ok=${ok}`)
      } catch (cause) {
        log(`piper playback ERROR index=${index}: ${cause instanceof Error ? cause.stack || cause.message : String(cause)}`)
        ok = false
      }
      if (gen !== generation) return
      if (!ok) {
        fail(t("speech.piper.error"))
        return
      }
      return play(index + 1)
    }

    void play(0).catch((cause) => {
      log(`piper play ROOT ERROR: ${cause instanceof Error ? cause.stack || cause.message : String(cause)}`)
      if (gen === generation) {
        pausedFlag = false
        speakingFlag = false
        clearProgressState()
        fire()
      }
    })
    return true
  }

  const speakSystem = (fullText, target, startOffset = 0, displayBlocks, displayStarts) => {
    const language = resolveVoiceLanguage(ttsStore.get().language, appLocale())
    const available = voicesList
    if (available.length === 0) {
      speakingFlag = false
      fire()
      throw new Error(t("read.noVoices"))
    }

    const matching = available.filter((item) => matchesLanguage(item.locale, language))
    const wanted = speech().voiceURI
    let chosen = wanted ? available.find((item) => item.id === wanted) : undefined
    if (chosen && matching.length > 0 && !matching.includes(chosen)) chosen = undefined
    if (!chosen) chosen = matching[0] || available[0]

    const playText = startOffset > 0 ? fullText.slice(startOffset).trim() : fullText
    const chunks = chunkForSpeech(playText)
    const blockStarts = blockStartsFor(fullText, chunks, startOffset)
    const fullBlocks = Array.isArray(displayBlocks) && displayBlocks.length > 0 ? displayBlocks : chunkForSpeech(fullText)
    const fullStarts = Array.isArray(displayStarts) && displayStarts.length > 0 ? displayStarts : blockStartsFor(fullText, fullBlocks)
    log(`speakSystem voice=${chosen && chosen.id} rate=${speech().rate} chunks=${chunks.length} lengths=${chunks.map((c) => c.length).join(",")}`)
    const rate = speech().rate
    const gen = generation
    speakingFlag = true
    pausedFlag = false
    fire()

    void (async () => {
      try {
        for (let index = 0; index < chunks.length; index++) {
          log(`system loop index=${index} gen=${gen}/${generation}`)
          if (gen !== generation) return
          setProgress(index, chunks, target, fullText, blockStarts, fullBlocks, fullStarts)
          const chunk = chunks[index] || ""
          startWordTimer(chunk, blockStarts[index] || 0, Math.max(250, chunk.length * 65))
          let ok = false
          try {
            log(`system SpeakAsync start index=${index}`)
            const audioPromise = audio.SpeakAsync(chunk, { voice: chosen?.id, rate })
            activeAudioPromise = audioPromise
            try {
              ok = await audioPromise
            } finally {
              if (activeAudioPromise === audioPromise) activeAudioPromise = null
            }
            stopWordTimer()
            log(`system SpeakAsync done index=${index} ok=${ok}`)
          } catch (cause) {
            log(`system SpeakAsync ERROR index=${index}: ${cause instanceof Error ? cause.stack || cause.message : String(cause)}`)
            ok = false
          }
          if (gen !== generation) return
          if (!ok) {
            toast.Show({ variant: "error", title: t("read.title"), description: t("read.error") })
            break
          }
        }
      } finally {
        if (gen === generation) {
          pausedFlag = false
          speakingFlag = false
          clearProgressState()
          fire()
        }
      }
    })()

    return true
  }

  const speak = async (text, target) => {
    log(`speak start engine=${engine()} textLen=${String(text || "").length} target=${JSON.stringify(target || {})}`)
    lastText = text
    readingTarget =
      target && (target.sessionId || target.messageId)
        ? { sessionId: target.sessionId || "", messageId: target.messageId || "" }
        : { sessionId: "", messageId: "" }
    const cleaned = cleanForSpeech(text, speech().skipCode)
    if (!cleaned) {
      log("speak empty after cleanForSpeech")
      return false
    }
    log(`speak cleanedLen=${cleaned.length}`)
    lastCleaned = cleaned
    const mode = engine()
    const displayBlocks = displayBlocksFor(cleaned, mode)
    const displayStarts = blockStartsFor(cleaned, displayBlocks)
    transcript = {
      fullText: cleaned,
      words: tokenizeWords(cleaned),
      displayBlocks,
      displayStarts,
      target: { ...readingTarget },
    }
    lastRestart = { offset: -1, at: 0 }

    cancel()
    await refreshVoices()
    log(`speak refreshed voices=${voicesList.length} engine=${engine()}`)

    if (mode === "edge") return speakEdge(cleaned, readingTarget, 0, displayBlocks, displayStarts)
    if (mode === "piper") return speakPiper(cleaned, readingTarget, 0, displayBlocks, displayStarts)
    return speakSystem(cleaned, readingTarget, 0, displayBlocks, displayStarts)
  }

  const speakFromOffset = async (offset) => {
    const source = transcript
    if (!source) return false
    const value = Number(offset)
    if (!Number.isFinite(value)) return false
    const raw = Math.max(0, Math.min(source.fullText.length - 1, Math.floor(value)))
    const word = wordAtOffset(source.fullText, raw)
    const start = word ? word.start : raw
    const wordEnd = word ? word.end : Math.min(source.fullText.length, start + 1)
    const now = Date.now()
    if (lastRestart.offset === start && now - lastRestart.at < 120) return false
    lastRestart = { offset: start, at: now }
    log(`speakFromOffset offset=${start} wordEnd=${wordEnd} fullLen=${source.fullText.length}`)
    const stopped = abortPlayback()
    const expectedGeneration = generation
    const displayIndex = displayIndexFor(source.displayStarts, start)
    progressState = {
      active: true,
      text: source.displayBlocks[displayIndex] || "",
      previous: source.displayBlocks[displayIndex - 1] || "",
      next: source.displayBlocks[displayIndex + 1] || "",
      index: displayIndex,
      total: source.displayBlocks.length,
      blocks: source.displayBlocks.slice(),
      blockStarts: source.displayStarts.slice(),
      fullText: source.fullText,
      words: source.words,
      wordStart: start,
      wordEnd,
      pending: false,
      sessionId: source.target && source.target.sessionId ? source.target.sessionId : "",
      messageId: source.target && source.target.messageId ? source.target.messageId : "",
    }
    fire()
    await stopped
    if (generation !== expectedGeneration) return false
    const launch = () => {
      const mode = engine()
      if (mode === "edge") return speakEdge(source.fullText, source.target, start, source.displayBlocks, source.displayStarts)
      if (mode === "piper") return speakPiper(source.fullText, source.target, start, source.displayBlocks, source.displayStarts)
      return speakSystem(source.fullText, source.target, start, source.displayBlocks, source.displayStarts)
    }
    if (voicesList.length === 0 && engine() !== "system") {
      await refreshVoices()
    }
    return launch()
  }

  const isAssistantText = (value) => typeof value === "string" && value.trim().length > 0

  const timelineMessageId = (sessionId) => {
    try {
      const turns = timeline.Turns(sessionId) || []
      for (let index = turns.length - 1; index >= 0; index--) {
        const turn = turns[index]
        if (turn && turn.role === "assistant" && turn.messageId) return turn.messageId
      }
    } catch {}
    return ""
  }

  const lastAssistantMessage = async () => {
    const session = sessions.Routed()
    if (!session) return { text: "", sessionId: "", messageId: "" }
    const sessionId = session.id
    const messageIdOf = (message) =>
      (message && (message.id || message.messageId || (message.info && message.info.id))) || ""

    try {
      const path =
        `/api/session/${server.EncodeUri(sessionId)}/message` +
        "?type=assistant&order=desc&limit=1"
      const options = session.serverId ? { server: session.serverId } : undefined
      const res = await server.RequestAsync("GET", path, undefined, options)
      if (res.ok && res.json) {
        const list = Array.isArray(res.json) ? res.json : Array.isArray(res.json.data) ? res.json.data : []
        const message = list[0]
        if (message) {
          let messageId = messageIdOf(message)
          if (Array.isArray(message.content)) {
            const text = message.content
              .filter((part) => part && part.type === "text")
              .map((part) => part.text)
              .join("\n")
            if (isAssistantText(text)) {
              return { text, sessionId, messageId: messageId || timelineMessageId(sessionId) }
            }
          }
          if (Array.isArray(message.parts)) {
            const text = message.parts
              .filter((part) => part && part.type === "text")
              .map((part) => part.text ?? "")
              .join("\n")
            if (isAssistantText(text)) {
              return { text, sessionId, messageId: messageId || timelineMessageId(sessionId) }
            }
          }
          if (isAssistantText(message.text)) {
            return { text: message.text, sessionId, messageId: messageId || timelineMessageId(sessionId) }
          }
        }
      }
    } catch {
      // Fall through to the timeline summary.
    }

    try {
      const turns = timeline.Turns(sessionId) || []
      for (let index = turns.length - 1; index >= 0; index--) {
        const turn = turns[index]
        if (turn && turn.role === "assistant" && isAssistantText(turn.text)) {
          return { text: turn.text, sessionId, messageId: turn.messageId || "" }
        }
      }
    } catch {}

    return { text: "", sessionId, messageId: "" }
  }

  const lastAssistantText = async () => (await lastAssistantMessage()).text

  const preview = async () => {
    const started = await speak(t("speech.preview.text"))
    if (started) {
      const detail =
        engine() === "edge"
          ? `Edge · ${voice()}`
          : engine() === "piper"
            ? `Piper · ${voice()}`
            : `${backendName} · ${speech().voiceURI || "auto"}`
      toast.Show({ variant: "default", title: t("read.title"), description: detail })
    }
    return started
  }

  return {
    speaking: () => speakingFlag,
    paused: () => pausedFlag,
    backend: () => backendName,
    engine,
    voice,
    error: () => errorText,
    canPause,
    setConfig,
    voices: () => voicesList,
    refreshVoices,
    applyVoiceLanguage,
    lastAssistantText,
    lastAssistantMessage,
    progress: () => progressState,
    speak,
    speakFromOffset,
    cancel,
    pause,
    resume,
    togglePause,
    restart,
    preview,
  }
}

module.exports = { createSpeaker }
