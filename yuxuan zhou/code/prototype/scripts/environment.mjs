import {
  openSync,
  closeSync,
  renameSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  createReadStream,
} from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { openEnvironment, CSV_HEADER, csvLine, dual, dueExports } from '../environment.mjs';

export const defaultDir =
  process.env.MINIMATE_ENV_DIR || fileURLToPath(new URL('../.data/environment/', import.meta.url));
export const folder = (dir, r) =>
  join(dir, new Date(r.start).toISOString().replace(/[:.]/g, '-') + '-' + r.kind + '-' + r.id);
const header = CSV_HEADER.join(',');
async function atomicCsv(file, produce) {
  const temp = file + '.' + process.pid + '.tmp',
    fd = openSync(temp, 'w', 0o600);
  let buffer = header + '\n';
  function line(s) {
    buffer += s;
    if (buffer.length > 65536) {
      writeFileSync(fd, buffer);
      buffer = '';
    }
  }
  try {
    try {
      await produce(line);
      if (buffer) writeFileSync(fd, buffer);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
export async function exportDue(db, dir, now = Date.now()) {
  for (const { r, name, from, to, merge, version } of dueExports(db, now)) {
    const dest = folder(dir, r);
    mkdirSync(dest, { recursive: true, mode: 0o700 });
    const file = join(dest, name + '.csv');
    if (merge) {
      await atomicCsv(file, async (line) => {
        for (let i = 1; i <= 7; ++i) {
          const src = join(dest, 'day-' + String(i).padStart(2, '0') + '.csv');
          let first = true;
          for await (const s of createInterface({ input: createReadStream(src), crlfDelay: Infinity })) {
            if (first) {
              if (s !== header) throw new Error('Inconsistent daily CSV header');
              first = false;
            } else line(s + '\n');
          }
          if (first) throw new Error('Empty daily CSV file');
        }
      });
    } else {
      // Assign a stable local label without publishing the Wi-Fi hardware address.
      const firstRun = db.prepare('SELECT min(id) AS id FROM runs WHERE device=?').get(r.device);
      const deviceLabel = 'MiniMate-' + String(firstRun.id).padStart(2, '0');
      const expected = to - from;
      let rows = 0,
        valid = 0,
        prev = from - 1,
        lastValid = prev,
        maxGap = 0,
        maxInvalid = 0,
        lost = 0;
      const boots = new Set();
      const query = db.prepare(
        'SELECT s.*,c.origin FROM samples s JOIN clocks c USING(run,boot) WHERE run=? AND slot>=? AND slot<? ORDER BY slot',
      );
      await atomicCsv(file, (line) => {
        for (const row of query.iterate(r.id, from, to)) {
          const e = JSON.parse(row.features);
          ++rows;
          boots.add(row.boot);
          maxGap = Math.max(maxGap, row.slot - prev - 1);
          prev = row.slot;
          if (dual(e)) {
            ++valid;
            maxInvalid = Math.max(maxInvalid, row.slot - lastValid - 1);
            lastValid = row.slot;
          }
          lost += e.lost;
          line(csvLine(deviceLabel, row));
        }
      });
      const heartbeat = db
        .prepare('SELECT count(*) n FROM heartbeat WHERE run=? AND slot>=? AND slot<?')
        .get(r.id, from, to).n;
      const start = r.start + from * 1000,
        end = r.start + to * 1000;
      const notes = db
        .prepare('SELECT at,description FROM notes WHERE run=? AND at>=? AND at<? ORDER BY at')
        .all(r.id, start, end);
      const summary = {
        device: deviceLabel,
        start_utc: new Date(start),
        end_utc: new Date(end),
        expected_seconds: expected,
        rows,
        dual_valid_seconds: valid,
        dual_coverage: valid / expected,
        missing_seconds: expected - rows,
        longest_missing_seconds: Math.max(maxGap, to - 1 - prev),
        longest_without_valid_pair_seconds: Math.max(maxInvalid, to - 1 - lastValid),
        heartbeat_seconds: heartbeat,
        heartbeat_coverage: heartbeat / expected,
        boot_count: boots.size,
        lost_edges: lost,
        notes,
      };
      const summaryFile = join(dest, name + '.summary.json'),
        temp = summaryFile + '.' + process.pid + '.tmp';
      writeFileSync(temp, JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
      renameSync(temp, summaryFile);
    }
    db.prepare('INSERT INTO exports(run,name,version) VALUES(?,?,?) ON CONFLICT(run,name) DO UPDATE SET version=excluded.version').run(r.id, name, version);
    console.log('Exported', file);
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, arg, ...rest] = process.argv.slice(2);
  const env = openEnvironment(defaultDir);
  try {
    if (cmd === 'pilot' || cmd === 'week') {
      const r = env.start(cmd, arg);
      console.log(
        JSON.stringify({
          ...r,
          start_utc: new Date(r.start),
          end_utc: new Date(r.end),
          directory: folder(defaultDir, r),
        }),
      );
    } else if (cmd === 'export') await exportDue(env.db, defaultDir);
    else if (cmd === 'status') {
      const r = env.db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 1').get();
      if (!r) console.log('No run');
      else
        console.log(
          JSON.stringify({
            ...r,
            ...env.db
              .prepare('SELECT count(*) rows,max(received) last_seen FROM samples WHERE run=?')
              .get(r.id),
            directory: folder(defaultDir, r),
          }),
        );
    } else if (cmd === 'pause' || cmd === 'resume') {
      const at = Date.now();
      const run = Number(arg);
      env.db.exec('BEGIN IMMEDIATE');
      try {
        if (!env.db.prepare('SELECT id FROM runs WHERE id=? AND start<=? AND end>?').get(run,at,at))
          throw new Error('Specify an active study run');
        const result = cmd === 'pause'
          ? env.db.prepare('INSERT OR IGNORE INTO journal_pauses VALUES(?,?)').run(run,at)
          : env.db.prepare('DELETE FROM journal_pauses WHERE run=?').run(run);
        if (result.changes) {
          const note = [cmd === 'pause' ? 'Flash acquisition paused.' : 'Flash acquisition resumed.', ...rest].join(' ');
          env.db.prepare('INSERT INTO notes VALUES(?,?,?)').run(run,at,note);
        }
        env.db.exec('COMMIT');
      } catch (error) { env.db.exec('ROLLBACK'); throw error; }
      console.log(cmd,run,new Date(at).toISOString());
    } else if (cmd === 'note') {
      const r = env.db.prepare('SELECT * FROM runs WHERE id=?').get(Number(arg));
      const at = Date.now(),
        note = rest.join(' ').trim();
      if (!r || at < r.start || at >= r.end || !note)
        throw new Error('Specify active run ID and a note');
      env.db.prepare('INSERT INTO notes VALUES(?,?,?)').run(r.id, at, note);
      console.log('Note saved');
    } else throw new Error('Usage: environment.mjs pilot|week DEVICE, status, pause|resume RUN [REASON], note RUN TEXT, or export');
  } finally {
    env.close();
  }
}
