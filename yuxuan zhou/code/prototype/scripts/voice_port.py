"""Duplex channel supplied by the local server for a paired Wi-Fi microphone."""
import array
import fcntl
import select
import socket
import termios
import time


class VoicePort:
    def __init__(self):
        self.sock = socket.socket(fileno=3)
        self.sock.setblocking(True)
        self.sock.settimeout(5)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.sock.close()

    @property
    def in_waiting(self):
        count = array.array('i', [0])
        fcntl.ioctl(self.sock, termios.FIONREAD, count, True)
        return count[0]

    def read(self, size):
        if not select.select([self.sock], [], [], .25)[0]:
            return b''
        data = self.sock.recv(size)
        if not data:
            raise ConnectionError('Robot Wi-Fi microphone disconnected')
        return data

    def readline(self):
        line = bytearray()
        deadline = time.monotonic() + 1
        while len(line) < 2048 and time.monotonic() < deadline:
            line.extend(self.read(1))
            if line.endswith(b'\n'):
                break
        return bytes(line)

    def write(self, data):
        self.sock.sendall(data)
