import { decodeSector } from './journal.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const DAY = 86_400_000,
  PILOT = 1_800_000,
  GRACE = 15_000;
const states = ['IDLE', 'CURIOUS', 'LISTENING', 'THINKING', 'SPEAKING', 'HAPPY', 'SLEEP', 'OFFLINE'];
const allowedFields = new Set(
  'v boot now seq light adc filtered bright enabled dark rest state playing manual windows varied active right peak rms lost edges'.split(
    ' ',
  ),
);
const integer = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
export function validFeatures(e) {
  if (
    !e ||
    e.v !== 1 ||
    typeof e.boot !== 'string' ||
    !/^[a-f0-9]{16}$/.test(e.boot) ||
    Object.keys(e).some((key) => !allowedFields.has(key)) ||
    !integer(e.now, 0xffffffff) ||
    !integer(e.seq, 4294967) ||
    Math.floor(e.now / 1000) <= e.seq ||
    Math.floor(e.now / 1000) > e.seq + 10
  )
    return false;
  if (
    !integer(e.light, 64) ||
    !integer(e.adc, 4095) ||
    !integer(e.windows, 512) ||
    !integer(e.peak, 65535) ||
    !Number.isFinite(e.rms) ||
    e.rms < 0 ||
    e.rms > 32768 ||
    !Number.isFinite(e.filtered) ||
    e.filtered < -1 ||
    e.filtered > 4095 ||
    !Number.isFinite(e.bright) ||
    e.bright < 0 ||
    e.bright > 100
  )
    return false;
  return (
    [e.varied, e.active, e.right].every((v) => integer(v, e.windows)) &&
    [e.enabled, e.dark, e.rest, e.playing, e.manual].every((v) => integer(v, 1)) &&
    integer(e.state, 7) &&
    integer(e.lost, 1000) &&
    Array.isArray(e.edges) &&
    e.edges.length <= 160 &&
    e.edges.every(
      (v) => integer(v, 255999) && ((v >> 4) & 15) < 6 && (v & 15) <= (((v >> 4) & 15) === 3 ? 7 : 1),
    )
  );
}
export function openEnvironment(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'environment.sqlite'));
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,device TEXT NOT NULL,kind TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS clocks(run INTEGER,boot TEXT,origin INTEGER NOT NULL,PRIMARY KEY(run,boot));
    CREATE TABLE IF NOT EXISTS samples(run INTEGER,slot INTEGER,boot TEXT,seq INTEGER,received INTEGER,features TEXT NOT NULL,
      PRIMARY KEY(run,slot),UNIQUE(run,boot,seq));
    CREATE TABLE IF NOT EXISTS heartbeat(run INTEGER,slot INTEGER,PRIMARY KEY(run,slot));
    CREATE TABLE IF NOT EXISTS journal_pauses(run INTEGER PRIMARY KEY, paused_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notes(run INTEGER,at INTEGER,description TEXT);
    CREATE TABLE IF NOT EXISTS journal(run INTEGER,boot TEXT,first INTEGER,crc INTEGER,received INTEGER,rows INTEGER,damaged INTEGER,sector BLOB NOT NULL,PRIMARY KEY(run,boot,first));
    CREATE TABLE IF NOT EXISTS revisions(run INTEGER,name TEXT,version INTEGER NOT NULL,PRIMARY KEY(run,name));
    CREATE TABLE IF NOT EXISTS exports(run INTEGER,name TEXT,PRIMARY KEY(run,name));`);
  if (!db.prepare("PRAGMA table_info(exports)").all().some(c => c.name === 'version'))
    db.exec('ALTER TABLE exports ADD COLUMN version INTEGER DEFAULT 0');
  const current = db.prepare(
    'SELECT * FROM runs WHERE device=? AND start<=? AND end+?>? ORDER BY start DESC LIMIT 1',
  );
  const clock = db.prepare('SELECT origin FROM clocks WHERE run=? AND boot=?');
  const setClock = db.prepare('INSERT OR IGNORE INTO clocks VALUES(?,?,?)');
  const add = db.prepare('INSERT OR IGNORE INTO samples VALUES(?,?,?,?,?,?)');
  const heartbeat = db.prepare('INSERT OR IGNORE INTO heartbeat VALUES(?,?)');
  function ingest(device, batch, received) {
    const features = batch === undefined ? [] : Array.isArray(batch) ? batch : [batch];
    if (features.length > 10 || !features.every(validFeatures))
      throw new Error('Invalid environmental batch');
    const r = current.get(device, received, GRACE, received);
    if (!r) return;
    if (received < r.end) heartbeat.run(r.id, Math.floor((received - r.start) / 1000));
    for (const e of features) {
      // Anchor once per boot so a delayed retry keeps its acquisition time.
      setClock.run(r.id, e.boot, received - e.now);
      const { origin } = clock.get(r.id, e.boot);
      const slot = Math.floor((origin + e.seq * 1000 - r.start) / 1000);
      if (slot < 0 || slot >= (r.end - r.start) / 1000) continue;
      const dayEnd = Math.min(r.end, r.start + (Math.floor(slot / 86400) + 1) * DAY);
      if (received < dayEnd + GRACE) add.run(r.id, slot, e.boot, e.seq, received, JSON.stringify(e));
    }
  }
  function journalConfig(device, received) {
    return db.prepare(`SELECT r.start,coalesce(p.paused_at,r.end) AS end FROM runs r
      LEFT JOIN journal_pauses p ON p.run=r.id WHERE r.device=? AND r.start<=?
      ORDER BY r.start DESC LIMIT 1`).get(device,received);
  }
  function storeSector(device, bytes, received) {
    const j = decodeSector(bytes);
    const r = db.prepare('SELECT * FROM runs WHERE device=? AND start=?').get(device,j.start);
    if (!r || !j.records.every(validFeatures)) throw new Error('Unknown study or invalid measurements');
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = db.prepare('SELECT crc FROM journal WHERE run=? AND boot=? AND first=?').get(r.id,j.boot,j.first);
      if (previous && previous.crc !== j.crc) throw new Error('Journal identity collision');
      if (!previous) {
        setClock.run(r.id,j.boot,j.origin);
        if (clock.get(r.id,j.boot).origin !== j.origin) throw new Error('Conflicting acquisition clock');
        const touched = new Set();
        for (const e of j.records) {
          const at = j.origin + e.seq*1000;
          if (at < r.start || at >= r.end || at > received+300000) throw new Error('Sample outside study');
          const slot = Math.floor((at-r.start)/1000);
          e.now=null; // No board transmit timestamp accompanies historical sectors.
          const {changes} = add.run(r.id,slot,j.boot,e.seq,received,JSON.stringify(e));
          if (changes) {
            const day = Math.floor(slot/86400)+1;
            if (received >= Math.min(r.end,r.start+day*DAY)+GRACE)
              touched.add(r.kind==='pilot'?'pilot':'day-'+String(day).padStart(2,'0'));
          }
        }
        if (touched.size && r.kind==='week') touched.add('week-01');
        for (const name of touched) db.prepare('INSERT INTO revisions VALUES(?,?,1) ON CONFLICT(run,name) DO UPDATE SET version=version+1').run(r.id,name);
        db.prepare('INSERT INTO journal VALUES(?,?,?,?,?,?,?,?)').run(r.id,j.boot,j.first,j.crc,received,j.records.length,+j.damaged,bytes);
      }
      db.exec('COMMIT');
      return 'STORED '+j.crc.toString(16).padStart(8,'0');
    } catch(e) {db.exec('ROLLBACK');throw e;}
  }
  function start(kind, device, now = Date.now()) {
    if (!['pilot', 'week'].includes(kind) || !/^MM-[A-F0-9]{12}$/.test(device))
      throw new Error('Use pilot or week and a paired device ID');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (db.prepare('SELECT id FROM runs WHERE device=? AND end+?>?').get(device, GRACE, now))
        throw new Error('A run is already scheduled or in progress');
      const start = Math.ceil(now / 1000) * 1000;
      const end = start + (kind === 'pilot' ? PILOT : 7 * DAY);
      const { lastInsertRowid: id } = db
        .prepare('INSERT INTO runs(device,kind,start,end) VALUES(?,?,?,?)')
        .run(device, kind, start, end);
      db.exec('COMMIT');
      return db.prepare('SELECT * FROM runs WHERE id=?').get(id);
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return { db, ingest, start, journalConfig, storeSector, close: () => db.close() };
}
export const CSV_HEADER = [
  'utc',
  'received_utc',
  'device',
  'boot',
  'seq',
  'board_ms',
  'transmit_board_ms',
  'arrival_offset_ms',
  'config_version',
  'light_samples',
  'light_adc',
  'light_filtered_adc',
  'light_enabled',
  'brightness_pct',
  'dark',
  'rest',
  'face',
  'playing',
  'manual',
  'mic_windows',
  'varying_windows',
  'right_windows',
  'active_windows',
  'active_fraction',
  'max_p2p_pcm',
  'max_rms_pcm',
  'edges_lost',
  'edges_offset_code_value',
  'dual_valid',
];
export const dual = (e) => e.light >= 5 && e.windows >= 100 && e.varied >= 0.8 * e.windows;
export function csvLine(deviceLabel, row) {
  const e = JSON.parse(row.features);
  const cells = [
    new Date(row.origin + row.seq * 1000).toISOString(),
    new Date(row.received).toISOString(),
    deviceLabel,
    row.boot,
    row.seq,
    row.seq * 1000,
    e.now,
    e.now === null ? null : row.received - row.origin - e.now,
    e.v,
    e.light,
    e.light ? e.adc : null,
    e.light && e.enabled ? e.filtered : null,
    e.light ? e.enabled : null,
    e.light ? e.bright : null,
    e.light ? e.dark : null,
    e.light ? e.rest : null,
    e.light ? states[e.state] : null,
    e.light ? e.playing : null,
    e.light ? e.manual : null,
    e.windows,
    e.varied,
    e.right,
    e.active,
    e.windows ? (e.active / e.windows).toFixed(4) : null,
    e.windows ? e.peak : null,
    e.windows ? e.rms : null,
    e.lost,
    e.edges.map((v) => [Math.floor(v / 256), (v >> 4) & 15, v & 15].join(':')).join('|'),
    +dual(e),
  ];
  return cells.join(',') + '\n';
}

export function dueExports(db, now = Date.now()) {
  const due = [];
  for (const r of db.prepare('SELECT * FROM runs WHERE start<=? ORDER BY id').all(now)) {
    const versions = new Map(db.prepare('SELECT name,version FROM revisions WHERE run=?').all(r.id).map(x=>[x.name,x.version]));
    const done = new Set(db.prepare('SELECT name,version FROM exports WHERE run=?').all(r.id).filter(x=>x.version===(versions.get(x.name)||0)).map(x=>x.name));
    const count = r.kind === 'pilot' ? 1 : 7,
      span = r.kind === 'pilot' ? PILOT : DAY;
    for (let i = 0; i < count; ++i) {
      const name = r.kind === 'pilot' ? 'pilot' : 'day-' + String(i + 1).padStart(2, '0');
      if (now >= r.start + (i + 1) * span + GRACE && !done.has(name))
        due.push({ r, name, version:versions.get(name)||0, from: (i * span) / 1000, to: ((i + 1) * span) / 1000 });
    }
    if (r.kind === 'week' && now >= r.end + GRACE && !done.has('week-01'))
      due.push({ r, name: 'week-01', version:versions.get('week-01')||0, merge: true });
  }
  return due;
}
