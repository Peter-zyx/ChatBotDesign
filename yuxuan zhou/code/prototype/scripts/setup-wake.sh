#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
python3 -m venv .runtime/wake-env
.runtime/wake-env/bin/python -m pip install sherpa-onnx numpy sentencepiece pyserial webrtcvad-wheels
model=sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01
mkdir -p .runtime/models
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl -fLsS --retry 2 "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/$model.tar.bz2" -o "$archive"
tar xjf "$archive" -C .runtime/models
