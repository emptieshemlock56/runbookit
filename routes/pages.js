// Public pages that search engines read: the home page, one address per article
// (/runbook/:slug), robots.txt and sitemap.xml. Everything else gets a real 404.
//
// The article page is public/index.html with the article's own title, description,
// canonical link and text filled in, so the content is in the HTML itself. app.js then
// boots as usual, reads the address and opens the same article.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { db } = require('../db');
const { mdToHtml, plainSummary, esc } = require('../markdown');

const router = express.Router();

const SITE_NAME = 'runbookIT.wiki';
const indexPath = path.join(__dirname, '..', 'public', 'index.html');

// Canonical address of the site. Set PUBLIC_URL (e.g. https://runbookit.wiki) on the live
// server so canonical links and the sitemap always use it; otherwise it's worked out from
// the request, the same way rss.xml does.
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  return req.protocol + '://' + req.get('host');
}

function articleUrl(base, slug) {
  return `${base}/runbook/${encodeURIComponent(slug)}`;
}

// Fill public/index.html with page-specific head tags and (optionally) body content.
// Read on every request so an edited index.html takes effect without a restart.
function renderShell({ title, description, canonical, body = '', noindex = false, scripts = true }) {
  let html = fs.readFileSync(indexPath, 'utf8');
  if (title) html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);
  if (description) {
    html = html.replace(/<meta name="description" content="[^"]*"\s*\/?>/, `<meta name="description" content="${esc(description)}" />`);
  }
  const extraHead = [
    canonical ? `<link rel="canonical" href="${esc(canonical)}" />` : '',
    noindex ? '<meta name="robots" content="noindex" />' : '',
  ].filter(Boolean).join('\n');
  if (extraHead) html = html.replace('</head>', `${extraHead}\n</head>`);
  html = html.replace('<div id="app"></div>', `<div id="app">${body}</div>`);
  if (!scripts) html = html.replace(/<script\b[^>]*><\/script>\s*/g, '');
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
  res.status(404).send(renderShell({
    title: `Page not found | ${SITE_NAME}`,
    body,
    noindex: true,
    scripts: false,
  }));
}

// Home page. Served here rather than by express.static so it gets a canonical link.
router.get('/', (req, res) => {
  res.send(renderShell({ canonical: baseUrl(req) + '/' }));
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
  res.send(renderShell({
    title: `${a.title} | ${SITE_NAME}`,
    description: plainSummary(a.body),
    canonical: articleUrl(baseUrl(req), a.slug),
    body,
  }));
});

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nAllow: /\n\nSitemap: ${baseUrl(req)}/sitemap.xml\n`);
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
  res.type('application/xml').send(xml);
});

module.exports = { router, sendNotFound };
