# MiniMate Final — screen + Wi-Fi speech + speaker

Combined prototype firmware with local-server speech playback; not a standalone/cloud voice robot.
Based on the existing `MiniMate_WiFi` screen/provisioning code and the user-confirmed `MiniMate_Speaker_Test` signal path. The original sketches remain unchanged.

## Upload

Open this directory’s `MiniMate_Final.ino` in Arduino IDE; keep all accompanying header files alongside it.

- ESP32S3 Dev Module, Flash 16MB, OPI PSRAM.
- USB CDC On Boot Enabled; USB Mode Hardware CDC and JTAG.
- Keep Erase All Flash disabled to preserve Wi-Fi credentials.
- Adafruit GFX with its normal dependencies; ESP_I2S/WiFi/HTTPClient/Preferences come with ESP32 Arduino core.

## Wiring (unchanged)

| Module | Pin | ESP32 |
| --- | --- | --- |
| ILI9341 | CS | GPIO10 |
| ILI9341 | MOSI | GPIO11 |
| ILI9341 | SCK | GPIO12 |
| ILI9341 | DC | GPIO13 |
| ILI9341 | RESET | GPIO21 |
| ILI9341 | MISO | GPIO18 |
| MAX98357A | BCLK | GPIO7 |
| MAX98357A | LRC/WS | GPIO15 |
| MAX98357A | DIN | GPIO16 |

Keep the already-working power wiring. Initial quiet-tone configuration uses amplifier VIN and SD at 3V3, GAIN unconnected, and common ESP32/amplifier ground. Speaker goes between amplifier OUT+ and OUT− only, never ground. Power rails must actually be connected; top/bottom rails are not assumed internally joined. This is not a full-power audio supply design. For microphone and LDR wiring see [Functions by Peter](../../../docs/functions-by-peter.md).

## First test (no Wi-Fi required)

Serial Monitor: **115200**, line ending **New Line**. Sound does not play automatically at boot.

1. Wait for `MM_AUDIO_READY`.
2. Send `1`: quiet 440/660/880Hz tones, same amplitude 600 as the standalone test.
3. Send `2`: same tones, amplitude 1200.
4. Eyes switch to SPEAKING during the test, and return to the prior manual or network expression after it finishes.
5. Send `STOP` to stop; `FACE HAPPY` for a persistent manual expression; `AUTO` to return to Wi-Fi control.

A `DONE` log proves only that I2S data was submitted. Confirm actual sound and screen behavior on hardware. A compile is not a hardware test.

## Commands

| Serial line | Action |
| --- | --- |
| `1` / `2` | Quiet / louder speaker test |
| `STOP` | Cancel current and pending test tone |
| `FACE IDLE` | Manual idle |
| `FACE CURIOUS` | Manual curious |
| `FACE LISTENING` | Manual listening |
| `FACE THINKING` | Manual thinking |
| `FACE SPEAKING` | Manual speaking animation (no audio by itself) |
| `FACE HAPPY` | Manual smile |
| `FACE SLEEP` | Manual sleep |
| `FACE OFFLINE` | Manual offline |
| `AUTO` | Follow network state |
| `HELLO` | Board ID and firmware version |
| `p` | Display power register |
| `?` | Help |

Local tone playback overrides manual/network face state; network polling continues. Serial `1`/`2` now mean tones, not the old curious/listening shortcuts. Use named FACE commands to avoid ambiguity.

## Wi-Fi / web prototype

Close Serial Monitor, open <http://localhost:8787> in Chrome and refresh the page to load updated firmware detection. Start `../../prototype/start.command` if necessary. Use **识别并关联 ESP32** for first-time setup. The updated page accepts both `minimate-final-v1` and `minimate-wifi-v1`.

NVS namespace and protocol are unchanged, so an existing Wi-Fi/server/token configuration is retained. If not configured, serial reports `MM_NEEDS_CONFIG` and the screen shows OFFLINE; this does not prevent local speaker testing. Network outage also shows OFFLINE in AUTO mode.

Audio playback owns I2S in a separate task. The main loop owns all SPI/display operations. The Wi-Fi task only updates an atomic desired state. I2S silence drains the configured DMA queue before the SPEAKING override ends.

The current prototype plays GPT replies on the physical speaker over a private LAN. See [Functions by Peter](../../../docs/functions-by-peter.md) for the current feature list.

## Wi-Fi diagnostics

`NET` (also printed after `HELLO` and every 5 seconds) reports whether provisioning is present, Wi-Fi status, IP, last HTTP status and last disconnect reason. No SSID/password/token is printed. A one-time boot scan emits `MM_SCAN`: network count, exact configured-SSID match count and best matching AP signal/channel/auth mode. Zero matches means that scan did not see the configured name, not proof of faulty hardware. Manual retry is now 60 seconds, so it does not interrupt slower connection attempts every 10 seconds; automatic reconnect remains enabled. The web pairing dialog distinguishes router connection from backend connectivity.

## Wi-Fi speech (current implementation)

Final now advertises poll protocol 2 and accepts authenticated 24 kHz, mono, signed little-endian PCM16 from the local prototype server. A complete utterance (maximum 60 s / 2.88 MB) is buffered in PSRAM; therefore OPI PSRAM must be enabled. I2S output is 24 kHz stereo with duplicated mono channels. Existing speaker pins and test-tone commands are retained. `MM_AUDIO_BUFFERED`, `MM_AUDIO_PLAY`, `MM_AUDIO_END` distinguish download, playback and completion. These logs prove software progression, not audible speaker quality.

Stop on the webpage cancels the queued job. Playback overrides screen state only while the audio task is sending sound and draining its DMA tail. Network loss stops playback after 6 s. Upload the new firmware once without erasing all flash; Wi-Fi settings remain in NVS. If the TFT stays white after upload, fully remove/reapply USB power as in the previous recovery.

### Intermittent crackle diagnostic revision

Audio now uses the ESP-IDF standard I2S driver directly (same Philips I2S format, pins and 24 kHz rate), with 8 × 480-frame DMA buffers (160 ms), 256-frame writes and audio-task priority 4. End-of-playback silence drains 4096 frames, more than the 3840-frame DMA capacity. A 5 ms start/end envelope avoids hard utterance boundaries. `MM_AUDIO_TIMING` reports the maximum inter-write gap and blocking write duration; these are scheduling diagnostics, not a direct DMA-underrun counter. Downloaded PCM must match the backend's `X-Audio-CRC32`; otherwise it is rejected. `MM_AUDIO_CRC` also records download duration. These changes address plausible software causes, not a confirmed electrical diagnosis.

## Black-and-white face revision

`minimate-final-face-v2` ports the approved web face to the existing ILI9341 canvas: rounded eyes, tilted listening/curious poses, alternating thinking eyes, smiling arcs, blinking, and a small speaking mouth. State changes blend over time. Idle gaze drifts gently because the physical display has no mouse pointer. Sleep and offline use flattened eyes; offline is dim gray. Mouth motion indicates playback, not phoneme lip sync.

The display uses the existing pins, 8 MHz SPI, 256×144 canvas and 100 ms frame schedule. Audio/network tasks and provisioning are unchanged. Build with `esp32:esp32:esp32s3:CDCOnBoot=cdc,PSRAM=opi,FlashSize=16M` (Hardware CDC default), and upload without erasing all flash. `HELLO` identifies the new revision. Test the eight `FACE` commands, then send `AUTO` to restore web control. Software acknowledgements do not confirm the physical screen image; inspect the TFT.

### Audio edge smoothing (2026-11-18)
Preserves the new MiniMateFace renderer. FIXED uses a precomputed five-second tone with 100 ms leading and 200 ms trailing silence, plus 80 ms smoothstep edge ramps. Normal speech uses 100 ms leading and 250 ms trailing silence and 40 ms smoothstep ramps; the existing DMA drain and cancellation checks remain. The extra leading silence adds 100 ms before sound. These changes target boundary clicks; audible acceptance still needs listening.

### Precomputed speech output
Downloaded mono PCM is CRC-checked, then expanded backwards in one PSRAM allocation to interleaved stereo with the existing silence/ramp treatment. Playback submits precomputed 250 ms blocks without per-sample processing; cancellation is checked between writes (queued DMA adds up to about 160 ms). The diagnostic cache is limited to buffers of at most 11 seconds including padding, leaving room for a new 60-second allocation. Longer speech plays normally but is not retained for REPLAY. Buffer construction was checked against an independent out-of-place reference, including short and 60-second inputs. Sound quality still requires listening.

### High-pass listening comparison
`REPLAY HP` creates a temporary 150 Hz first-order high-pass copy of the cached stereo PCM. It leaves the original cache and ordinary speech unchanged, with no normalization, compression, or gain boost. Both versions can be played in DIAG A with Wi-Fi off and screen refresh frozen. Clipping count is logged. A host check of the actual filter function verified unchanged source data, matching channels, and gains of 0.316 at 50 Hz, 0.700 at 150 Hz and 0.970 at 1 kHz.

## Wi-Fi microphone

With the current Mac prototype, a paired board advertises microphone support in its heartbeat. A capture session opens an authenticated connection to the configured server and streams 16 kHz mono microphone samples in roughly 64 ms batches. The I²S data input uses an internal pull-down. On a strong LAN signal the board requests lower transmit power, returning to the initial setting on a weak link. A full frame queue ends the session so the listener can reconnect instead of consuming discontinuous speech. Use `npm run robot` in the prototype directory for browser-independent conversation on the Mac.
