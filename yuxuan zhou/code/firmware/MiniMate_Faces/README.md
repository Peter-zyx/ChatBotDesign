# MiniMate face prototype v1

Original geometric expressions using Adafruit GFX drawing primitives. ESP32-S3 N16R8 + ILI9341, 320x240 landscape. This is a standalone visual prototype; it does not record audio, call APIs, read ToF, or move a servo.

## Wiring

CS=10, MOSI=11, SCK=12, DC=13, RESET=21, MISO=18. Retain the user-verified direct 3.3V wiring for VCC/LED and common GND. No 5V change is required.

Uses the previously working register initialization with hardware SPI at 8 MHz. This transport speed and animation have not yet been verified on the physical screen. If artifacts occur, try SPI_HZ=1000000; animation will be slower. Do not change wiring and software settings at the same time.

## Build

Arduino ESP32 core; ESP32S3 Dev Module; Flash 16MB; OPI PSRAM; USB CDC On Boot Enabled; USB Mode Hardware CDC and JTAG. Install Adafruit GFX Library and its dependencies. Adafruit GFX is a third-party library; retain its own license when distributing it. No library source is vendored here.

## Controls

Serial monitor 115200; send one digit and Enter:

|Key|Expression|
|---|---|
|0|Idle, gentle motion and blink|
|1|Curious, asymmetric eyes|
|2|Listening, wide eyes and recording indicator|
|3|Thinking, upward glance and moving dots|
|4|Speaking, animated bars (placeholder, NOT audio-reactive)|
|5|Happy, smiling eyes|
|6|Sleep, dim closed eyes|
|7|Offline, amber and cross|
|d|Toggle automatic 6-second demonstration|
|p|Read POWER register|
|?|Print help|

Normal startup stays idle. A numeric command exits demo mode. The canvas is drawn in memory then sent as a 256x144 region to reduce visible clearing; physical scan tearing is still possible. No whole-screen black clear is issued on every frame.

## Acceptance

Compilation is checked locally. Hardware acceptance remains: persistent visible faces, controls, no unexpected resets, POWER stays 9C, and acceptable brightness/motion. The existing diagnostic sketches remain unchanged. Software-only listening and speaking are not real device states until integrated with the dialogue state machine.
