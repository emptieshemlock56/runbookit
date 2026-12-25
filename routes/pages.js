// Public pages that search engines read: the home page, one address per article
// (/runbook/:slug), robots.txt, sitemap.xml and rss.xml, plus app.js, styles.css and the
// favicon (cached and gzipped). Everything else gets a real 404.
//
// The article page is public/index.html with the article's own title, description,
// canonical link and text filled in, so the content is in the HTML itself. app.js then
// boots as usual, reads the address and opens the same article.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { db, getArticleTags } = require('../db');
const { mdToHtml, plainSummary, esc, firstImage } = require('../markdown');
const { sendBody, prepare } = require('../compress');

const router = express.Router();

const SITE_NAME = 'runbookIT.wiki';
const indexPath = path.join(__dirname, '..', 'public', 'index.html');

// Canonical address of the site. Set PUBLIC_URL (e.g. https://runbookit.wiki) on the live
// server so canonical links and the sitemap always use it; otherwise it's worked out from
// the request.
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  return req.protocol + '://' + req.get('host');
}

function articleUrl(base, slug) {
  return `${base}/runbook/${encodeURIComponent(slug)}`;
}

// ---------- app.js, styles.css, favicon ----------
// Each page asks for /app.js?v=<hash> and /styles.css?v=<hash>, where the hash comes from
// the file's contents. A request with the current hash may be cached for a year, because a
// deploy that changes the file changes the hash and so the address. Requests without it
// (or with an old hash) are revalidated each time, so nothing ever runs stale code.
const ASSETS = {
  '/app.js': 'application/javascript; charset=utf-8',
  '/styles.css': 'text/css; charset=utf-8',
  '/favicon.svg': 'image/svg+xml',
};
const assetCache = {};
function asset(urlPath) {
  const file = path.join(__dirname, '..', 'public', urlPath.slice(1));
  const mtime = fs.statSync(file).mtimeMs;
  const hit = assetCache[urlPath];
  if (hit && hit.mtime === mtime) return hit;
  const built = { ...prepare(fs.readFileSync(file)), mtime };
  built.version = built.hash.slice(0, 12);
  assetCache[urlPath] = built;
  return built;
}
function versioned(urlPath) {
  try { return `${urlPath}?v=${asset(urlPath).version}`; } catch (e) { return urlPath; }
}
Object.keys(ASSETS).forEach(urlPath => {
  router.get(urlPath, (req, res) => {
    const a = asset(urlPath);
    const current = req.query && req.query.v === a.version;
    const cacheControl = current
      ? 'public, max-age=31536000, immutable'
      : (urlPath === '/favicon.svg' ? 'public, max-age=86400' : 'no-cache');
    sendBody(req, res, a, { type: ASSETS[urlPath], cacheControl });
  });
});

// Pages are the same for every visitor (who is signed in is fetched by app.js), so the
// browser may keep a copy and check it with the ETag on the next visit.
function sendHtml(req, res, html) {
  sendBody(req, res, html, { type: 'text/html; charset=utf-8' });
}

// Fill public/index.html with page-specific head tags and (optionally) body content.
// Read on every request so an edited index.html takes effect without a restart.
//   share: { type, title, url, image, published, modified } for Open Graph / Twitter card tags
//   jsonLd: structured data object, added as <script type="application/ld+json">
function renderShell({ title, description, canonical, body = '', noindex = false, scripts = true, share = null, jsonLd = null }) {
  let html = fs.readFileSync(indexPath, 'utf8');
  if (title) html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);
  if (description) {
    html = html.replace(/<meta name="description" content="[^"]*"\s*\/?>/, `<meta name="description" content="${esc(description)}" />`);
  }
  // Share previews use the bare article title (no " | runbookIT.wiki"); og:site_name says that.
  const pageTitle = (share && share.title) ? esc(share.title) : ((html.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
  const pageDesc = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
  const meta = (attr, key, val) => val ? `<meta ${attr}="${key}" content="${esc(val)}" />` : '';
  const shareTags = share ? [
    meta('property', 'og:site_name', SITE_NAME),
    meta('property', 'og:type', share.type || 'website'),
    // Title and description are already escaped in the HTML; pass them through as-is.
    `<meta property="og:title" content="${pageTitle}" />`,
    `<meta property="og:description" content="${pageDesc}" />`,
    meta('property', 'og:url', share.url),
    meta('property', 'og:image', share.image),
    meta('property', 'article:published_time', share.published),
    meta('property', 'article:modified_time', share.modified),
    meta('name', 'twitter:card', share.image ? 'summary_large_image' : 'summary'),
    `<meta name="twitter:title" content="${pageTitle}" />`,
    `<meta name="twitter:description" content="${pageDesc}" />`,
    meta('name', 'twitter:image', share.image),
  ] : [];
  const extraHead = [
    canonical ? `<link rel="canonical" href="${esc(canonical)}" />` : '',
    noindex ? '<meta name="robots" content="noindex" />' : '',
    ...shareTags,
    // "<" is escaped so nothing in an article title can close the script tag early.
    jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : '',
  ].filter(Boolean).join('\n');
  if (extraHead) html = html.replace('</head>', `${extraHead}\n</head>`);
  html = html.replace('<div id="app"></div>', `<div id="app">${body}</div>`);
  html = html.replace('href="/styles.css"', `href="${versioned('/styles.css')}"`);
  html = html.replace('src="/app.js"', `src="${versioned('/app.js')}"`);
  if (!scripts) html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>\s*/g, '');
  return html;
}

function categoryLabel(slug) {
  const row = db.prepare('SELECT label FROM categories WHERE slug = ?').get(slug);
  return row ? row.label : slug;
}

function sendNotFound(req, res) {
  const body = `<div class="hs-layout"><div class="hs-main"><div class="hs-empty">
    That page doesn't exist. It may have been moved or the address may be mistyped.<br><br>
    <a href="/">Browse all articles</a>
  </div></div></div>`;
  res.status(404);
  sendHtml(req, res, renderShell({
    title: `Page not found | ${SITE_NAME}`,
    body,
    noindex: true,
    scripts: false,
  }));
}

// Home page. Served here rather than by express.static so it gets a canonical link. The
// list of articles is in the HTML as plain links, so search engines can find every article
// from the home page without running JavaScript; app.js replaces it when it starts.
router.get('/', (req, res) => {
  const base = baseUrl(req);
  // Capped so the home page stays small as the wiki grows; the sitemap lists every article.
  const rows = db.prepare('SELECT slug, title, body FROM articles ORDER BY updated_at DESC LIMIT 100').all();
  const body = `<div class="hs-layout"><div class="hs-main">
    <div class="hs-list-head"><h2>All Articles</h2></div>
    ${rows.map(a => `<div class="hs-card"><a class="hs-card-link" href="/runbook/${encodeURIComponent(a.slug)}">
      <p class="hs-card-title">${esc(a.title)}</p>
      <p class="hs-card-excerpt">${esc(plainSummary(a.body))}</p>
    </a></div>`).join('\n    ')}
  </div></div>`;
  sendHtml(req, res, renderShell({
    canonical: base + '/',
    body,
    share: { type: 'website', url: base + '/' },
    jsonLd: { '@context': 'https://schema.org', '@type': 'WebSite', name: SITE_NAME, url: base + '/' },
  }));
});

// Old bookmarks of the raw file land on the home page's one address.
router.get('/index.html', (req, res) => res.redirect(301, '/'));

// One address per article, with its text in the HTML.
router.get('/runbook/:slug', (req, res) => {
  const a = db.prepare('SELECT * FROM articles WHERE slug = ?').get(req.params.slug);
  if (!a) return sendNotFound(req, res);
  const updated = new Date(a.updated_at);
  const body = `<div class="hs-layout"><div class="hs-main">
    <div class="hs-breadcrumb"><a href="/">all articles</a> / ${esc(categoryLabel(a.category))}</div>
    <div class="hs-article-head">
      <h1>${esc(a.title)}</h1>
      <div class="hs-trustbar">
        <span class="fresh">Updated <time datetime="${updated.toISOString()}">${updated.toISOString().slice(0, 10)}</time></span>
        <span class="sep">|</span><span>by ${esc(a.updated_by)}</span>
      </div>
    </div>
    <div class="hs-body">${mdToHtml(a.body)}</div>
  </div></div>`;
  const base = baseUrl(req);
  const url = articleUrl(base, a.slug);
  const description = plainSummary(a.body);
  // First picture in the article, if any, for share previews (made absolute).
  let image = firstImage(a.body);
  if (image && image.startsWith('/')) image = base + image;
  const published = new Date(a.created_at).toISOString();
  const modified = updated.toISOString();
  let tags = [];
  try { tags = getArticleTags(a.id); } catch (e) { tags = []; }
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: a.title.length > 110 ? a.title.slice(0, 107) + '...' : a.title,
    description,
    url,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    datePublished: published,
    dateModified: modified,
    author: { '@type': 'Person', name: a.created_by },
    publisher: { '@type': 'Organization', name: SITE_NAME, url: base + '/' },
    articleSection: categoryLabel(a.category),
  };
  if (tags.length) jsonLd.keywords = tags.join(', ');
  if (image) jsonLd.image = [image];
  sendHtml(req, res, renderShell({
    title: `${a.title} | ${SITE_NAME}`,
    description,
    canonical: url,
    body,
    share: { type: 'article', title: a.title, url, image, published, modified },
    jsonLd,
  }));
});

router.get('/robots.txt', (req, res) => {
  sendBody(req, res, `User-agent: *\nAllow: /\n\nSitemap: ${baseUrl(req)}/sitemap.xml\n`, { type: 'text/plain; charset=utf-8' });
});

router.get('/sitemap.xml', (req, res) => {
  const base = baseUrl(req);
  const rows = db.prepare('SELECT slug, updated_at FROM articles ORDER BY updated_at DESC').all();
  const newest = rows.length ? rows[0].updated_at : Date.now();
  const entry = (loc, ts) => `  <url>\n    <loc>${esc(loc)}</loc>\n    <lastmod>${new Date(ts).toISOString().slice(0, 10)}</lastmod>\n  </url>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[entry(base + '/', newest), ...rows.map(r => entry(articleUrl(base, r.slug), r.updated_at))].join('\n')}
</urlset>
`;
  sendBody(req, res, xml, { type: 'application/xml; charset=utf-8' });
});

// RSS feed of the most recently updated articles - plain XML, no auth, standard RSS reader path.
// Each item links to the article's own /runbook/<slug> address. The guid stays the bare slug
// (as before), so feed readers don't show every article again as new.
router.get('/rss.xml', (req, res) => {
  const rows = db.prepare('SELECT * FROM articles ORDER BY updated_at DESC LIMIT 30').all();
  const base = baseUrl(req);
  const items = rows.map(a => `
    <item>
      <title>${esc(a.title)}</title>
      <link>${esc(articleUrl(base, a.slug))}</link>
      <guid isPermaLink="false">${esc(a.slug)}</guid>
      <pubDate>${new Date(a.updated_at).toUTCString()}</pubDate>
      <description>${esc(a.body.replace(/[#>*`]/g, '').trim().slice(0, 300))}</description>
    </item>`).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>runbookIT.wiki</title>
  <link>${esc(base + '/')}</link>
  <description>Community-written IT how-tos, most recently updated first.</description>
  ${items}
</channel></rss>`;
  sendBody(req, res, xml, { type: 'application/rss+xml; charset=utf-8' });
});

module.exports = { router, sendNotFound };
