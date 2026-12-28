// Programs: what a source offers that is not an add-on (a server, a package...), installed and updated through the script it brings.
// An archive holds a file `control` at its top, run as `sh control <command>` in the unpacked folder with a clean environment:
//   busy      exit 0: in use now, leave it (10 s)        install  put the new version in place (180 s)
//   check     exit 0: the new version runs (again every 3 s, for up to 60 s)
//   rollback  put back what was there before install (120 s)                    remove  take it off (120 s)
// Under P.D/programs/<id>/: installed.json {id, name, version, source, sha256, apps, at}, current/control (kept for busy and remove),
// data/ (the program's own, never deleted here), failed.json (a version that did not work), control.log (the last command's output),
// removing (the remove script's process, while it runs).
// An install unpacks into programs/.staging-<id>/; the file `installing` there says install has begun: {version, source, at, pid,
// start}, pid being the process group of the script that runs now and start what tells it from a later process with the same id. A
// service that was restarted in the middle ends that script, then runs rollback at its next start (recover).
const fs = require('fs'),
  path = require('path'),
  crypto = require('crypto');
const P = require('./paths'),
  exec = require('./exec'),
  { mkdirp } = require('./netcompat'),
  { unpack } = require('./untar');

const ID = /^[a-z][a-z0-9-]{1,31}$/;
const LIMITS = { busy: 10000, install: 180000, check: 10000, rollback: 120000, remove: 120000 };
const MAX_UNPACKED = 800 * 1024 * 1024;
const END_MS = 10000; // how long recover() waits for a script it ended
const BUSY_TEXT = 'A plugin is being installed or removed. Try again in a few minutes.';
const CUT_OFF = 'it was cut off by a restart';

const rmrf = d => {
  try {
    if (!fs.lstatSync(d).isDirectory()) return fs.unlinkSync(d);
    for (const n of fs.readdirSync(d)) rmrf(path.join(d, n));
    fs.rmdirSync(d);
  } catch (_) {}
};
const unlink = f => {
  try {
    fs.unlinkSync(f);
  } catch (_) {}
};
const readJson = f => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) {
    return null;
  }
};
const writeFile = (f, data) => {
  fs.writeFileSync(f + '.tmp', data);
  fs.renameSync(f + '.tmp', f);
};
// when a process started (with the boot it belongs to), or '' when it is gone
const startOf = pid => {
  try {
    const s = fs.readFileSync(P.PROC + '/' + pid + '/stat', 'utf8');
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
    return f[0] === 'Z' ? '' : fs.readFileSync(P.PROC + '/sys/kernel/random/boot_id', 'utf8').trim() + ' ' + f[19];
  } catch (_) {
    return '';
  }
};
// is the script a marker names still running (and not another process that got its id)?
const alive = m => !!(m && m.pid > 1 && m.start && startOf(m.pid) === m.start);
// ends that script's whole group and waits until it is gone
async function endScript(m) {
  if (!alive(m)) return;
  const until = Date.now() + END_MS;
  try {
    process.kill(-m.pid, 'SIGKILL');
    while (Date.now() < until) {
      process.kill(-m.pid, 0); // throws once nothing is left of the group
      await new Promise(res => setTimeout(res, 100));
    }
    console.log('programs: the script that was cut off did not end in time');
  } catch (_) {}
}
const afterRollback = (back, had) => (back ? (had ? 'the version before is back' : 'it was taken off again') : 'and going back failed too');
const sha256File = f =>
  new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(f)
      .on('data', c => h.update(c))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
const freeBytes = async dir => {
  const r = await exec.run('df', ['-Pk', dir], { timeout: 10000 });
  const cols = (r.out.trim().split('\n').pop() || '').split(/\s+/);
  return r.ok && /^\d+$/.test(cols[3] || '') ? +cols[3] * 1024 : -1;
};

// opts, for the tests: free(dir) -> bytes, checkEveryMs, checkForMs, limits
function create(opts) {
  const o = opts || {};
  const limits = Object.assign({}, LIMITS, o.limits),
    everyMs = o.checkEveryMs || 3000,
    forMs = o.checkForMs || 60000,
    free = o.free || freeBytes;
  const root = P.D + '/programs';
  const home = id => path.join(root, id),
    recordFile = id => path.join(home(id), 'installed.json'),
    failedFile = id => path.join(home(id), 'failed.json'),
    current = id => path.join(home(id), 'current'),
    staging = id => path.join(root, '.staging-' + id);

  const record = id => {
    const r = ID.test(id) ? readJson(recordFile(id)) : null;
    return r && r.id === id && typeof r.version === 'string' ? r : null;
  };
  const failed = id => (ID.test(id) ? readJson(failedFile(id)) : null);
  function installed() {
    let names = [];
    try {
      names = fs.readdirSync(root).sort();
    } catch (_) {}
    return names.map(record).filter(Boolean);
  }

  // mark: {file, note}: the marker that is to say which process group runs this command
  async function control(id, dir, command, version, ms, mark) {
    mkdirp(path.join(home(id), 'data'));
    const r = await exec.script(['control', command], {
      cwd: dir,
      env: {
        PATH: P.ENV.PATH,
        CYTV_PROGRAM_ID: id,
        CYTV_PROGRAM_VERSION: version,
        CYTV_PROGRAM_DATA: path.join(home(id), 'data'),
      },
      ms: ms || limits[command],
      log: path.join(home(id), 'control.log'),
      started:
        mark &&
        (pid => {
          try {
            writeFile(mark.file, JSON.stringify(Object.assign({}, mark.note, { pid, start: startOf(pid) })));
          } catch (_) {}
        }),
    });
    if (!r.ok && command !== 'busy' && command !== 'check') {
      let tail = '';
      try {
        tail = fs.readFileSync(path.join(home(id), 'control.log'), 'utf8').slice(-300);
      } catch (_) {}
      console.log('program ' + id + ': ' + command + (r.timedOut ? ' took too long' : ' exit ' + r.code) + ' ' + tail.trim());
    }
    return r;
  }
  // exit 0 is in use; a busy that does not end in time counts as in use too
  async function inUse(id, dir, version) {
    const r = await control(id, dir, 'busy', version);
    return r.ok || r.timedOut;
  }
  async function runs(id, dir, version, mark) {
    const until = Date.now() + forMs;
    for (;;) {
      const r = await control(id, dir, 'check', version, Math.max(1000, Math.min(limits.check, until - Date.now())), mark);
      if (r.ok) return true;
      if (Date.now() + everyMs >= until) return false;
      await new Promise(res => setTimeout(res, everyMs));
    }
  }

  // entry: the index's {id, name, version, apps, archive, sha256, size}; from: {key, download(rel, file, max)}; step(text)
  async function install(entry, from, step) {
    const say = step || (() => {});
    const { id, version } = entry;
    if (!ID.test(id)) return { error: 'bad id' };
    const rec = record(id);
    if (rec && rec.source !== from.key) return { error: 'this program is installed from another source; remove it first' };
    const stage = staging(id),
      files = path.join(stage, 'files'),
      archive = path.join(stage, 'archive.tgz');
    try {
      rmrf(stage);
      mkdirp(files);
      mkdirp(home(id));
      say('downloading');
      const room = await free(root);
      if (room < 0) throw new Error('the free space could not be checked');
      if (room < entry.size * 3) throw new Error('not enough free space on the TV');
      await from.download(entry.archive, archive, entry.size);
      say('checking the download');
      if (fs.statSync(archive).size !== entry.size || (await sha256File(archive)) !== entry.sha256)
        throw new Error('the download does not match the source (nothing was run)');
      await unpack(archive, files, { maxBytes: Math.min(MAX_UNPACKED, room - entry.size) });
      unlink(archive);
      if (!fs.existsSync(path.join(files, 'control')) || !fs.statSync(path.join(files, 'control')).isFile())
        throw new Error('the archive has no control file');
      const old = rec && fs.existsSync(path.join(current(id), 'control'));
      if (await inUse(id, old ? current(id) : files, rec ? rec.version : version)) {
        rmrf(stage);
        return { error: 'it is in use now; try again later', busy: true };
      }
    } catch (e) {
      rmrf(stage);
      return { error: String((e && e.message) || e).slice(0, 160) };
    }

    const at = Date.now(),
      mark = { file: path.join(stage, 'installing'), note: { version, source: from.key, at } };
    writeFile(mark.file, JSON.stringify(mark.note));
    say('installing');
    let why = '';
    if (!(await control(id, files, 'install', version, 0, mark)).ok) why = 'its install failed';
    else {
      say('checking that it runs');
      if (!(await runs(id, files, version, mark))) why = 'it did not start';
    }
    if (why) {
      say('rolling back');
      const back = (await control(id, files, 'rollback', version, 0, mark)).ok;
      writeFile(failedFile(id), JSON.stringify({ version, source: from.key, why, at: Date.now() }));
      rmrf(stage);
      return { error: version + ': ' + why + '; ' + afterRollback(back, rec), rolledBack: back };
    }
    // the record goes first: from here on recover() knows this install as done (its `at`) and finishes it instead of rolling back
    writeFile(
      recordFile(id),
      JSON.stringify({
        id,
        name: entry.name,
        version,
        source: from.key,
        sha256: entry.sha256,
        apps: entry.apps || [],
        at,
      })
    );
    finish(id, stage);
    return { id, version };
  }
  // what follows the record: control is kept, and the staging folder goes with its marker
  function finish(id, stage) {
    const script = path.join(stage, 'files', 'control');
    if (fs.existsSync(script)) {
      mkdirp(current(id));
      writeFile(path.join(current(id), 'control'), fs.readFileSync(script));
    }
    unlink(failedFile(id));
    rmrf(stage);
  }

  async function remove(id, step) {
    const rec = record(id);
    if (!rec) return { error: 'not installed' };
    if (fs.existsSync(path.join(current(id), 'control'))) {
      if (await inUse(id, current(id), rec.version)) return { error: 'it is in use now; try again later', busy: true };
      if (step) step('removing');
      const mark = { file: path.join(home(id), 'removing'), note: {} };
      const r = await control(id, current(id), 'remove', rec.version, 0, mark);
      unlink(mark.file);
      if (!r.ok) return { error: 'its remove failed; it is still listed' };
    }
    unlink(recordFile(id));
    unlink(failedFile(id));
    rmrf(current(id));
    return { id };
  }

  // is a script that installs or removes running now? Asked of the markers, so that an updater without the service sees it too
  function running() {
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch (_) {}
    return names.some(n => alive(readJson(path.join(root, n, n.indexOf('.staging-') === 0 ? 'installing' : 'removing'))));
  }

  // at the service's start: an install that was cut off has its script ended, is rolled back and recorded as failed, and every
  // staging folder goes. Resolves the failures as [{id, error, rolledBack}].
  async function recover() {
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch (_) {}
    const out = [];
    for (const n of names) {
      const m = /^\.staging-([a-z][a-z0-9-]{1,31})$/.exec(n);
      if (!m) continue;
      const id = m[1],
        stage = path.join(root, n),
        file = path.join(stage, 'installing');
      if (fs.existsSync(file)) {
        const note = readJson(file) || {},
          rec = record(id);
        await endScript(note);
        if (rec && rec.version === note.version && rec.at === note.at) {
          finish(id, stage);
          continue;
        }
        const version = String(note.version || '');
        console.log('program ' + id + ': the install of ' + version + ' was cut off; rolling back');
        const back = (await control(id, path.join(stage, 'files'), 'rollback', version, 0, { file, note })).ok;
        mkdirp(home(id));
        writeFile(failedFile(id), JSON.stringify({ version, source: note.source, why: CUT_OFF, at: Date.now() }));
        out.push({ id, error: version + ': ' + CUT_OFF + '; ' + afterRollback(back, rec), rolledBack: back });
      } // else not begun yet: nothing to undo
      rmrf(stage);
    }
    return out;
  }

  return { install, remove, recover, running, record, failed, installed };
}

module.exports = { create, BUSY_TEXT };
