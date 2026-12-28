// Writes addons/index.json: the catalog the service reads from GitHub (helper/addons.js). Every file of every add-on in
// addons/catalog/<id>/ with its SHA-256, so the service installs nothing that does not match. Run it after changing an add-on (a test
// fails when the index is old).
// For a source of your own (docs/sources.md), the same folder may hold programs/*.tgz and a programs.json that lists them
// ([{id, name, version, description, apps, archive}], or {name: <the source's name>, programs: [...]}): they are listed with their size
// and SHA-256.
//   node tools/addon-index.js [dir]           write [dir or addons]/index.json
//   node tools/addon-index.js [dir] --check   exit 1 when it is not up to date
'use strict';
const fs = require('fs'),
  path = require('path'),
  crypto = require('crypto');
const argDir = process.argv.slice(2).filter(a => a.charAt(0) !== '-')[0];
const defaultRoot = path.join(__dirname, '..', 'addons');
const root = argDir ? path.resolve(argDir) : defaultRoot;

function walk(dir, base, out) {
  for (const n of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, n);
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) throw new Error(base + n + ': a link cannot be in an add-on');
    if (st.isDirectory()) walk(p, base + n + '/', out);
    else out[base + n] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return out;
}

// the programs of a source folder, as programs.json lists them, each with the size and SHA-256 of its archive
function programsOf(dir) {
  const f = path.join(dir, 'programs.json');
  if (!fs.existsSync(f)) return {};
  const j = JSON.parse(fs.readFileSync(f, 'utf8')),
    list = Array.isArray(j) ? j : j.programs;
  if (!Array.isArray(list)) throw new Error('programs.json is a list of programs, or {name, programs}');
  const programs = list.map(p => {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(p.id || '') || !/^\d+\.\d+\.\d+$/.test(p.version || ''))
      throw new Error('programs.json: every program needs an id and a version like 1.0.0');
    if (!/^programs\/[A-Za-z0-9][\w.-]{0,100}\.tgz$/.test(p.archive || '')) throw new Error(p.id + ': archive must be programs/<file>.tgz');
    const buf = fs.readFileSync(path.join(dir, p.archive));
    return {
      id: p.id,
      name: p.name || p.id,
      version: p.version,
      description: p.description || '',
      apps: p.apps || [],
      archive: p.archive,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      size: buf.length,
    };
  });
  return Object.assign(j.name ? { name: j.name } : {}, { programs });
}

function build(dir) {
  const addons = [];
  const cat = path.join(dir || defaultRoot, 'catalog');
  const ids = fs.existsSync(cat) ? fs.readdirSync(cat).sort() : []; // no catalog folder: an empty catalog
  for (const id of ids) {
    const d = path.join(cat, id);
    if (!fs.statSync(d).isDirectory()) continue;
    const m = JSON.parse(fs.readFileSync(path.join(d, 'addon.json'), 'utf8'));
    if (m.id !== id) throw new Error(id + ': the folder name must be the id');
    addons.push({
      id,
      name: m.name,
      version: m.version,
      description: m.description || '',
      kind: m.kind,
      permissions: m.permissions || [],
      luna: (m.luna || []).map(l => l.uri),
      local: m.local || [],
      files: walk(d, '', {}),
    });
  }
  const more = programsOf(dir || defaultRoot);
  return (
    JSON.stringify(
      Object.assign({}, more.name ? { name: more.name } : {}, { addons }, more.programs ? { programs: more.programs } : {}),
      null,
      2
    ) + '\n'
  );
}

if (require.main === module) {
  const out = path.join(root, 'index.json'),
    text = build(root);
  if (process.argv.indexOf('--check') >= 0) {
    const same = fs.existsSync(out) && fs.readFileSync(out, 'utf8') === text;
    if (!same) console.error(out + ' is not up to date: run node tools/addon-index.js');
    process.exit(same ? 0 : 1);
  }
  fs.writeFileSync(out, text);
  console.log('wrote ' + out);
}
module.exports = { build };
