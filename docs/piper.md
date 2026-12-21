# Piper (offline read-aloud)

Piper is an optional, fully offline neural text-to-speech engine for the **Read**
action. It is not a dictation engine: dictation still uses Win+H, System.Speech,
WhisperX, whisper.cpp or Nemotron.

The plugin does **not** bundle Piper, install it, or ship voice models. You
install the engine yourself, and the plugin detects it and runs it only through
its public commands.

## 1. Install Piper

Install the Python package with pip:

```bash
pip install piper-tts
```

The plugin checks for `python3 -m piper_tts`, `python3 -m piper`, `python -m
piper_tts`, `python -m piper` and `py` on Windows. If you use a virtual
environment or a non-standard Python path, open **Settings → Voice dictation →
Piper → Python executable** and enter the path (for example
`C:\Users\you\venv\Scripts\python.exe` or
`/home/you/venv/bin/python`). Press **Check Piper** to verify it.

The plugin never runs `pip install` for you.

## 2. Choose Piper

In **Settings → Voice dictation**:

1. Set **Voice engine** to **Piper (offline, neural)**.
2. Press **Check Piper** if the status is not available yet.
3. Install a voice from the catalog, or import one of your own (below).
4. Pick the reading voice and press **Test voice** or use the **Read** pill.

In the TUI, `/ajustes-voz` → **Motor de lectura** → **Piper (offline)**, then
**Voz** to choose an installed voice. Voice installation and import are done in
Desktop.

## 3. Catalog downloads

The catalog only contains entries with license information. Entries marked
**Verified commercial use** were checked against Piper's commercial-use
documentation; entries marked **License unverified** are shown with an explicit
warning and require an extra confirmation before downloading.

- Spanish (Spain): `es_ES-davefx-medium` (CC0), `es_ES-sharvard-medium` (CC BY
  3.0), `es_ES-carlfm-x_low` (public domain).
- Spanish warning entries: `es_MX-claude-high`, `es_MX-ald-medium`,
  `es_AR-daniela-high` (check the license before use).
- English warning entry: `en_US-lessac-medium` (the Lessac corpus restricts
  commercial use).

Downloading uses the official Piper command:

```text
python -m piper_tts.download_voices <voice> --data-dir <plugin data folder>
```

or `piper.download_voices` depending on the installed package. The panel asks
for confirmation, shows progress and lets you cancel. The `MODEL_CARD` is
fetched next to the voice when available; keep it with the voice files.

Voices are stored under the plugin's local data folder:

- Windows: `%LOCALAPPDATA%\opencode-voice-dictation\piper\`
- Linux: `~/.local/share/opencode-voice-dictation/piper/`
- macOS: `~/Library/Application Support/opencode-voice-dictation/piper/`

### Windows projects vs WSL projects

The plugin's server half runs wherever the OpenCode server runs for that
project. A Windows project uses Windows Piper and Windows voices; a WSL project
uses WSL Piper (`python3 -m piper_tts`) and the WSL data folder.

On WSL, the plugin also discovers voices installed on Windows under
`/mnt/c/Users/<user>/AppData/Local/opencode-voice-dictation/piper`. If Piper is
installed inside WSL (`pip install piper-tts`), a WSL project can read using
those Windows voices without downloading them again. Deleting a Windows voice
from WSL is blocked so the original is not removed.

Each side keeps its own folder, but the plugin can synchronize the two
libraries. Desktop Settings → Piper shows a summary such as
`Windows: 4 voices · WSL: 1 voice` with how many voices are missing on each
side, and a **Sync voices** button. Synchronization copies only missing
`.onnx`, `.onnx.json` and `MODEL_CARD` files in both directions; it never
overwrites existing voices or deletes anything.

Inside WSL you can also manage voices from the TUI: `/ajustes-voz` → **Motor de
lectura → Piper (offline)** → **Instalar voz de Piper**, **Importar voz de
Piper**, **Eliminar voz de Piper**, **Sincronizar voces de Piper**, **Comprobar
Piper** and **Python de Piper**.

## 4. Import your own voice

Use **Piper → Add voice → Browse voice file…** and select a Piper `.onnx` model.
The matching `.onnx.json` file must be in the same folder with the same stem
(for example `my_voice.onnx` and `my_voice.onnx.json`). If a `MODEL_CARD` file
is next to them, it is copied too.

The plugin validates the JSON config, copies the files into its data folder and
adds the voice to the list; the originals are left untouched. Imported voices
are marked as custom and user-provided, and you are responsible for their
license. Use **Delete voice** to remove only the plugin's copy.

## 5. Privacy and licenses

- Piper runs locally; no text is sent to a server.
- The plugin is MIT-licensed and does not include GPL Piper code or voice
  models. Piper/piper1-gpl and voice licenses belong to their respective
  authors.
- If a voice is marked unverified, the plugin shows a warning and asks for
  explicit confirmation; it does not guarantee commercial usability.
- Speed uses the existing read rate and maps it to Piper's `length_scale`.
- Piper runs through a persistent local Python worker while the plugin is
  loaded, so the voice model stays in memory between chunks and seeks. Synthesis
  results are also cached by voice, speed and text, making repeated clicks on the
  same words start immediately.
- Read-aloud starts with a short first sentence and synthesizes the next chunk
  while the current one plays, reducing time to first audio for both Piper and
  Edge in Desktop and TUI.
- In Desktop, reading scrolls to the assistant message and shows an overlay with
  the full transcript, the current word highlighted, and clickable words that
  seek to that word. The native OpenCode transcript API does not allow selecting
  text inside a message, so the overlay is the synchronized visual view.
