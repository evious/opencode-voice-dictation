# Dictation with native whisper.cpp (Linux)

Guide to configuring the plugin's **whisper.cpp** engine on Ubuntu and other
Linux distros. It transcribes **audio to text** on the CPU, without WSL, Python,
or a GPU.

> It is the default engine on Linux. It is not available on Windows: use
> `Windows Voice Typing (Win+H)`, `System.Speech`, or
> [WhisperX](whisperx.md).

## Requirements

- **OpenCode Desktop** on Linux (the GUI plugin does not load in the
  console/TUI).
- **ffmpeg required**. Without ffmpeg, the WebM recording cannot be converted
  to 16 kHz WAV and transcription fails. The plugin detects it and offers
  **Install ffmpeg** in Settings; if it cannot, it shows the command. Manual
  install:
  ```bash
  sudo apt update && sudo apt install -y ffmpeg
  ffmpeg -version
  ```
- **glibc** compatible with the official binary: Ubuntu 22.04 or newer. On very
  old distros you would have to compile `whisper.cpp` by hand.
- **Internet the first time**: ~10 MB of binary and 57–180 MB of model.
- A microphone the app can access.

No Python, `cmake`, or GPU is needed.

## ffmpeg (required)

`whisper-server` only understands mono 16 kHz WAV. The window records WebM/Opus,
so the plugin uses `ffmpeg` to convert the audio before transcribing.

- **Check**: in Settings → Voice dictation → whisper.cpp you will see an
  **ffmpeg** row with the detected version or a warning that it is missing.
- **Install from the plugin**: press **Install ffmpeg**. It uses `pkexec` to show
  the system password dialog (the password is not stored). If `pkexec` is not
  available, it tries `sudo -n`; if that also fails, it shows the manual command.
- **Manual**:
  ```bash
  sudo apt update && sudo apt install -y ffmpeg
  ```
- **Other distros**: `sudo dnf install -y ffmpeg`,
  `sudo pacman -S --noconfirm ffmpeg`, or `sudo zypper install -y ffmpeg`.

## Install from the plugin

1. Install the plugin (`opencode plugin add opencode-voice-dictation`) and
   restart OpenCode Desktop.
2. Open **Settings → Voice dictation**. On Linux the engine is
   `whisper.cpp (local, native)`.
3. Check the **ffmpeg** row. If it is missing, press **Install ffmpeg** (or
   install it manually with `sudo apt install -y ffmpeg`).
4. Choose the model:
   - `base-q5_1` (57 MB): the lightest; recommended for modest laptops.
   - `small-q5_1` (~180 MB): more accurate, uses more CPU and memory.
5. Press **Download engine**. The official binary and the model are downloaded.
6. Press **Check** to verify that they are installed.
7. Click the microphone pill, speak, and click it again: the text is inserted
   into the prompt.

The download is stored in:

```
~/.local/share/opencode-voice-dictation/whisper.cpp/
├── whisper-bin-ubuntu-x64/        # or arm64
│   ├── whisper-server
│   └── lib*.so
├── ggml-base-q5_1.bin
└── ggml-small-q5_1.bin            # if you downloaded it
```

## Manual install (optional)

If you prefer to prepare the files by hand:

```bash
mkdir -p ~/.local/share/opencode-voice-dictation/whisper.cpp
cd ~/.local/share/opencode-voice-dictation/whisper.cpp

curl -L -o whisper-bin.tar.gz \
  https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-ubuntu-x64.tar.gz
tar xzf whisper-bin.tar.gz
rm whisper-bin.tar.gz

curl -L -O \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin
```

The plugin detects the binary and model at that path; you do not need to
configure anything else.

## How it works

```
Window (OpenCode Desktop)
  getUserMedia + MediaRecorder  →  WebM/Opus base64
        │ RPC whisperCppTranscribe
        ▼
Plugin server
  writes /tmp/opencode-voice-dictation/whispercpp-*.webm
  ffmpeg → 16 kHz mono WAV
  POST http://127.0.0.1:<port>/inference
        ▼
whisper-server (persistent process)
  model loaded once; responds {"text": "..."}
```

- `whisper-server` starts the first time and stays alive. Loading the model is
  the slow part; later phrases are fast.
- If you change the model or language, the server restarts to apply the change.
- The port is chosen at random between 18081 and 18580 and only listens on
  `127.0.0.1`.
- Temporary audio is deleted after each transcription.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Dictation engine | `whisper.cpp` on Linux | The only engine available on Linux. |
| Model | `base-q5_1` | `base-q5_1` (57 MB) or `small-q5_1` (~180 MB). |
| Language | Automatic | Auto-detect or `es`, `en`, `pt`. |
| ffmpeg | — | Checks whether it is installed and offers **Install ffmpeg**. It is required. |
| Download engine | — | Downloads the binary and the selected model. |
| Check whisper.cpp | — | Shows whether the server, model, and ffmpeg are ready. |

## Approximate performance

It depends on the CPU. As a reference with `base-q5_1` and 4 threads:

| Machine | One 5–10 s phrase |
|---|---|
| Modern laptop (4–8 cores) | ~1–3 s |
| Modest laptop (2 cores) | ~4–10 s |

`small-q5_1` improves accuracy and multiplies the time by ~2–3. If the machine
is tight on resources, stay on `base-q5_1`.

## Troubleshooting

| Symptom | Cause / solution |
|---|---|
| “Whisper.cpp is not installed” | Press **Download engine** in Settings. |
| The download fails | Check internet, proxy, or firewall access to GitHub and Hugging Face. |
| `ffmpeg` not found | Press **Install ffmpeg** in Settings or run `sudo apt update && sudo apt install -y ffmpeg`. Check with `ffmpeg -version`. |
| “ffmpeg is missing” when dictating | It is required: without it the WebM is not converted to WAV. Install it from Settings or with `sudo apt install -y ffmpeg`. |
| The binary does not start | Old `glibc` or a different architecture; compile `whisper.cpp` for your system or use Ubuntu 22.04+. |
| It stays on “Transcribing…” | Check the toast and the OpenCode server log; it is usually `ffmpeg` or the binary. |
| The RPC returns 400 | The server plugin did not load: Settings → Extensions → Plugins → **Reload**. |
| It is very slow | Use `base-q5_1`; the first dictation loads the model. |
| There is no pill | The GUI API only exists in OpenCode Desktop; in the TUI use `/dictado` and `/leer`. |

## TUI on Linux

The TUI part already supports Linux:

- `/dictado` records with `ffmpeg` (PulseAudio/ALSA) or `arecord` and transcribes
  with whisper.cpp.
- It inserts the text with `appendPrompt` if the runtime exposes it, or with
  `xdotool`/`xclip` on X11, `wtype`/`wl-clipboard` on Wayland, or the Windows
  clipboard in WSL.
- `/leer` uses Edge + `ffplay`/`mpv`; if that fails, `spd-say` or `espeak-ng`.
- `/pausar` pauses or resumes read-aloud.
- `/ajustes-voz` opens the TUI settings menu: model, language, duration,
  insertion, voice, rate, and checking/installing whisper.cpp and ffmpeg.
- For long dictations, if the TUI shows “pasted N lines,” set
  `"prompt": { "paste": "full" }` in `~/.config/opencode/cli.json` to see the
  full text and correct it before sending.

Requirements:

```bash
sudo apt install -y ffmpeg xdotool xclip
# optional, for the fallback voice
sudo apt install -y speech-dispatcher espeak-ng
```

The OpenCode server must run on Linux for whisper.cpp to be available. Full
guide: [`docs/tui.md`](tui.md).

## Privacy

The audio is written to `/tmp`, converted locally, and transcribed on the
server's CPU. If the server is local, it is not sent to any service. Only the
first download uses the network (GitHub for the binary and Hugging Face for the
model). In the TUI, Edge sends the text to Microsoft to synthesize the voice;
use `"engine": "system"` for the local voice.

## Desktop and TUI

- **OpenCode Desktop**: loads `./gui-experimental`, so it has the pill,
  `Ctrl+Shift+M` shortcut, `/dictado`, and settings. whisper.cpp works fully.
- **TUI on Windows**: `/dictado` opens Win+H; `/leer` uses Edge and SAPI.
- **TUI on Linux**: `/dictado` records and transcribes with whisper.cpp;
  `/leer` uses Edge and the system player. It requires `./tui` (included) and a
  Linux server.
