import { crc32 } from 'node:zlib';

// MMJ1 is little endian. Preserve even a torn final record in the archived sector.
export function decodeSector(buf) {
  if (buf.length !== 4096 || buf.toString('ascii', 0, 4) !== 'MMJ1' ||
      buf.readUInt32LE(4) !== 0xffffffff || crc32(buf.subarray(8, 36)) !== buf.readUInt32LE(36))
    throw new Error('Invalid journal header');
  const boot = buf.readBigUInt64LE(8).toString(16).padStart(16, '0');
  const origin = Number(buf.readBigUInt64LE(16)), start = Number(buf.readBigUInt64LE(24));
  const first = buf.readUInt32LE(32), records = [];
  if (![origin, start].every(Number.isSafeInteger)) throw new Error('Invalid journal clock');
  let pos = 40, damaged = false;
  while (pos < buf.length) {
    if (buf.subarray(pos).every(b => b === 255)) break;
    if (buf.length - pos < 42) { damaged = true; break; }
    const n = buf.readUInt16LE(pos), count = buf.readUInt16LE(pos + 36);
    if (count > 160 || n !== 42 + 3 * count || pos + n > buf.length ||
        crc32(buf.subarray(pos, pos + n - 4)) !== buf.readUInt32LE(pos + n - 4)) {
      damaged = true; break;
    }
    const flags = buf[pos + 2], seq = buf.readUInt32LE(pos + 4);
    if (flags > 31 || (!records.length ? seq !== first : seq <= records.at(-1).seq))
      throw new Error('Invalid sequence or flags');
    const e = {v:1, boot, seq, now:(seq+1)*1000, state:buf[pos+3], edges:[]};
    ['enabled','dark','rest','playing','manual'].forEach((key,i) => e[key]=(flags>>i)&1);
    ['windows','varied','active','right','light','peak','adc','lost'].forEach((key,i) => e[key]=buf.readUInt16LE(pos+8+i*2));
    ['rms','filtered','bright'].forEach((key,i) => e[key]=buf.readFloatLE(pos+24+i*4));
    for(let i=0;i<count;i++) e.edges.push(buf.readUIntLE(pos+38+i*3,3));
    records.push(e);
    pos += n;
  }
  return {start, origin, boot, first, records, damaged, crc:crc32(buf)};
}
