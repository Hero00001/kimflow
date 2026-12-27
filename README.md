# KimFlow

KimFlow is a desktop dictation app for Windows. Press a hotkey, talk, and the text is pasted into whatever app has focus. It runs as an Electron app with a vanilla TypeScript renderer, and it can transcribe on your machine (whisper.cpp or SenseVoice) or in the cloud (Deepgram, Speechmatics).

There is no browser tab and no account. Audio stays on your computer unless you pick a cloud engine.

## How a dictation flows

```mermaid
flowchart TD
    A["Hotkey or record button"] --> B["Renderer captures the mic<br/>MediaRecorder"]
    B --> C["Convert to 16 kHz mono WAV"]
    C --> D{"Selected engine"}
    D -->|Local: whisper.cpp| E["whisper-cli"]
    D -->|Local: SenseVoice| F["sherpa-onnx sidecar"]
    D -->|Deepgram| G["Deepgram API"]
    D -->|Speechmatics| H["Speechmatics API"]
    E --> I["Rule cleanup"]
    F --> I
    G --> I
    H --> I
    I --> J{"AI polish on?"}
    J -->|Yes| K["Gemini rewrite"]
    J -->|No| L["Transcript"]
    K --> L
    L --> M["Save to history"]
    M --> N{"Translation on?"}
    N -->|No| O["Paste transcript"]
    N -->|Yes| P["Gemini translation"]
    P --> Q["Paste translation"]
```

A few details the picture leaves out:

- The main window owns the microphone stream. The floating widget only sends commands to it, so both windows drive the same session.
- Cleanup runs once, inside the engine. Running it again after transcription used to delete words a second time.
- AI polish and translation are best effort. If Gemini fails, the transcript is still shown, pasted, and saved.
- Cancel drops the result at every stage, including a late Gemini reply. A cancelled dictation is never pasted or saved.

## Two windows, one recording session

```mermaid
flowchart LR
    subgraph Main["Main process"]
        M["main.cjs<br/>IPC, windows, hotkeys"]
        R["backend/recorder.cjs<br/>session state and pipeline"]
        M <--> R
    end
    subgraph Renderer["Renderer"]
        W["Main window<br/>Transcribe, History, Settings"]
        F["Flow-bar widget<br/>commands only"]
    end
    W -->|"stop-recording (WAV)"| M
    F -->|"overlay-action"| M
    M -->|"recording-state, transcript, history"| W
    M -->|"recording-state, mic-level"| F
```

## What it does

- Global capture hotkey (default `Ctrl+Shift+Space`) and an in-app record button. The optional pause hotkey is off by default because a global shortcut takes its keys from every app.
- Toggle or push-to-talk recording, capped at 10 minutes.
- A draggable flow-bar widget that mirrors idle, listening, paused, and processing states. The older text overlay is still there as a fallback.
- Local and cloud transcription, with a fixed input language or auto-detection.
- Rule-based cleanup (off, light, thorough), optional Gemini AI polish, and a custom vocabulary list.
- Optional Gemini translation of the finished transcript.
- History of the last 100 dictations, with search and the engine, model, and cleanup mode that produced each one.
- Interface in English, Arabic, or Chinese, dark/light/system theme, and an accent color.
- Paste-back through a persistent Windows SendInput helper, with a clipboard fallback when injection fails.

## Engines

| Engine | Runs | Needs | Notes |
|---|---|---|---|
| Local Whisper | Your PC | `whisper-cli` and a ggml model | Models: tiny, base, small, medium. Engine builds: CPU, NVIDIA (CUDA 11.8), AMD/Intel (Vulkan). You can also point it at your own binary. |
| Local SenseVoice | Your PC | sherpa-onnx sidecar and the int8 model | Only handles Chinese, Cantonese, Japanese, and Korean, and only when selected as the local engine. Everything else falls back to whisper.cpp. No hotword support, so the vocabulary list is ignored. |
| Deepgram | Cloud | API key | `nova-3` or `nova-2`, picked per request. See below. |
| Speechmatics | Cloud | API key | Sends the WAV to Speechmatics. No model choice. |

Deepgram's model is resolved per request. Auto Detect asks `nova-3` for multilingual (`language=multi`). A specific language uses `nova-3` when it is in nova-3's single-language set, and `nova-2` otherwise (with `detect_language: true` for auto). If you force `nova-3` for a language it cannot handle alone, it is downgraded to `nova-2` instead of failing.

## Getting started

You need Node.js 24 (what CI uses and what Electron 45 bundles), npm, and a microphone. Windows is the only tested target. The macOS and Linux build configs still exist, but nobody releases from them.

```bash
git clone https://github.com/Hero00001/kimflow.git
cd kimflow
npm install
npm run electron-dev
```

`npm run electron-dev` starts Vite on port 1420, waits for it, then launches Electron. The first launch downloads the Electron binary (about 250 MB) if it is not cached yet. `npm run dev` serves the renderer alone. Test through Electron, since mic permissions, hotkeys, paste, and the widget only work there.

| Command | What it does |
|---|---|
| `npm test` | Runs the `node --test` suite |
| `npm run build` | Typechecks with `tsc`, then builds both renderer entries into `dist/` |
| `npm start` | Builds, then launches Electron from the local build |
| `npm run pack` | Unpacked app in `dist-build/` |
| `npm run dist` | NSIS installer in `dist-build/` |

## Setting up a local engine

Open Settings, then the Speech section.

1. Pick Local as the engine.
2. Choose Whisper.cpp or SenseVoice as the local engine.
3. Download a model: Tiny, Base, Small, or Medium for Whisper; the int8 model for SenseVoice.
4. Download an engine build (CPU, NVIDIA, or AMD), or open Advanced, browse to your own `whisper-cli`, and hit Recheck.

Everything is stored under `~/.kimflow`: models, extracted engine binaries, and the sherpa runtime. Downloads are checked against pinned SHA-256 hashes, and a mismatch is rejected instead of extracted.

## Cloud engines

Deepgram: paste an API key, pick a model (Auto, Nova 3, or Nova 2), and test the connection. The test lists your projects through the SDK, with a 15 second timeout.

Speechmatics: paste an API key and test the connection. Nothing else to configure.

Keys are not written to `config.json`. They are encrypted with Electron's `safeStorage` and stored as binary blobs in the app's user data folder (`%APPDATA%\KimFlow\` on Windows), next to the `Local State` file that holds the decryption key. Treat that folder as sensitive.

## Translation, cleanup, and vocabulary

Translation runs after transcription and never replaces the engine. Only text goes to Gemini, never audio. Turn Translation on, paste a Gemini API key, and choose a target language. The transcript appears right away; the translation fills its panel and becomes what gets pasted.

The Gemini model field is optional. Leave it empty and KimFlow picks the first available model from its preference list. The field checks the id against the API as you type. Audio-only Live Translate models are rejected because they do not take text input.

Cleanup has three levels:

| Level | What it does |
|---|---|
| Off | Nothing |
| Light (default) | Removes fillers and repeated words, converts spoken punctuation |
| Thorough | Adds phrase-level hedges, self-correction restarts, and word deletions |

The cleanup rules match English only. Other languages pass through mostly untouched.

AI polish is a separate switch that sends the cleaned transcript to Gemini for a rewrite. If it fails, you get a warning and the rule-cleaned text.

Custom vocabulary is a list of names and terms you want spelled correctly. It goes to Whisper as a prompt, to Deepgram as `keyterm` (nova-3) or `keywords` (nova-2), and to Speechmatics as `additional_vocab`. SenseVoice ignores it.

Interface language is separate from input language and translation target. Input language has 28 languages plus Auto Detect; translation targets are those same 28 languages.

## Where files live

| Path | Contents |
|---|---|
| `~/.kimflow/config.json` | Non-secret settings |
| `~/.kimflow/history.json` | Last 100 dictations, plus a `.bak` copy |
| `~/.kimflow/ggml-*.bin` | Whisper models |
| `~/.kimflow/whisper-cli.exe` and friends | Downloaded engine binaries |
| `~/.kimflow/sherpa-model/` | SenseVoice model and runtime |
| `%APPDATA%\KimFlow\` | Encrypted API keys and `Local State` |

Older installs that used `~/.typr` are migrated to `~/.kimflow` on startup.

## Project layout

```text
.
├── main.cjs                  Electron main process, windows, IPC
├── preload.cjs               contextBridge API for the renderer
├── index.html                Main window markup
├── backend/
│   ├── recorder.cjs          Session state, pipeline, paste, history
│   ├── transcribe.cjs        Routes to the engine modules
│   ├── engines/              deepgram, speechmatics, local-whisper, sherpa
│   ├── settings.cjs          Load/save, normalization, migrations
│   ├── secrets.cjs           safeStorage-backed keys
│   ├── history.cjs           history.json with backup rotation
│   ├── paste.cjs             Clipboard and platform paste
│   ├── paste-helper.cjs      Persistent Windows SendInput helper
│   ├── widget-window.cjs     Flow-bar window and click-through
│   ├── overlay-window.cjs    Legacy overlay window
│   ├── hotkeys.cjs           Global shortcuts
│   ├── polish.cjs            Rule-based cleanup
│   ├── vocabulary.cjs        Custom words mapped per engine
│   ├── gemini.cjs            Gemini translation and AI polish
│   ├── model-download.cjs    Model registry, checksums, extraction
│   ├── engine-download.cjs   whisper.cpp engine builds
│   └── ...                   audio, languages, logging, number formatting
├── src/
│   ├── main.ts, recording.ts Renderer entry and capture state
│   ├── audio/                MediaRecorder, WAV encoding, mic meter
│   ├── settings-form.ts      Settings page wiring
│   ├── history.ts            History page
│   ├── i18n/                 en, ar, zh locales
│   ├── widget/               Flow-bar widget html, css, js
│   └── overlay.html, overlay.ts  Legacy overlay entry
├── scripts/                  Output cleanup, smoke checks, screenshot helper
├── test/                     node --test suite
└── .github/workflows/        ci.yml and release.yml
```

## Troubleshooting

| Symptom | What to try |
|---|---|
| Microphone list is empty | Grant OS mic permission (Windows: Settings → Privacy & security → Microphone → allow desktop apps), restart KimFlow, pick Default Microphone if the old device is gone. |
| Recording does not start | Another app may own the hotkey. Try the record button. Check the hotkey is valid, like `F5` or `Ctrl+Shift+Space`. In dev mode, keep `npm run electron-dev` running. |
| Pause hotkey does nothing | It is off until you set it in Settings → Input. An empty field disables it. If another app owns the combination, KimFlow keeps the capture hotkey and the previous pause binding. |
| Local Whisper fails | Download the model, hit Recheck on the binary, and try the CPU build. |
| SenseVoice fails | Download both the model and the sherpa runtime. It only handles zh, yue, ja, ko and falls back to Whisper otherwise. |
| Deepgram or Speechmatics key error | Trim spaces from the key, confirm it is active, check the selected engine, and make sure HTTPS to the provider works. |
| Widget is not clickable | Run the Electron app, not the browser page. The capsule is visuals only: drag it to move it, and control recording with the hotkey or the main window. Restart after upgrading. |
| Text is not pasted | Keep the target app focused. macOS needs Accessibility permission; Linux needs `xdotool` on X11. On Windows, an elevated window ignores input from a non-elevated KimFlow. The transcript is still in the app and on the clipboard. |
| Packaging fails on Windows | Something is holding `dist-build/resources/app.asar` (Defender, Explorer, or a leftover `app-builder`). Close Explorer at that folder and retry; reboot if it stays locked. |

## Contributing

Commits go straight to `main`, no feature branches. Before committing:

```bash
npm test
npm run build
node --check main.cjs
node --check preload.cjs
```

Keep changes focused. Don't commit API keys, downloaded models, `dist/`, `dist-build/`, `dist-electron/`, or your `~/.kimflow` folder.

## License

MIT. See `LICENSE`.
