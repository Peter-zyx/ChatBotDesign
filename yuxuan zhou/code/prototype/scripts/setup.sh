#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .runtime/models
npm ci --cache .runtime/npm-cache
# Official SDK is an external runtime dependency, not copied into our source.
SDK_COMMIT=0a36fefeb913055c8c7a1a29b63d82b96b2e841a
if [ ! -d .runtime/siwc/.git ]; then
  git clone https://github.com/openai/sign-in-with-chatgpt-devkit.git .runtime/siwc
  git -C .runtime/siwc checkout "$SDK_COMMIT"
fi
if [ "$(git -C .runtime/siwc rev-parse HEAD)" != "$SDK_COMMIT" ]; then
  echo 'SDK checkout differs from the tested revision. Preserve it and review before changing.' >&2
  exit 1
fi
# MiniMate extension: web_search options and response citation metadata.
if git -C .runtime/siwc apply --check ../../scripts/siwc-web-search.patch 2>/dev/null; then
  git -C .runtime/siwc apply ../../scripts/siwc-web-search.patch
elif ! git -C .runtime/siwc apply --reverse --check ../../scripts/siwc-web-search.patch 2>/dev/null; then
  echo 'SDK search patch conflicts with local changes.' >&2; exit 1
fi
(
  cd .runtime/siwc
  npm ci --ignore-scripts --workspace @siwc/local --include-workspace-root
  # Patch the upstream lockfile's vulnerable transitive HTTP dependency.
  npm update undici --workspace @siwc/local --include-workspace-root --ignore-scripts
  npm run build -w @siwc/local
)
if ! command -v whisper-cli >/dev/null; then HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install whisper-cpp; fi
if ! command -v ffmpeg >/dev/null; then HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install ffmpeg; fi
if [ ! -f .runtime/models/ggml-small.bin ]; then
  curl -fL --retry 2 https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin -o .runtime/models/ggml-small.bin.part
  mv .runtime/models/ggml-small.bin.part .runtime/models/ggml-small.bin
fi
echo 'Ready. Run npm start, then open http://localhost:8787 in Chrome or Edge.'
