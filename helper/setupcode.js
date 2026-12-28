// Setup codes, shared by what is set up with one: a short prefix and base64url JSON {u: an https address, t: a bearer token, ca: the
// server's root certificate as base64 DER (optional; then the only one trusted for that server)}. sources.js uses it ("cysrc1.").
//   decode(code, prefix, what) -> {url: URL, token, ca: PEM or ''} or {error: a sentence about `what`}
//   pem(base64)                -> the certificate as PEM, '' when it does not look like one
//   plain(e, what)             -> a TLS or connection error in words a person can act on ('' for any other)
const { URL } = require('./netcompat');

const b64 = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
function pem(s) {
  const der = b64(s);
  if (der.length < 100 || der[0] !== 0x30) return '';
  const lines = der.toString('base64').match(/.{1,64}/g) || [];
  return '-----BEGIN CERTIFICATE-----\n' + lines.join('\n') + '\n-----END CERTIFICATE-----\n';
}
function decode(code, prefix, what) {
  const s = String(code || '').replace(/\s+/g, '');
  if (s.indexOf(prefix) !== 0) return { error: 'This is not a ' + what + ' setup code.' };
  let j = null;
  try {
    j = JSON.parse(b64(s.slice(prefix.length)).toString('utf8'));
  } catch (_) {}
  if (!j || typeof j !== 'object' || typeof j.u !== 'string' || typeof j.t !== 'string')
    return { error: 'The setup code is damaged. Copy it again.' };
  let url;
  try {
    url = new URL(j.u);
  } catch (_) {
    return { error: 'The setup code has no valid address.' };
  }
  if (url.protocol !== 'https:') return { error: 'The ' + what + ' must use https.' };
  if (!/^[\x21-\x7e]{20,200}$/.test(j.t)) return { error: 'The setup code has no valid token.' };
  let ca = '';
  if (j.ca !== undefined) {
    ca = typeof j.ca === 'string' && /^[A-Za-z0-9+/=_-]{100,8000}$/.test(j.ca) ? pem(j.ca) : '';
    if (!ca) return { error: 'The certificate in the setup code is damaged.' };
  }
  return { url, token: j.t, ca };
}
function plain(e, what) {
  const m = String((e && e.message) || e);
  if (e && (e.status === 401 || e.status === 403)) return 'The ' + what + ' refused the token. Set it up again with a new setup code.';
  if (/certificate|self.signed|altnames|issuer|CERT_|SSL|TLS/i.test(m))
    return 'The ' + what + "'s certificate does not match the setup code.";
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|timed out/i.test(m)) return 'The ' + what + ' did not answer.';
  if (e && e.status) return 'The ' + what + ' answered with an error.';
  return '';
}

module.exports = { decode, pem, plain };
