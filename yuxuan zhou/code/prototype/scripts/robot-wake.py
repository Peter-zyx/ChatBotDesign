"""Listen on the paired MiniMate audio stream until the selected keyword and one question."""
import base64
import binascii
from collections import deque
import glob
import io
import json
from pathlib import Path
import sys
import select
import subprocess
import tempfile
import time
import wave
import zlib
import numpy as np
import os
import serial
from voice_port import VoicePort
import signal
import webrtcvad

def stop_listening(signum, frame):
    raise SystemExit(0)

signal.signal(signal.SIGTERM,stop_listening)

direct=len(sys.argv)>4 and sys.argv[4]=='followup'
playback_wait_ms=int(sys.argv[5]) if len(sys.argv)>5 else 0
if not direct:
    import sentencepiece
    import sherpa_onnx
    model = Path(__file__).resolve().parents[1] / '.runtime/models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01'
    tokenizer = sentencepiece.SentencePieceProcessor(model_file=str(model / 'bpe.model'))
    phrase = 'HEY ' + sys.argv[1].upper()
    with tempfile.NamedTemporaryFile(mode='w+') as keywords:
        keywords.write(' '.join(tokenizer.encode(phrase, out_type=str)) + '\n')
        keywords.flush()
        spotter = sherpa_onnx.KeywordSpotter(
            tokens=str(model/'tokens.txt'), keywords_file=keywords.name,
            **{part: str(next(model.glob(part+'*.int8.onnx'))) for part in ('encoder','decoder','joiner')})
    # A second stream shares model weights, offset by half a decoder chunk.
    # This reduces the wait for the next decision without lowering the match threshold.
    streams = [spotter.create_stream(), spotter.create_stream()]
    streams[1].accept_waveform(16000,np.zeros(2560,dtype=np.float32))
def heard_keyword(audio):
    normalized=audio/32768
    for stream in streams:
        stream.accept_waveform(16000,normalized)
        while spotter.is_ready(stream):
            spotter.decode_stream(stream)
            if spotter.get_result(stream):
                return True
    return False
ports = glob.glob('/dev/cu.usbmodem*')
wireless = os.environ.get('MINIMATE_WIFI_MIC') == '1'
if not wireless and len(ports) != 1:
    sys.exit('请通过 USB 连接一台 MiniMate，并关闭 Arduino 串口监视器。')

recent = deque(maxlen=156)  # Keep 1.25 s so speech following the name survives decoder latency.
levels = deque(maxlen=250)
recorded = []
samples = quiet = 0
threshold = 0
phase = 'followup' if direct else 'waiting'
vad = webrtcvad.Vad(2)
vad_bytes = bytearray()
voiced_votes = deque(maxlen=5)
follow_start = None
question_started = False
voiced_run = 0
greeting_file = Path(sys.argv[3]) if len(sys.argv)>3 and sys.argv[3] else None
mac_greeting = greeting_file is not None and greeting_file.suffix == '.wav'
greeting = greeting_file.read_bytes() if greeting_file and not mac_greeting else b''
player = None

def read_greeting_status(port):
    deadline=time.monotonic()+5
    while time.monotonic()<deadline:
        line=port.readline().strip()
        if line.startswith(b'MM_GREET_'):
            return line
    raise RuntimeError('功放应答缓存超时，请检查 USB 和 Final 固件。')
with (VoicePort() if wireless else serial.Serial(ports[0], 115200, timeout=.25, exclusive=True)) as port:
    port.write(b'\nHELLO\n')
    deadline = time.monotonic()+5
    while time.monotonic()<deadline:
        line = port.readline()
        if line.startswith(b'MM_HELLO '):
            if json.loads(line[9:])['id'] != sys.argv[2]:
                sys.exit('USB 连接的机器人与网页选择的设备不一致。')
            break
    else:
        sys.exit('USB 设备未回应 MiniMate 握手。')
    if greeting:
        port.write(f'GREET LOAD {len(greeting)} {zlib.crc32(greeting):08x}\n'.encode())
        status=read_greeting_status(port)
        if status==b'MM_GREET_SEND':
            chunk_size = 4096 if wireless else 128
            for start in range(0,len(greeting),chunk_size):
                port.write(greeting[start:start+chunk_size])
                status=read_greeting_status(port)
                if status!=b'MM_GREET_NEXT':
                    break
        if status!=b'MM_GREET_READY':
            sys.exit('设备未能缓存唤醒应答：'+status.decode())
    port.write(b'AUTO\n')  # Resume automatic face control after any serial face preview.
    last_frame = time.monotonic()
    renew = 0
    ready = False
    pending = bytearray()
    def next_line():
        while b'\n' not in pending:
            chunk = port.read(max(1, min(port.in_waiting, 8192)))
            if not chunk:
                return b''
            pending.extend(chunk)
            if len(pending)>32768:
                pending.clear()
        end = pending.index(10)+1
        line = bytes(pending[:end])
        del pending[:end]
        return line
    try:
        while True:
            now = time.monotonic()
            if now >= renew:
                port.write(b'\nWAKE ON\n')
                renew = now + 1
            if phase=='greeting' and now>play_deadline:
                sys.exit('唤醒应答播放超时。')
            frame_timeout=6+(playback_wait_ms/1000 if direct and not ready else 0)
            if phase!='greeting' and now-last_frame > frame_timeout:
                sys.exit('未收到机器人麦克风数据。请检查设备连接。')
            line = next_line()
            if phase=='greeting':
                if mac_greeting and player is None and select.select([sys.stdin], [], [], 0)[0]:
                    if os.read(sys.stdin.fileno(), 1) != b'P':
                        sys.exit('Mac 播放同步连接已关闭。')
                    player = subprocess.Popen(['/usr/bin/afplay', str(greeting_file)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
                if player is not None and player.poll() not in (None, 0):
                    sys.exit('Mac 唤醒应答播放失败。')
                if (player is not None and player.returncode == 0) or (not mac_greeting and line.strip()==b'MM_GREET_DONE'):
                    print('FOLLOWUP',file=sys.stderr,flush=True)
                    phase='followup'
                    follow_start=now
                    last_frame=now
                    recent.clear()
                    recorded.clear()
                    samples=quiet=0
                elif line.startswith(b'MM_GREET_'):
                    sys.exit('机器人应答播放失败：'+line.decode().strip())
                continue
            if not line.startswith(b'MM_WAVE '):
                continue
            try:
                raw = base64.b64decode(line[8:].strip(), validate=True)
            except binascii.Error:
                continue
            if len(raw)!=256:
                continue
            audio = np.frombuffer(raw, dtype='<i2').astype(np.float32)
            last_frame = now
            if not ready:
                print('FOLLOWUP' if direct else 'READY', file=sys.stderr, flush=True)
                if direct: follow_start=now
                ready = True
            if phase=='followup':
                # 8 ms USB packets, 20 ms voice decisions. Keep the original PCM for Whisper.
                vad_bytes.extend(raw)
                while len(vad_bytes)>=640:
                    frame=bytes(vad_bytes[:640])
                    del vad_bytes[:640]
                    analysis=np.frombuffer(frame,dtype='<i2').astype(np.int32)*4
                    voice=vad.is_speech(analysis.clip(-32768,32767).astype('<i2').tobytes(),16000)
                    if not question_started:
                        recent.append(frame)
                        voiced_votes.append(voice)
                        if sum(voiced_votes)>=3:
                            recorded.extend(recent)
                            question_started=True
                            samples=quiet=0
                            print('VOICE',file=sys.stderr,flush=True)
                        elif now-follow_start>=7 or samples>=7*16000:
                            sys.exit(0)
                    else:
                        recorded.append(frame)
                        quiet=0 if voice else quiet+320
                    samples+=320
                if question_started and (quiet>=10400 or samples>=12*16000):
                    break
                continue
            rms = float(audio.std())
            if phase=='waiting':
                recent.append(raw)
                levels.append(rms)
                if heard_keyword(audio):
                    if not mac_greeting:
                        port.write(b'WAKE HEARD\n')
                    phase='decision'
                    print('DETECTED', file=sys.stderr, flush=True)
                    recorded.extend(recent)
                    threshold = max(30, np.percentile(levels, 20)*2.7)
                    # The detector has lookahead. Speech may already follow the name.
                    question_started=sum(level>threshold for level in list(levels)[-16:])>=8
            else:
                samples += len(audio)
                voiced_run = voiced_run+len(audio) if rms>=threshold else 0
                quiet = quiet+len(audio) if rms<threshold else 0
                recorded.append(raw)
                if voiced_run>=512:
                    question_started=True
                if phase=='decision' and samples>=2560:
                    if greeting_file and not question_started and quiet>=1536:
                        if not mac_greeting:
                            port.write(b'GREET PLAY\n')
                        print('GREETING',file=sys.stderr,flush=True)
                        phase='greeting'
                        play_deadline=now+(15 if mac_greeting else len(greeting)/48000+3)
                        continue
                    phase='question'
                if phase in ('question','followup') and (quiet>=8800 or samples>=16000*12):
                    break
    finally:
        if player is not None and player.poll() is None:
            player.kill()
            player.wait()
        if phase=='greeting' and not mac_greeting:
            port.write(b'\nSTOP\n')
        port.write(b'\nWAKE OFF\n')
out = io.BytesIO()
with wave.open(out, 'wb') as wav:
    wav.setparams((1, 2, 16000, 0, 'NONE', ''))
    wav.writeframes(b''.join(recorded))
sys.stdout.buffer.write(out.getvalue())
