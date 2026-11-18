# MiniMate Final — screen + Wi-Fi speech + speaker

Combined prototype firmware with local-server speech playback; not a standalone/cloud voice robot.
Based on the existing `MiniMate_WiFi` screen/provisioning code and the user-confirmed `MiniMate_Speaker_Test` signal path. The original sketches remain unchanged.

## Upload

Open `~/Documents/Arduino/MiniMate_Final/MiniMate_Final.ino` in Arduino IDE.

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

Keep the already-working power wiring. Initial quiet-tone configuration uses amplifier VIN and SD at 3V3, GAIN unconnected, and common ESP32/amplifier ground. Speaker goes between amplifier OUT+ and OUT− only, never ground. Power rails must actually be connected; top/bottom rails are not assumed internally joined. This is not a full-power audio supply design. Microphone is not initialized.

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

**Scope:** This version plays generated test tones locally and follows web expression commands over Wi-Fi. It does not yet download speech audio or play GPT replies through the physical speaker. The web app still speaks through the computer. Networking remains the existing private-LAN HTTP prototype, not an internet/TLS deployment.

## Wi-Fi diagnostics

`NET` (also printed after `HELLO` and every 5 seconds) reports whether provisioning is present, Wi-Fi status, IP, last HTTP status and last disconnect reason. No SSID/password/token is printed. A one-time boot scan emits `MM_SCAN`: network count, exact configured-SSID match count and best matching AP signal/channel/auth mode. Zero matches means that scan did not see the configured name, not proof of faulty hardware. Manual retry is now 60 seconds, so it does not interrupt slower connection attempts every 10 seconds; automatic reconnect remains enabled. The web pairing dialog distinguishes router connection from backend connectivity.

## Wi-Fi speech (current implementation)

Final now advertises poll protocol 2 and accepts authenticated 24 kHz, mono, signed little-endian PCM16 from the local prototype server. A complete utterance (maximum 60 s / 2.88 MB) is buffered in PSRAM; therefore OPI PSRAM must be enabled. I2S output is 24 kHz stereo with duplicated mono channels. Existing speaker pins and test-tone commands are retained. `MM_AUDIO_BUFFERED`, `MM_AUDIO_PLAY`, `MM_AUDIO_END` distinguish download, playback and completion. These logs prove software progression, not audible speaker quality.

Stop on the webpage cancels the queued job. Playback overrides screen state only while the audio task is sending sound and draining its DMA tail. Network loss stops playback after 6 s. Upload the new firmware once without erasing all flash; Wi-Fi settings remain in NVS. If the TFT stays white after upload, fully remove/reapply USB power as in the previous recovery.

### Intermittent crackle diagnostic revision

Audio now uses the ESP-IDF standard I2S driver directly (same Philips I2S format, pins and 24 kHz rate), with 8 × 480-frame DMA buffers (160 ms), 256-frame writes and audio-task priority 4. End-of-playback silence drains 4096 frames, more than the 3840-frame DMA capacity. A 5 ms start/end envelope avoids hard utterance boundaries. `MM_AUDIO_TIMING` reports the maximum inter-write gap and blocking write duration; these are scheduling diagnostics, not a direct DMA-underrun counter. Downloaded PCM must match the backend's `X-Audio-CRC32`; otherwise it is rejected. `MM_AUDIO_CRC` also records download duration. These changes address plausible software causes, not a confirmed electrical diagnosis.
