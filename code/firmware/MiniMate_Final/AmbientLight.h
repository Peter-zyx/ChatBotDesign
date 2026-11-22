#pragma once
#include <stdint.h>

// Sample every 100 ms. These endpoints keep the face readable at night.
struct AmbientLight {
  float filtered = -1;
  uint16_t raw = 0;
  uint32_t quietMs = 0;
  bool dark = false;

  void sample(uint16_t reading, bool quietIdle, uint32_t elapsedMs) {
    raw = reading;
    filtered = filtered < 0 ? reading : filtered + 0.1f * (reading - filtered);
    if (filtered <= 450) dark = true;
    if (filtered >= 700) dark = false;
    if (!dark || !quietIdle || elapsedMs > 500) quietMs = 0;
    else if (quietMs < 60000) quietMs += elapsedMs;
  }

  float brightness() const {
    if (filtered < 0 || filtered >= 3200) return 1.0f;
    if (filtered <= 200) return 0.28f;
    return 0.28f + (filtered - 200) * (0.72f / 3000);
  }
  bool resting() const { return quietMs >= 60000; }
};
