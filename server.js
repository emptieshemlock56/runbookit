require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

const { attachUser } = require('./auth');
const { db } = require('./db');
const { maybeRunScheduledBackup } = require('./backup');
const authRoutes = require('./routes/auth');
const articleRoutes = require('./routes/articles');
const adminRoutes = require('./routes/admin');
const publicRoutes = require('./routes/public');
const uploadRoutes = require('./routes/uploads');
const notificationRoutes = require('./routes/notifications');
const publishRoutes = require('./routes/publish');
const { router: pageRoutes, sendNotFound } = require('./routes/pages');

const app = express();
const PORT = process.env.PORT || 3000;

// Trust one hop of proxy (needed for correct client IPs behind Railway/Render/Nginx)
app.set('trust proxy', 1);

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Only needed if you serve the frontend from a different origin than the API
// (e.g. a separate static host). If frontend and API are on the same domain,
// CORS_ORIGIN can be left unset.
if (process.env.CORS_ORIGIN) {
  app.use(cors({ origin: process.env.CORS_ORIGIN, credentials: true }));
}

// API responses can vary per signed-in user (session, admin status, etc.) and must
// never be cached by a CDN or browser - a cached response could otherwise be served
// to a different visitor entirely. This also means a config change (like adding a
// Turnstile key) takes effect immediately instead of waiting out a stale cache.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use(attachUser);

// Rate limiting: throttles brute-force login attempts, signup spam, and scripted
// mass-editing/commenting. These are generous enough for normal human use.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});
const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many changes in a short time. Please slow down and try again shortly.' },
});

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/signup', authLimiter);
app.use('/api/auth/login/totp', authLimiter);
app.use('/api/auth/login/verify-email', authLimiter);
app.use('/api/auth/login/resend-email-code', authLimiter);
app.use('/api/auth/login/2fa-setup', authLimiter);
app.use('/api/auth/login/2fa-confirm', authLimiter);
app.use('/api/auth/reset-password', authLimiter);
app.use('/api/auth/2fa/confirm', authLimiter);
app.use('/api/auth/2fa/disable', authLimiter);
app.use('/api/auth/verify-email', authLimiter);
app.use('/api/auth/resend-verification', authLimiter);
app.use('/api/articles', (req, res, next) => {
  if (req.method === 'GET') return next();
  return writeLimiter(req, res, next);
});
app.use('/api/uploads', writeLimiter);
app.use('/api/publish', writeLimiter);

app.use('/api/auth', authRoutes);
app.use('/api', articleRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', publicRoutes);
app.use('/api', uploadRoutes);
app.use('/api', notificationRoutes);
app.use('/api', publishRoutes);

// RSS feed of the most recently updated articles - plain XML, no auth, standard RSS reader path.
app.get('/rss.xml', (req, res) => {
  const rows = db.prepare('SELECT * FROM articles ORDER BY updated_at DESC LIMIT 30').all();
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const host = req.protocol + '://' + req.get('host');
  const items = rows.map(a => `
    <item>
      <title>${esc(a.title)}</title>
      <link>${host}/#article/${esc(a.slug)}</link>
      <guid isPermaLink="false">${esc(a.slug)}</guid>
      <pubDate>${new Date(a.updated_at).toUTCString()}</pubDate>
      <description>${esc(a.body.replace(/[#>*`]/g, '').trim().slice(0, 300))}</description>
    </item>`).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>runbookIT.wiki</title>
  <link>${host}</link>
  <description>Community-written IT how-tos, most recently updated first.</description>
  ${items}
</channel></rss>`;
  res.type('application/rss+xml').send(xml);
});

// Unknown API paths get a JSON 404 instead of falling through to the page routes.
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// Home page, /runbook/:slug article pages, robots.txt and sitemap.xml. Mounted before the
// static files so "/" and "/index.html" get the canonical home page, not the raw file.
app.use(pageRoutes);

app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  setHeaders: (res) => res.set('Cache-Control', 'no-store'),
}));

// Anything else is a real 404 (not the home page with a 200), so search engines don't
// index made-up addresses as copies of the home page.
app.use(sendNotFound);

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

app.listen(PORT, () => {
  console.log(`howtosysadmin running at http://localhost:${PORT}`);
});

// Auto-backup check: runs on startup, then every hour. Each run is a no-op unless
// auto-backup is enabled, configured, and it's been ~24h since the last successful run.
maybeRunScheduledBackup();
setInterval(maybeRunScheduledBackup, 60 * 60 * 1000);
