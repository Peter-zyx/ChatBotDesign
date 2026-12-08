import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openEnvironment, DAY, PILOT, GRACE, CSV_HEADER } from '../environment.mjs';
import { exportDue, folder } from '../scripts/environment.mjs';

const board = 'MM-000000123ABC';
const boot = '123456789abcdef0';
const feature = (seq, now = seq * 1000 + 1100) => ({
  v: 1,
  boot,
  now,
  seq,
  light: 8,
  adc: 1217,
  filtered: 1200.5,
  bright: 52.1,
  enabled: 1,
  dark: 0,
  rest: 0,
  state: 0,
  playing: 0,
  manual: 0,
  windows: 125,
  varied: 125,
  active: 7,
  right: 0,
  peak: 903,
  rms: 61.5,
  lost: 0,
  edges: [12 * 256 + 1],
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'minimate-environment-test-'));
  const env = openEnvironment(dir);
  t.after(async () => {
    env.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, env };
}
test('pilot keeps genuine gaps, retries, empty audio, boot changes and dates isolated', async (t) => {
  const { env, dir } = await fixture(t);
  const r = env.start('pilot', board, 1700000000123),
    s = r.start;
  assert.throws(() => env.start('week', board, s + 100));
  // The first packet has two completed buckets from this run and one from BEFORE it.
  const time = 102100;
  env.ingest(board, [feature(99, time), feature(100, time), feature(101, time)], s + 2100);
  env.ingest(board, feature(101, time), s + 2120);
  env.ingest('MM-000000000000', feature(104), s + 5100);
  env.ingest(board, { ...feature(104), varied: 0 }, s + 5100);
  env.ingest(board, undefined, s + 5500);
  env.ingest(
    board,
    { ...feature(2), boot: 'a'.repeat(16), windows: 0, varied: 0, right: 0, active: 0 },
    s + 9100,
  );
  assert.throws(() => env.ingest(board, { ...feature(109), pcm: 'unexpected' }, s + 10100));
  assert.throws(() => env.ingest(board, { ...feature(109), active: 126 }, s + 10100));
  assert.throws(() =>
    env.ingest(board, [feature(109), { ...feature(110), edges: [999999999] }], s + 11100),
  );
  await exportDue(env.db, dir, s + PILOT);
  assert.equal(env.db.prepare('SELECT count(*) n FROM exports').get().n, 0);
  await exportDue(env.db, dir, s + PILOT + GRACE);
  const path = folder(dir, r);
  const lines = (await readFile(join(path, 'pilot.csv'), 'utf8')).trimEnd().split('\n');
  assert.equal(lines.length, 5);
  assert.equal(lines[1].split(',')[2], 'MiniMate-01');
  assert.ok(lines.every(line => !line.includes(board)));
  assert.equal(lines[0], CSV_HEADER.join(','));
  assert.equal(lines[1].split(',')[0], new Date(s).toISOString());
  assert.equal(lines.at(-1).split(',').at(-1), '0');
  const summary = JSON.parse(await readFile(join(path, 'pilot.summary.json')));
  assert.equal(summary.expected_seconds, 1800);
  assert.equal(summary.dual_valid_seconds, 2);
  assert.equal(summary.longest_missing_seconds, 1791);
  assert.equal(summary.boot_count, 2);
  assert.equal(summary.heartbeat_seconds, 3);
  // Nothing leaks into a new run or an already finished pilot.
  env.ingest(board, feature(1950), s + PILOT + GRACE + 1000);
  assert.equal(env.db.prepare('SELECT count(*) n FROM samples').get().n, 4);
});
test('seven independent 24 h CSVs survive a restart and merge with exactly one header', async (t) => {
  const { env, dir } = await fixture(t);
  const r = env.start('week', board, 1700053200100),
    s = r.start;
  for (let day = 0; day < 7; ++day) {
    for (const rel of [0, 86399]) {
      const index = day * 86400 + rel;
      env.ingest(board, feature(200 + index), s + index * 1000 + 1100);
    }
    const second = openEnvironment(dir);
    try {
      await exportDue(second.db, dir, s + (day + 1) * DAY + GRACE);
    } finally {
      second.close();
    }
    const files = await readdir(folder(dir, r));
    assert.equal(files.filter((x) => /^day-\d\d\.csv$/.test(x)).length, day + 1);
  }
  const dirpath = folder(dir, r),
    rows = [];
  for (let i = 1; i <= 7; ++i) {
    const text = await readFile(join(dirpath, 'day-0' + i + '.csv'), 'utf8');
    const daily = text.trimEnd().split('\n');
    assert.equal(daily.length, 3);
    assert.equal(daily[0], CSV_HEADER.join(','));
    rows.push(...daily.slice(1));
  }
  await exportDue(env.db, dir, s + 8 * DAY);
  const merged = (await readFile(join(dirpath, 'week-01.csv'), 'utf8')).trimEnd().split('\n');
  assert.deepEqual(merged, [CSV_HEADER.join(','), ...rows]);
  assert.equal(env.db.prepare('SELECT count(*) n FROM exports').get().n, 8);
});

test('late flash records repair a finished daily and weekly export; commit is idempotent across reconnects', async t => {
  const {crc32}=await import('node:zlib');
  const {env,dir}=await fixture(t);
  const r=env.start('week',board,1700000000000);
  await exportDue(env.db,dir,r.end+GRACE);
  const s=Buffer.alloc(4096,255);
  s.write('MMJ1');s.writeBigUInt64LE(BigInt('0x'+boot),8);
  s.writeBigUInt64LE(BigInt(r.start-100000),16);s.writeBigUInt64LE(BigInt(r.start),24);
  s.writeUInt32LE(100,32);s.writeUInt32LE(crc32(s.subarray(8,36)),36);
  for(let i=0;i<2;i++){
    const off=40+45*i;
    s.writeUInt16LE(45,off);s[off+2]=1;s[off+3]=0;s.writeUInt32LE(100+i,off+4);
    [125,125,0,4,10,830,2900,0].forEach((v,k)=>s.writeUInt16LE(v,off+8+2*k));
    [40.0,2899.5,90].forEach((v,k)=>s.writeFloatLE(v,off+24+4*k));
    s.writeUInt16LE(1,off+36);s.writeUIntLE(2561,off+38,3);
    s.writeUInt32LE(crc32(s.subarray(off,off+41)),off+41);
  }
  const receipt=r.end+50000,ack=env.storeSector(board,s,receipt);
  assert.equal(ack,'STORED '+crc32(s).toString(16).padStart(8,'0'));
  assert.equal(env.storeSector(board,s,receipt+1000),ack);
  assert.throws(()=>env.storeSector('MM-UNPAIRED',s,receipt));
  const damaged=Buffer.from(s);damaged[80]^=1;
  assert.throws(()=>env.storeSector(board,damaged,receipt));
  const rows=env.db.prepare('SELECT * FROM samples ORDER BY slot').all();
  assert.deepEqual(rows.map(x=>x.slot),[0,1]);assert.equal(rows[1].received,receipt);
  assert.equal(env.db.prepare('SELECT count(*) n FROM heartbeat').get().n,0);
  await exportDue(env.db,dir,receipt);
  const day=await readFile(join(folder(dir,r),'day-01.csv'),'utf8');
  assert.equal(day.trim().split('\n').length,3);
  assert.equal(await readFile(join(folder(dir,r),'week-01.csv'),'utf8'),day);
});
