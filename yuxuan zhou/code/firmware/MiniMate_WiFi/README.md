# MiniMate Wi-Fi v1

Derived from the working `MiniMate_Faces` display initialization and animation, preserving CS10 / MOSI11 / SCK12 / DC13 / RESET21 / MISO18.

Upload this new sketch; use ESP32S3 Dev Module, 16MB flash, OPI PSRAM, USB CDC On Boot enabled, Hardware CDC and JTAG. Only Adafruit GFX and its normal dependencies are required in addition to Arduino ESP32 core.

Use the dashboard in `../../prototype` for USB identification and Wi-Fi provisioning. Close Serial Monitor first. The board reports `MM_HELLO`, stores configuration in Preferences and receives authenticated HTTP state commands on a separate network task. This is a trusted-LAN prototype; no TLS/cloud transport, captive portal, audio capture or audio playback is included here.

An amber OFFLINE expression is expected before provisioning or while the server is unavailable. Display acknowledgement follows a rendered frame, not merely a received command. Re-provision to change Wi-Fi/server or rotate credentials. The board retains its ID across restarts.

Compiled successfully with Arduino ESP32 3.3.10-cn. Real-board test pending; do not infer hardware success from compile output.
