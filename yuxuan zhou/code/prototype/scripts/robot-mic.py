"""Capture a Final MIC6 recording over the paired Wi-Fi or USB connection, returning a WAV."""
import base64
import glob
import io
import os
import select
import sys
import termios
import time
import tty
import wave
import zlib
import fcntl

ports = glob.glob('/dev/cu.usbmodem*')
wireless = os.environ.get('MINIMATE_WIFI_MIC') == '1'
if not wireless and len(ports) != 1:
    sys.exit('Connect one MiniMate via USB.')
fd = 3 if wireless else os.open(ports[0], os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
try:
    if not wireless:
        fcntl.ioctl(fd, termios.TIOCEXCL)
        tty.setraw(fd)
        opts = termios.tcgetattr(fd)
        opts[4] = opts[5] = termios.B115200
        opts[2] &= ~termios.HUPCL
        termios.tcsetattr(fd, termios.TCSANOW, opts)
        termios.tcflush(fd, termios.TCIFLUSH)
    os.write(fd, b'\nMIC6\n')
    pending = bytearray()
    pcm = bytearray()
    crc = None
    deadline = time.monotonic() + 30
    done = False
    while not done and time.monotonic() < deadline:
        if not select.select([fd], [], [], .3)[0]:
            continue
        chunk = os.read(fd, 8192)
        if not chunk:
            sys.exit("Robot microphone disconnected")
        pending.extend(chunk)
        while b'\n' in pending:
            line, _, pending = pending.partition(b'\n')
            line = line.strip()
            if line == b'MM_MIC_SPEAK':
                print('SPEAK', file=sys.stderr, flush=True)
            elif line.startswith(b'MM_MIC_ERROR'):
                sys.exit(line.decode())
            elif line.startswith(b'MM_MIC_DATA '):
                crc = int(line.split()[1], 16)
            elif line.startswith(b'MM_PCM '):
                pcm.extend(base64.b64decode(line[7:], validate=True))
            elif line == b'MM_MIC_END':
                done = True
                break
    if not done or len(pcm) not in (192000,208000) or zlib.crc32(pcm) != crc:
        sys.exit('Incomplete robot recording or CRC mismatch.')
finally:
    os.close(fd)
output = io.BytesIO()
with wave.open(output, 'wb') as wav:
    wav.setparams((1, 2, 16000, 0, 'NONE', ''))
    wav.writeframes(pcm)
sys.stdout.buffer.write(output.getvalue())
