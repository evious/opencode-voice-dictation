# TUI: dictation and read-aloud in the terminal

Guide to the plugin's TUI part (`./tui`). It works on Windows and Linux; on
Windows it delegates dictation to Win+H, and on Linux it uses whisper.cpp.

## Commands

| Command | Shortcut | Action |
|---|---|---|
| `/dictado` (`/dictate`) | `<leader>d` (`Ctrl+X`, then `d`) | Windows: opens Win+H. Linux: starts/stops recording and transcribes. |
| `/leer` (`/read`) | `<leader>v` (`Ctrl+X`, then `v`) | Reads the last response. If it is already reading, stops it. |
| `/pausar` (`/pause`, `/pausa`) | `<leader>p` (`Ctrl+X`, then `p`) | Pauses or resumes reading. |
| `/ajustes-voz` (`/voice-settings`) | — | TUI settings menu. |

They also appear in the command palette (`Ctrl+P`) and in the keyboard-shortcut
help.

## TUI buttons

A clickable row is added above the composer:

```
🎤 Dictate │ 🔊 Read │ ⏸ Pause
```

| State | What is shown |
|---|---|
| Idle | `🎤 Dictate` · `🔊 Read` |
| Recording | `⏺ Stop` · `🔊 Read` |
| Transcribing | `⏳ Transcribing…` |
| Reading | `🎤 Dictate` · `⏹ Stop` · `⏸ Pause` |
| Paused | `🎤 Dictate` · `⏹ Stop` · `▶ Resume` |

The labels follow the interface language; with the Spanish interface they are
`🎤 Dictar`, `🔊 Leer`, `⏸ Pausar`, and so on.

The buttons call the same actions as `/dictado`, `/leer`, and `/pausar`. Clicks
depend on the terminal sending mouse events; if it does not, use the commands or
shortcuts. On Windows, `Dictate` opens Win+H and pause works with Edge (SAPI has
no real pause).

## TUI settings

`/ajustes-voz` opens a menu with the options the TUI uses:

- **Interface language** (`es`, `en`, `pt`), shared with Desktop
- **Model** (`base-q5_1` / `small-q5_1`)
- **Language** (`auto`, `es`, `en`, `pt`)
- **Maximum duration** (30/60/120/300 s)
- **Insertion** (`auto`, `type`, `clipboard`, `append`)
- **Read-aloud engine** (`edge`, `system`)
- **Voice** (Edge voice list for the interface language)
- **Rate** (0.8×, 1×, 1.2×, 1.5×)
- **Skip code** (yes/no)
- **Check** whisper.cpp/ffmpeg
- **Install** whisper.cpp or ffmpeg
- **Reset** to the `opencode.jsonc` values

On Windows only the applicable options are shown (interface language, engine,
voice, rate, and skip code); dictation remains Win+H.

Values are saved in the TUI's durable storage. The first time they come from
`opencode.jsonc`; after that the menu selection wins. “Reset” applies the
current JSON options again. TUI dictation and read-aloud settings are
independent from OpenCode Desktop.

The **interface language** is the exception: it is stored on the server and
shared by Desktop and TUI. If you switch to English or Português in
**Settings → Voice dictation → Interface language** in Desktop, the TUI uses it
the next time you open `/ajustes-voz` (and vice versa). The
`🎤 Dictate │ 🔊 Read │ ⏸ Pause` buttons are translated too. The Edge voice list
also follows this language and selects a matching voice automatically.

## Long dictations and review

If the dictation has several lines, the TUI may show it as
`[Pasted ~N lines]` or “pasted N lines.” This is the host's paste summary, not a
whisper.cpp error.

To see every line and correct it before sending, edit the TUI's `cli.json` (not
`opencode.jsonc`):

- Linux: `~/.config/opencode/cli.json`
- Windows: `C:\Users\<user>\.config\opencode\cli.json`
- With `XDG_CONFIG_HOME`: `$XDG_CONFIG_HOME/opencode/cli.json`

```json
{
  "prompt": {
    "paste": "full"
  }
}
```

If the file does not exist, create it with that content. It reloads live,
without restarting the TUI.

You can also open `/ajustes-voz` → **Show full dictation text** to see the path
and example. The plugin does not edit `cli.json`; it only shows the guide.

After the first multi-line dictation, the plugin shows a reminder.

## Requirements

### Windows

- OpenCode TUI on Windows.
- Win+H available (Windows 11).
- For read-aloud, Edge (online) or System.Speech (SAPI).
- `/pausar` and `/pausa` work with Edge; SAPI has no real pause.

### Linux

- OpenCode TUI and the **OpenCode server on Linux**. The whisper.cpp engine is
  Linux-only; if the TUI connects to a Windows server, `/dictado` cannot use
  whisper.cpp.
- `ffmpeg` required:
  ```bash
  sudo apt install -y ffmpeg
  ```
- A whisper.cpp model. The TUI can download it the first time you dictate, or
  from OpenCode Desktop Settings.
- Text insertion:
  - X11 (Xubuntu): `sudo apt install -y xdotool xclip`.
  - Wayland: `wtype` and `wl-clipboard`.
  - WSL: uses the Windows clipboard through `powershell.exe`.
- Read-aloud:
  - `ffplay` (comes with `ffmpeg`) or `mpv`.
  - Fallback without Edge: `spd-say` (`speech-dispatcher`) or `espeak-ng`.
    ```bash
    sudo apt install -y speech-dispatcher espeak-ng
    ```

## How Linux dictation works

1. `/dictado` checks `whisperCppStatus`: engine, model, and `ffmpeg`.
   - If something is missing, it offers to download/install it with a dialog.
2. It tries to record with `ffmpeg` and PulseAudio, then ALSA, then `arecord`.
   - Records mono 16 kHz WAV in `/tmp`.
   - `maxSeconds` limits the duration (60 by default).
3. A second press of `/dictado` stops recording and calls
   `whisperCppTranscribe`.
4. The text is inserted into the prompt:
   - It first tries `client.tui.appendPrompt` if the runtime exposes it.
   - Otherwise, on X11 it uses `xdotool` (ASCII text) or clipboard +
     `Ctrl+Shift+V` (accents/Unicode).
   - On Wayland it uses `wtype`/`wl-copy`.
   - On WSL it copies to the Windows clipboard and tries `Ctrl+Shift+V` with
     `SendKeys`; if that fails, it leaves the text copied.

Keep the terminal focused during recording and insertion.

## How Linux read-aloud works

1. It finds the last assistant message with text.
2. It cleans Markdown with `cleanForSpeech` and splits it into chunks.
3. It requests the MP3 from Edge (`edgeSpeak`) and plays it with `ffplay`/`mpv`.
4. If Edge fails, it uses `spd-say` or `espeak-ng`.
5. `/leer` while speaking stops it; `/pausar` pauses/resumes.

`engine: "system"` skips Edge and uses the local voice directly.

## Options

Initial values are configured in `opencode.jsonc`; after that you can change
them with `/ajustes-voz`:

```jsonc
"plugins": [
  {
    "package": "opencode-voice-dictation",
    "options": {
      "model": "base-q5_1",
      "language": "auto",
      "maxSeconds": 60,
      "insert": "auto",
      "engine": "edge",
      "voice": "es-ES-XimenaNeural",
      "rate": 1,
      "skipCode": true,
      "locale": "auto"
    }
  }
]
```

| Option | Default | What it does |
|---|---|---|
| `model` | `base-q5_1` | whisper.cpp model (`base-q5_1` or `small-q5_1`). |
| `language` | `auto` | Transcription language (`auto`, `es`, `en`, `pt`). |
| `maxSeconds` | 60 | Recording limit (5–300). |
| `insert` | `auto` | `auto`, `type`, `clipboard`, or `append`. |
| `engine` | `edge` | `edge` or `system` for read-aloud. |
| `voice` | `es-ES-XimenaNeural` | Edge voice. |
| `rate` | 1 | Read-aloud rate. |
| `skipCode` | true | Skips code blocks when reading. |
| `locale` | `auto` | Interface language when set to Automatic (`auto`, `es`, `en`, `pt`). The value chosen in `/ajustes-voz` is shared with Desktop and takes precedence. |

## WSL

You can try the Linux TUI in WSL:

- WSLg provides audio output and input through PulseAudio
  (`PULSE_SERVER=/mnt/wslg/PulseServer`).
- `ffplay` plays through WSLg.
- Recording uses `ffmpeg -f pulse -i default`.
- `xdotool` cannot type into Windows Terminal; insertion uses `powershell.exe`
  + clipboard + `SendKeys`.
- The clipboard is passed as base64 and decoded as UTF-8 in PowerShell to
  preserve accents and characters such as `¿`, `ñ`, or `á`.
- The TUI must run **inside WSL**, not from Windows, so that
  `process.platform === "linux"`.
- The OpenCode server must run in WSL/Linux for whisper.cpp.

Check the audio:

```bash
sudo apt install -y pulseaudio-utils
pactl info
pactl list short sources
ffmpeg -f pulse -i default -t 3 -ar 16000 -ac 1 /tmp/test.wav
ffplay /tmp/test.wav
```

If there is no source, WSLg is not receiving the microphone; use an existing WAV
to test transcription.

## Troubleshooting

| Symptom | Cause / solution |
|---|---|
| “Could not open the microphone” | Install `ffmpeg`/`alsa-utils` and check the input device. In WSL, check `pactl`. |
| “No speech was recognized” | Silent or too-short microphone input; move closer to the microphone and try again. |
| It does not insert the text | X11: install `xdotool` and `xclip`. Wayland: `wtype` and `wl-clipboard`. WSL: check the Windows clipboard. |
| The text is copied but not pasted | Paste with `Ctrl+Shift+V` (or `Ctrl+V`, depending on the terminal). Use `insert: "clipboard"` to skip automatic pasting. |
| `/dictado` says the server is not Linux | The TUI is connected to a Windows server; whisper.cpp is only available on Linux. |
| “whisper.cpp is not ready” | Download the engine/model from the TUI or from Desktop Settings. |
| ffmpeg is missing | The TUI offers to install it; manually: `sudo apt install -y ffmpeg`. |
| `/leer` has no sound | Check `ffplay`/`mpv` and the output device. In WSL, check WSLg. |
| The fallback voice fails | Install `speech-dispatcher` or `espeak-ng`. |
| `/pausar` says it cannot pause | The player does not expose pause (for example, the Windows WinRT player). |

## Privacy

- On Linux the audio is recorded locally and sent to the OpenCode server; if the
  server is local, it never leaves the computer.
- Edge sends the text to Microsoft to synthesize the voice. Use
  `"engine": "system"` to avoid it.
- The clipboard is used to insert the text when there is no prompt API; it may
  replace the previous contents.
