// Unpacks a .tgz that only holds plain files and folders, for programs.js. The archive is read here, not by the TV's tar, so what is
// checked is exactly what is written: a link, a device, an absolute path or a path with .. refuses the whole archive (the caller
// deletes the folder it was unpacking into). Streamed, so a large archive is never held in memory.
// Reading stops at the end block; the headers that only describe the next entry (PAX, long names) are limited in number and size.
//   unpack(file, dir, {maxBytes, maxFiles, maxMetaBytes}) -> Promise, rejects with a sentence
const fs = require('fs'),
  path = require('path'),
  zlib = require('zlib');
const { mkdirp } = require('./netcompat');

const text = (b, from, len) => {
  const s = b.slice(from, from + len);
  const z = s.indexOf(0);
  return s.slice(0, z < 0 ? s.length : z).toString('utf8');
};
const octal = (b, from, len) => {
  const s = text(b, from, len).trim();
  if (b[from] & 0x80 || !/^[0-7]*$/.test(s)) throw new Error('the archive is damaged');
  return parseInt(s || '0', 8);
};
// the header's checksum: the sum of its bytes, with the checksum field read as spaces
function checked(h) {
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
  if (sum !== octal(h, 148, 8)) throw new Error('the archive is damaged');
}
// the path inside the archive as a safe relative one ('' for the top folder itself)
function safe(name) {
  if (name.charAt(0) === '/' || /[\0\\]/.test(name)) throw new Error('the archive has an absolute or odd path');
  const parts = name.split('/').filter(p => p !== '' && p !== '.');
  if (parts.indexOf('..') >= 0) throw new Error('the archive has a path with ..');
  return parts.join('/');
}
// pax records: "<length> <key>=<value>\n"
function pax(buf) {
  const out = {};
  let at = 0;
  while (at < buf.length) {
    const sp = buf.indexOf(32, at),
      len = sp < 0 ? 0 : parseInt(buf.slice(at, sp).toString(), 10);
    if (!(len > 0)) break;
    const rec = buf.slice(sp + 1, at + len - 1).toString('utf8'),
      eq = rec.indexOf('=');
    out[rec.slice(0, eq)] = rec.slice(eq + 1);
    at += len;
  }
  return out;
}

function unpack(file, dir, opts) {
  const maxBytes = (opts && opts.maxBytes) || 1 << 30,
    maxFiles = (opts && opts.maxFiles) || 5000,
    maxMetaBytes = (opts && opts.maxMetaBytes) || 4 << 20;
  return new Promise((resolve, reject) => {
    const input = fs.createReadStream(file),
      gz = zlib.createGunzip();
    let buf = Buffer.alloc(0),
      cur = null, // the entry whose data is being read: {left, pad, fd} or {left, pad, meta, type}
      over = {}, // what a pax or long-name entry says of the next one
      total = 0,
      count = 0,
      metas = 0,
      metaBytes = 0,
      ended = false,
      settled = false;
    const done = err => {
      if (settled) return;
      settled = true;
      if (cur && cur.fd !== undefined) fs.closeSync(cur.fd);
      input.destroy();
      gz.destroy();
      if (err) reject(err);
      else resolve();
    };
    function header(h) {
      if (h.every(b => b === 0)) return void (ended = true);
      checked(h);
      const type = String.fromCharCode(h[156] || 48);
      let size = octal(h, 124, 12);
      if (type === 'x' || type === 'g' || type === 'L') {
        if (size > 65536) throw new Error('the archive is damaged');
        metaBytes += size;
        if (++metas > maxFiles * 2 || metaBytes > maxMetaBytes) throw new Error('the archive has too many extended headers');
        cur = { left: size, pad: (512 - (size % 512)) % 512, meta: [], type };
        return;
      }
      const prefix = h.slice(257, 263).toString('binary') === 'ustar\0' ? text(h, 345, 155) : '';
      const name = safe(over.path !== undefined ? over.path : (prefix ? prefix + '/' : '') + text(h, 0, 100));
      if (over.size !== undefined) size = parseInt(over.size, 10);
      over = {};
      if (type !== '0' && type !== '5') throw new Error('the archive has a link or a special file');
      if (++count > maxFiles) throw new Error('the archive has too many files');
      if (type === '5') {
        if (name) mkdirp(path.join(dir, name));
        return;
      }
      if (!name || !(size >= 0)) throw new Error('the archive is damaged');
      total += size;
      if (total > maxBytes) throw new Error('the archive is too large when unpacked');
      mkdirp(path.dirname(path.join(dir, name)));
      const fd = fs.openSync(path.join(dir, name), 'w', octal(h, 100, 8) & 0o111 ? 0o755 : 0o644);
      cur = { left: size, pad: (512 - (size % 512)) % 512, fd };
    }
    function feed() {
      while (!ended) {
        if (cur) {
          const n = Math.min(cur.left, buf.length);
          if (n) {
            if (cur.meta) cur.meta.push(buf.slice(0, n));
            else fs.writeSync(cur.fd, buf, 0, n);
            buf = buf.slice(n);
            cur.left -= n;
          }
          if (cur.left || buf.length < cur.pad) return;
          buf = buf.slice(cur.pad);
          if (cur.fd !== undefined) fs.closeSync(cur.fd);
          else if (cur.type === 'L') over.path = text(Buffer.concat(cur.meta), 0, Buffer.concat(cur.meta).length);
          else if (cur.type === 'x') over = Object.assign(over, pax(Buffer.concat(cur.meta)));
          cur = null;
        } else {
          if (buf.length < 512) return;
          const h = buf.slice(0, 512);
          buf = buf.slice(512);
          header(h);
        }
      }
      done(null); // nothing after the end block is read
    }
    gz.on('data', chunk => {
      if (settled) return;
      try {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        feed();
      } catch (e) {
        done(e);
      }
    });
    gz.on('end', () => done(ended || (!cur && !buf.length && count) ? null : new Error('the archive is cut short')));
    gz.on('error', () => done(new Error('the archive is damaged')));
    input.on('error', done);
    input.pipe(gz);
  });
}

module.exports = { unpack };
