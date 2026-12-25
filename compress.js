// Sends a text response (HTML, XML, CSS, JavaScript) gzipped when the browser accepts it,
// with an ETag so repeat visits can get a quick "304 Not Modified". Uses Node's built-in
// zlib, so no extra npm package is needed. If Nginx in front also gzips, it leaves an
// already-gzipped response alone.
const zlib = require('zlib');
const crypto = require('crypto');

const MIN_GZIP_BYTES = 1024;

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
}

function etagMatches(req, etag) {
  const inm = req.headers['if-none-match'];
  if (!inm) return false;
  return inm.split(',').map(s => s.trim().replace(/^W\//, '')).includes(etag);
}

// Pre-built bodies (raw + gzipped + etag) for content that doesn't change between requests,
// like app.js and styles.css. Build once, send many times.
function prepare(body) {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  return {
    raw,
    gz: raw.length >= MIN_GZIP_BYTES ? zlib.gzipSync(raw, { level: 9 }) : null,
    hash,
    etag: `"${hash.slice(0, 27)}"`,
  };
}

// type: full Content-Type value. cacheControl: Cache-Control value (default: no-cache,
// which lets the browser keep a copy but check it with the ETag before using it).
function sendBody(req, res, body, { type, cacheControl = 'no-cache' } = {}) {
  const p = (body && body.raw) ? body : prepare(body);
  const status = res.statusCode || 200;
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Vary', 'Accept-Encoding');
  const useGzip = !!p.gz && acceptsGzip(req);
  // Separate ETags for the gzipped and plain versions, so a cache never mixes them up.
  const etag = useGzip ? p.etag.replace(/"$/, '-gz"') : p.etag;
  res.setHeader('ETag', etag);
  if (status === 200 && etagMatches(req, etag)) {
    res.statusCode = 304;
    res.removeHeader('Content-Type');
    return res.end();
  }
  const out = useGzip ? p.gz : p.raw;
  if (useGzip) res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Content-Length', out.length);
  if (req.method === 'HEAD') return res.end();
  return res.end(out);
}

module.exports = { sendBody, prepare };
