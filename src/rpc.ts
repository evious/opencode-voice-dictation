import type { Rpc } from "@opencode/plugin"

/**
 * Edge TTS runs in the OpenCode server, where the plugin's own `node_modules`
 * resolves. The GUI only calls these methods and plays the returned MP3.
 *
 * The definition is a plain object (Rpc.define is the identity function), so
 * the GUI bundle does not need to load the RPC module at runtime.
 */
export const VoiceRpc = {
  id: "voice-dictation.voice",
  methods: {
    edgeVoices: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            label: { type: "string" },
            locale: { type: "string" },
            gender: { type: "string" },
          },
          required: ["id", "label", "locale", "gender"],
          additionalProperties: false,
        },
      },
    },
    edgeSpeak: {
      input: {
        type: "object",
        properties: {
          text: { type: "string" },
          voice: { type: "string" },
          rate: { type: "number" },
        },
        required: ["text", "voice", "rate"],
        additionalProperties: false,
      },
      output: { type: "string" },
    },
    piperStatus: {
      input: {
        type: "object",
        properties: { python: { type: "string" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          installed: { type: "boolean" },
          python: { type: "string" },
          module: { type: "string" },
          version: { type: "string" },
          error: { type: "string" },
        },
        required: ["installed", "python", "module", "version", "error"],
        additionalProperties: false,
      },
    },
    piperVoices: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            locale: { type: "string" },
            gender: { type: "string" },
            quality: { type: "string" },
            size: { type: "number" },
            license: { type: "string" },
            verified: { type: "boolean" },
            sourceUrl: { type: "string" },
            modelCardUrl: { type: "string" },
            installed: { type: "boolean" },
            custom: { type: "boolean" },
          },
          required: [
            "id",
            "name",
            "locale",
            "gender",
            "quality",
            "size",
            "license",
            "verified",
            "sourceUrl",
            "modelCardUrl",
            "installed",
            "custom",
          ],
          additionalProperties: false,
        },
      },
    },
    piperInstallVoice: {
      input: {
        type: "object",
        properties: {
          voice: { type: "string" },
          python: { type: "string" },
        },
        required: ["voice"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          voice: { type: "string" },
          error: { type: "string" },
        },
        required: ["ok", "voice", "error"],
        additionalProperties: false,
      },
    },
    piperInstallProgress: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          active: { type: "boolean" },
          voice: { type: "string" },
          received: { type: "number" },
          total: { type: "number" },
          error: { type: "string" },
          message: { type: "string" },
        },
        required: ["active", "voice", "received", "total", "error", "message"],
        additionalProperties: false,
      },
    },
    piperCancelInstall: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    piperImportVoice: {
      input: {
        type: "object",
        properties: { modelPath: { type: "string" } },
        required: ["modelPath"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          voice: { type: "string" },
          error: { type: "string" },
        },
        required: ["ok", "voice", "error"],
        additionalProperties: false,
      },
    },
    piperDeleteVoice: {
      input: {
        type: "object",
        properties: { voice: { type: "string" } },
        required: ["voice"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, error: { type: "string" } },
        required: ["ok", "error"],
        additionalProperties: false,
      },
    },
    piperSpeak: {
      input: {
        type: "object",
        properties: {
          text: { type: "string" },
          voice: { type: "string" },
          rate: { type: "number" },
          python: { type: "string" },
        },
        required: ["text", "voice", "rate"],
        additionalProperties: false,
      },
      output: { type: "string" },
    },
    piperSyncStatus: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          available: { type: "boolean" },
          localKind: { type: "string" },
          peerKind: { type: "string" },
          localCount: { type: "number" },
          peerCount: { type: "number" },
          localOnly: { type: "array", items: { type: "string" } },
          peerOnly: { type: "array", items: { type: "string" } },
          localDir: { type: "string" },
          peerDir: { type: "string" },
        },
        required: [
          "available",
          "localKind",
          "peerKind",
          "localCount",
          "peerCount",
          "localOnly",
          "peerOnly",
          "localDir",
          "peerDir",
        ],
        additionalProperties: false,
      },
    },
    piperSyncVoices: {
      input: {
        type: "object",
        properties: { direction: { type: "string" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          copiedToLocal: { type: "array", items: { type: "string" } },
          copiedToPeer: { type: "array", items: { type: "string" } },
          error: { type: "string" },
        },
        required: ["ok", "copiedToLocal", "copiedToPeer", "error"],
        additionalProperties: false,
      },
    },
    debugLog: {
      input: {
        type: "object",
        properties: { message: { type: "string" } },
        required: ["message"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    whisperTranscribe: {
      input: {
        type: "object",
        properties: {
          audio: { type: "string" },
          mime: { type: "string" },
          language: { type: "string" },
          python: { type: "string" },
          model: { type: "string" },
          prompt: { type: "string" },
          hotwords: { type: "string" },
        },
        required: ["audio", "mime", "language", "python", "model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          text: { type: "string" },
          language: { type: "string" },
        },
        required: ["text", "language"],
        additionalProperties: false,
      },
    },
    whisperStatus: {
      input: {
        type: "object",
        properties: {
          python: { type: "string" },
          model: { type: "string" },
        },
        required: ["python", "model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ready: { type: "boolean" },
          model: { type: "string" },
          device: { type: "string" },
          error: { type: "string" },
        },
        required: ["ready", "model", "device", "error"],
        additionalProperties: false,
      },
    },
    /**
     * Tells the window which OS the server runs on and which dictation engines
     * exist there. The window uses it to pick the default engine and to hide
     * engines that do not apply (Win+H on Linux, whisper.cpp on Windows).
     */
    capabilities: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          platform: { type: "string" },
          engines: { type: "array", items: { type: "string" } },
        },
        required: ["platform", "engines"],
        additionalProperties: false,
      },
    },
    /**
     * Languages the selected dictation engine can transcribe. The canonical
     * value is a base code (`ru`); each engine maps it to its own format.
     */
    speechLanguages: {
      input: {
        type: "object",
        properties: {
          engine: { type: "string" },
        },
        required: ["engine"],
        additionalProperties: false,
      },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: {
            code: { type: "string" },
            native: { type: "string" },
            english: { type: "string" },
          },
          required: ["code", "native", "english"],
          additionalProperties: false,
        },
      },
    },
    whisperCppInstall: {
      input: {
        type: "object",
        properties: {
          model: { type: "string" },
        },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          model: { type: "string" },
          error: { type: "string" },
        },
        required: ["ok", "model", "error"],
        additionalProperties: false,
      },
    },
    whisperCppStatus: {
      input: {
        type: "object",
        properties: {
          model: { type: "string" },
        },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          installed: { type: "boolean" },
          ready: { type: "boolean" },
          model: { type: "string" },
          error: { type: "string" },
          ffmpeg: { type: "boolean" },
          ffmpegVersion: { type: "string" },
          ffmpegPath: { type: "string" },
        },
        required: ["installed", "ready", "model", "error", "ffmpeg", "ffmpegVersion", "ffmpegPath"],
        additionalProperties: false,
      },
    },
    whisperCppInstallFfmpeg: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          error: { type: "string" },
          command: { type: "string" },
        },
        required: ["ok", "error", "command"],
        additionalProperties: false,
      },
    },
    uiSettings: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          locale: { type: "string" },
        },
        required: ["locale"],
        additionalProperties: false,
      },
    },
    setUiLocale: {
      input: {
        type: "object",
        properties: {
          locale: { type: "string" },
        },
        required: ["locale"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          locale: { type: "string" },
        },
        required: ["locale"],
        additionalProperties: false,
      },
    },
    nemotronStatus: {
      input: {
        type: "object",
        properties: {
          model: { type: "string" },
        },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          installed: { type: "boolean" },
          model: { type: "string" },
          size: { type: "number" },
          runtime: { type: "boolean" },
          backend: { type: "string" },
          error: { type: "string" },
        },
        required: ["installed", "model", "size", "runtime", "backend", "error"],
        additionalProperties: false,
      },
    },
    nemotronInstall: {
      input: {
        type: "object",
        properties: {
          model: { type: "string" },
        },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          model: { type: "string" },
          error: { type: "string" },
        },
        required: ["ok", "model", "error"],
        additionalProperties: false,
      },
    },
    nemotronTranscribe: {
      input: {
        type: "object",
        properties: {
          audio: { type: "string" },
          mime: { type: "string" },
          language: { type: "string" },
          model: { type: "string" },
        },
        required: ["audio", "mime", "language", "model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          text: { type: "string" },
          language: { type: "string" },
        },
        required: ["text", "language"],
        additionalProperties: false,
      },
    },
    nemotronStart: {
      input: {
        type: "object",
        properties: {
          language: { type: "string" },
          model: { type: "string" },
        },
        required: ["language", "model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    nemotronFeed: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          pcm: { type: "string" },
        },
        required: ["id", "pcm"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          committed: { type: "string" },
          tentative: { type: "string" },
          isFinal: { type: "boolean" },
        },
        required: ["committed", "tentative", "isFinal"],
        additionalProperties: false,
      },
    },
    nemotronStop: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          text: { type: "string" },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
    nemotronCancel: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    whisperCppInstallProgress: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          active: { type: "boolean" },
          received: { type: "number" },
          total: { type: "number" },
          file: { type: "string" },
          error: { type: "string" },
        },
        required: ["active", "received", "total", "file", "error"],
        additionalProperties: false,
      },
    },
    whisperCppCancelInstall: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    nemotronInstallProgress: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          active: { type: "boolean" },
          received: { type: "number" },
          total: { type: "number" },
          file: { type: "string" },
          error: { type: "string" },
        },
        required: ["active", "received", "total", "file", "error"],
        additionalProperties: false,
      },
    },
    nemotronCancelInstall: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    whisperCppModels: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: {
            model: { type: "string" },
            file: { type: "string" },
            installed: { type: "boolean" },
            size: { type: "number" },
          },
          required: ["model", "file", "installed", "size"],
          additionalProperties: false,
        },
      },
    },
    whisperCppDelete: {
      input: {
        type: "object",
        properties: { model: { type: "string" } },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, error: { type: "string" } },
        required: ["ok", "error"],
        additionalProperties: false,
      },
    },
    nemotronModels: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: {
            model: { type: "string" },
            file: { type: "string" },
            installed: { type: "boolean" },
            size: { type: "number" },
          },
          required: ["model", "file", "installed", "size"],
          additionalProperties: false,
        },
      },
    },
    nemotronDelete: {
      input: {
        type: "object",
        properties: { model: { type: "string" } },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, error: { type: "string" } },
        required: ["ok", "error"],
        additionalProperties: false,
      },
    },
    whisperCppTranscribe: {
      input: {
        type: "object",
        properties: {
          audio: { type: "string" },
          mime: { type: "string" },
          language: { type: "string" },
          model: { type: "string" },
          threads: { type: "number" },
          prompt: { type: "string" },
        },
        required: ["audio", "mime", "language", "model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          text: { type: "string" },
          language: { type: "string" },
        },
        required: ["text", "language"],
        additionalProperties: false,
      },
    },
  },
  events: {},
} as const satisfies Rpc.PortableDefinition
