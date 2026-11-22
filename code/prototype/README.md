# MiniMate Wi-Fi conversation prototype

A **local, single-user prototype**, not a deployed cloud service. Keep the Mac on.
The computer records and plays audio. The ESP32 only receives expression commands over Wi-Fi.
No API key is used: the official Sign in with ChatGPT local SDK handles user authorization.
The UI never fabricates a model reply, transcription, device identity or heartbeat.

## Start on this Mac

Double-click `start.command`, or `npm start`, then open <http://localhost:8787> in **Chrome or Edge**.
Use `npm run setup` on a fresh Apple Silicon Mac (Node >=22.13, Homebrew required).
Setup downloads the official SDK at the pinned revision and Whisper's multilingual small model (~465 MiB).
Existing Arduino sketches are preserved. Dependencies and private data are gitignored.

1. Click **Continue with ChatGPT**, then **打开官方登录页面**. Complete login/consent yourself.
2. Wait for **套餐已授权** and the actual account model list. Login alone does not prove inference works.
3. You can first type a short message and press Send. A real reply will be spoken using browser/OS speech synthesis.
4. For speech: Start recording, speak, Stop recording. Audio is decoded to 16kHz mono WAV and locally transcribed by whisper.cpp; the text goes to the authorized ChatGPT model.
5. Reply text stays visible if playback is blocked. Click **再听一次** to retry system speech.

Recordings are capped at 60 seconds, sent only to the loopback server and removed from temporary disk storage after processing. Transcript/history lives in page memory and is sent to the model; clearing the UI does not delete anything already processed by OpenAI. Only the last four exchanges are sent for context. No raw audio goes to OpenAI in this version.

## Board and Wi-Fi

Upload `../firmware/MiniMate_WiFi/MiniMate_WiFi.ino` (also copied to `~/Documents/Arduino/MiniMate_WiFi/`).
ESP32S3 Dev Module; Flash 16MB; OPI PSRAM; USB CDC enabled; Hardware CDC and JTAG; Adafruit GFX.
Keep existing working ILI9341 wiring: CS10, MOSI11, SCK12, DC13, RESET21, MISO18, common ground and verified 3.3V display power.

1. Close Arduino Serial Monitor. Connect USB once; select **识别并关联 ESP32 → 通过 USB 识别设备**.
2. The custom firmware reports the chip and a persistent `MM-` ID derived from the chip MAC. This is an identifier, not hardware attestation. A stock ESP32 does not speak this protocol.
3. Enter 2.4GHz Wi-Fi SSID/password and the Mac's suggested device service address, e.g. `http://192.168.1.10:8788`.
4. Save; the board stores configuration in NVS and restarts. **Saved** is not **online**. Wait for authenticated heartbeats and an applied expression in the UI.
5. Try the expression buttons. After provisioning USB is only needed for power; the computer must remain running.

If no heartbeat: check Wi-Fi password, local address, macOS incoming-network access, same LAN, and client isolation. Campus captive portals / enterprise Wi-Fi are not implemented. Use an ordinary 2.4GHz WPA2/compatible personal network. Address changes require re-provisioning. This first version supports private IPv4 HTTP only, not internet endpoints.

### State protocol

- `HELLO\n` -> `MM_HELLO {id,chip,firmware}` via USB.
- `CONFIG|base64(ssid)|base64(password)|base64(httpOrigin)|64-hex-device-token\n` -> `MM_CONFIG_OK`, then restart.
- Board POSTs `{id,applied}` to `/device/poll` with a per-device Bearer token every ~350ms. Returns a plain state name.
- Server marks online only after authenticated polling; >5s absent means offline.
- Board displays OFFLINE if no successful poll for >6s. Display runs separately from blocking network requests.
- Page refreshes expression leases every 3s. No refresh for 12s resets desired state to IDLE, so a closed page cannot leave the robot speaking forever.
- SPEAKING begins on the browser speech `start` event, ends on `end`, error or cancellation. It is an animation, not lip sync/audio-level tracking.

## Security and scope

Dashboard and account APIs bind **127.0.0.1:8787 only**, with Host/Origin checks and a per-process same-origin request token. Device-only port **8788** binds the LAN; it does not expose model or account APIs. Tokens are independently provisioned; server stores only their hashes. Re-provisioning revokes the previous device token.

ChatGPT credentials are encrypted AES-256-GCM with a random key in macOS Keychain (`MiniMate ChatGPT`, account `credential-key-v1`). SDK OAuth checks and refresh remain unmodified. A Keychain prompt, if any, must be handled by the user. Never copy another app's credentials or commit `.data/`.

LAN device traffic is HTTP for this isolated prototype; credentials in ESP32 NVS are not encrypted against physical extraction. **Do not expose port 8788 on the public internet.** Cloud production requires TLS certificate verification, account/device ownership, durable storage, quotas and an approved remote-hosted AI provider path. This SDK integration does not automatically grant permission for hosted commercial apps. Supabase is not configured or deployed.

## Dependencies and licensing

- Official source: https://github.com/openai/sign-in-with-chatgpt-devkit at `0a36fefeb913055c8c7a1a29b63d82b96b2e841a`.
- SDK is under its own **Noncommercial License v1.0**, not MIT. Its license/notices remain in `.runtime/siwc`; review before commercial use/distribution. Our setup updates its vulnerable transitive `undici` dependency; SDK source is unchanged.
- whisper.cpp: https://github.com/ggml-org/whisper.cpp (MIT); model: multilingual `small`.
- System speech is synthesized speech. Voice availability depends on OS/browser; this is not OpenAI TTS.

Overrides: `PORT`, `DEVICE_PORT`, `WHISPER_BIN`, `WHISPER_MODEL`, `FFMPEG_BIN`.
`npm test` uses explicitly injected provider doubles for protocol/error tests; these are never used by the live app.

## Verified here (2026-11-18)

- Firmware compiles: 986887 bytes flash, 47760 bytes global RAM.
- Protocol tests: unauthorized access, cross-origin protection, device registration/token rotation, true heartbeat/ack, lease expiry/offline, concurrent request rejection and cancellation.
- Real local transcription of generated English test speech: “Hello mini-mate, please help me plan my day.”
- Browser: dashboard, model-required controls, expression preview, provisioning form.
- Real Chinese generated-speech transcription: “你好,我是minimate,今天我们来测试语音识别和屏幕表情。” (~1.28s processing here; not a real microphone test).
- Browser speech start/end events confirmed SPEAKING -> IDLE; audible speaker output still requires the user to confirm.
- Pending physical acceptance: USB board identification, actual Wi-Fi, physical display transitions and actual microphone permissions/recording.
- User completed ChatGPT login and plan authorization. Real model discovery and a GPT-6.2-Sol reply succeeded through the dashboard. No API key or simulated reply was used.

### Search and voice update (2026-11-18)

- Replies enable the official Responses `web_search` tool by default, with an optional UI switch. The model chooses when to search. Search use is determined from completed SSE tool items, not from the model claiming it searched (the SIWC final response can have an empty `output`). HTTP(S) links are clickable and spoken output omits links/Markdown.
- `scripts/siwc-web-search.patch` extends the pinned official SDK with the search option and citation metadata. Setup applies it idempotently; upstream license/notices remain in place. Do not replace the SDK with an unpatched build.
- Voice now prioritizes normal Mandarin Tingting / English Daniel rather than the first matching voice (which can be Eddy). Voice, rate and preview controls are available. This remains macOS/browser synthesis, not a neural cloud voice; quality depends on installed system voices.
- Wi-Fi setup: upload MiniMate_Final, close Arduino Serial Monitor, open localhost:8787 in Chrome/Edge, identify the USB board, enter 2.4 GHz Wi-Fi and the offered LAN server address, save and wait for the actual online heartbeat. Use AUTO if a serial FACE command locked the expression. Current firmware also supports Wi-Fi speech playback on the MAX98357A.

### British butler voice preset

The default automatic English voice is Daniel (en-GB), with rate 0.95 and pitch 0.95. Preview uses an English greeting. Replies default to concise British English even for Chinese input; explicit requests for another language are respected. Chinese replies still automatically use Tingting. The voice override has a separate storage key so an old character-voice choice does not override the new preset. This is system speech, not a film voice clone. Local preview WAV uses macOS Daniel at 170 words/minute; browser pacing/pitch can differ slightly.

### Neural British voices (current default)

Fable and George now run locally through Kokoro-82M (kokoro-js 1.2.1, Apache-2.0), with natural pitch and speed 1.0. Fable is the default; Daniel remains a system fallback option. This supersedes the earlier lowered-pitch Daniel preset. Models cache under `.runtime/tts-cache`; initial download is about 320 MB. Conversation text is synthesized locally, not sent to a TTS service. Mandarin still uses system speech.

`POST /api/speech` uses the same loopback/origin/CSRF protection, request lock and cancellation as transcription/replies. Synthesis runs in a worker; Stop terminates active inference and releases browser audio. The UI shows THINKING while synthesizing and SPEAKING only on audio playback. Full WAV is generated before playback in this version. `node scripts/check-speech.mjs` checks real WAV generation, cancellation and restart; `npm test` covers API validation and access control. `sharp` is overridden to a patched release; npm audit reports zero vulnerabilities at installation.

### Review recordings before sending

Recording now stops at an editable draft. Only Send invokes GPT. Stop-and-transcribe, discard, restart, and switch-to-typing are distinct actions; switching to typing preserves an existing draft. Restart replaces the draft and starts a fresh capture. Cancelling during transcription ignores late results; late permission grants release only the superseded stream. Four interaction tests exercise these races and explicit-send behavior with mocked media/HTTP boundaries, without recording user audio.

Replies default to low reasoning on the same model, with medium available as Standard. Search remains enabled on demand, with instructions to avoid it for ordinary conversation. The SDK patch forwards reasoning effort. NDJSON text deltas now display as generated; final citations/history are accepted only on a completed result. Speech synthesis still starts after completion. No priority service tier or second model request is added. Lower effort is not a per-request latency guarantee and can reduce complex-task quality: one small live pair measured medium 3.309 s and low 5.009 s, so that pair did not demonstrate a speedup. `npm test` covers recording lifecycle, streamed responses/errors, and API boundaries (9 tests).

### Robot speaker over Wi-Fi (Final protocol 2)

With an associated device and the default playback destination, English Kokoro speech is delivered to the MAX98357A speaker. Computer playback remains selectable. The new firmware must be uploaded once; stored Wi-Fi provisioning is retained. Start at 12% gain. Browser system voices and Mandarin remain computer-only in this prototype.

The backend validates 24 kHz mono PCM16 WAV and queues bounded, gain-scaled PCM (60 s maximum) in memory for the authenticated device. Poll protocol 2 returns `FACE|jobId`; `/device/audio/jobId` requires the same device bearer token and device ID. No audio is persisted. The ESP32 downloads into PSRAM, rechecks the command to reject cancelled downloads, then plays via I2S pins 7/15/16. Actual audio-task acknowledgements drive playback completion and SPEAKING. Done, cancellation and expiry discard the server buffer. Jobs expire after 120 s. Loss of heartbeat stops ongoing playback after 6 s; download timeout is 10 s. Browser Stop and page exit request cancellation; ordinary stop latency is roughly one poll plus the DMA tail, not sample-instantaneous. This is still a Mac-hosted prototype, not a standalone cloud robot.

Hardware acceptance: authenticated transfer of a 234,000-byte / 4.875-second utterance completed; ESP32 reported buffered → playing/SPEAKING → done → IDLE. User confirmed audible, clear speech at 12% but too quiet. UI default raised to 25%; the browser preview-to-robot flow completed, and a second preview was cancelled during actual playback via Stop. Final firmware was compiled/uploaded with existing Wi-Fi credentials preserved. Automated checks: 11 passing tests. The Mac backend remains required.

Crackle diagnostic trial: direct-IDF I2S with 160 ms DMA buffering, priority 4 and 5 ms utterance ramps uploaded successfully. A 360,000-byte / 7.5 s speech trial passed ESP32 CRC A9504DF0. Download took 1760 ms, local synthesis 2080 ms, maximum inter-write gap 117 us and maximum blocking write time 19969 us. Firmware reported done. These measurements do not establish analogue audio quality; user listening confirmation is required. No inference about the old firmware's underrun rate is supported by this single new-firmware trial.

### Hotspot download recovery (2026-11-18)
- The web player now waits through temporary device-offline status, within the existing two-minute job lifetime, instead of cancelling the job immediately.
- Final firmware retries unsuccessful downloads after a two-second backoff. Downloaded PCM is retained until a fresh poll confirms that the job is still wanted; a slow download no longer discards its own buffer because it prevented heartbeats.
- Downloads allow up to 45 seconds while making progress (five-second stall timeout). CRC validation still precedes playback. Retries restart the download; byte-range resume and progressive playback are not implemented.
- Wi-Fi power saving is disabled to reduce potential transfer latency; actual hotspot speed remains network-dependent. Completed, expired, or explicitly stopped jobs are not replayed. Disconnection during actual playback still follows the existing stop behavior.

### Independent heartbeat and download tasks (2026-11-18)
Final firmware now runs HTTP audio downloads in a dedicated FreeRTOS task with its own HTTP client. The network task continues polling every 350 ms during transfers. Queues transfer download requests and exclusive PCM ownership; only a successful fresh poll can enqueue a completed download for playback. Cancelled or replaced IDs abort transfers, while failed transfers retain the existing retry policy. Actual Wi-Fi disconnect events log `MM_WIFI_DISCONNECTED reason=...` separately from service-heartbeat timeouts.

### Noise isolation diagnostic
Final keeps the latest downloaded PCM in PSRAM (replaced by the next speech, lost on reset) for identical-sample replay. After normal playback completes, serial commands `DIAG A` (Wi-Fi off, screen refresh frozen), `DIAG B` (Wi-Fi on, screen frozen), or `DIAG C` (Wi-Fi and animation on) select the condition. Wait for radio transition before sending `REPLAY`. `STOP` interrupts replay; `DIAG OFF` restores normal behavior after playback. A freezes refresh only, not the backlight. Diagnostic replay bypasses network leases, uses the same gain/PCM/I2S path, and logs the PCM CRC plus radio/display state. Do not submit web speech jobs during these listening comparisons. Audible noise requires human confirmation.

For a model-independent steady-tone comparison, enter `DIAG A`, wait for radio off, then send `FIXED`: 440 Hz for 5 seconds, fixed PCM peak 1200/32767, with 20 ms edge ramps only. This is a low-level diagnostic, not proof of clean output at all speech amplitudes/frequencies. `DIAG OFF` restores Wi-Fi and animation after completion.

`FIXED` now precomputes all 120000 stereo frames (480000 bytes in PSRAM), then submits one I2S write with a seven-second timeout. Frequency, gain and edge ramps match the previous chunk-generated tone. The log records bytes accepted, driver error and write elapsed time; these are not physical audio-quality or definitive DMA-underrun measurements. This bounded diagnostic may take up to seven seconds to respond to STOP during the blocking write; ordinary speech playback is unchanged.

### Interface language
Use the header’s 中文 / EN switch to change the interface language without reloading. The selection is saved in this browser. Controls, device status, pairing guidance and known local errors follow the selected language; conversation content, input drafts, device names and model/voice selections are preserved. This does not change the assistant’s response-language instructions.

### Explicit long-term memory and persistent chat

No ESP32 connection is needed. SQLite stores text in `.data/memory.sqlite` (gitignored, owner-only file permissions, not encrypted at rest). Node >=22.13 is required for built-in SQLite without the experimental flag. Records are isolated by the SDK login profile ID; reconnecting an existing profile keeps its data, while registering a new profile does not migrate old data.

Use the bilingual Memory panel to add, edit or delete notes, or send `记住：我喜欢简短的回答` / `Remember that I prefer short answers`, `忘掉：简短的回答` / `Forget concise answers`, or `你记得我什么` / `What do you remember about me?`. These explicit commands are handled locally, not inferred from model output. Partial matches delete only when unambiguous; otherwise use the panel. Updating or deleting a note also removes chat turns containing its exact old text. Paraphrases may remain: clear chat separately if needed. Passwords and other secrets should not be added as memories.

Only completed exchanges are persisted. The latest 100 exchanges are restored in the UI after refresh/restart. The server supplies the last four ordinary exchanges plus up to eight saved notes (3,000-character budget, keyword-ranked with recent-note fallback) to the model. The browser cannot inject earlier history or select another account's store. Clear chat deletes that profile's chat records but keeps saved notes; disconnecting hides data without deleting it. Unsent drafts are not persisted. Existing chats from before this feature cannot be recovered after they have already been closed.

This first version has no automatic fact extraction, semantic search, rolling summaries or cloud sync. Memory retrieval makes relevant data available to the model, not a guarantee that every detail will be used correctly. Tests use temporary profiles and mocked model responses to cover persistence, isolation, context injection, deletion and failure behavior without consuming account quota.

### Expressive MiniMate face
The web face now uses the approved original canvas study (see `docs/previews/minimate-face-study` at the repository root). Listening tilts and opens the eyes, thinking alternates their movement, speaking animates a small mouth, and happy/curious states have distinct silhouettes. It follows existing conversation states, supports pointer gaze while idle and respects reduced-motion preferences. Mouth movement indicates playback state; it is not audio-amplitude or phoneme lip sync. MiniMate Final now also renders the expressive face on its TFT.

### Hands-free robot microphone (Mac prototype)

Run `sh scripts/setup-wake.sh` once and flash the current MiniMate Final firmware. Keep the paired board connected by USB for audio and Wi-Fi for display and speaker. Select the board, save an English wake name (default Jarvis), then enable hands-free conversation. Say “Hey Jarvis” and the question together. While enabled, raw audio streams to a local sherpa-onnx English keyword spotter. Only triggered utterances go to local Whisper; their transcripts are sent automatically through the usual chat and playback flow. Closing the tab or switching off hands-free stops listening. Manual recordings still go to draft review.

Set a wake response alongside the name; leave it blank for silent wake. Saving synthesizes it locally (Kokoro English or macOS Tingting for Chinese). Enabling hands-free loads the verified clip into ESP32 RAM once per clip or restart. After a brief pause the speaker plays the cached clip, then the microphone waits up to seven seconds for the question. Continuous name-plus-question speech skips the prompt. This prototype listens for follow-up speech after playback completes.
