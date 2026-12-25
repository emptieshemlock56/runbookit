// Server-side copy of the markdown-lite renderer in public/app.js (mdToHtml), used to put
// article text straight into the HTML of /runbook/:slug so search engines can read it
// without running JavaScript. Keep the two in step: same headings, lists, code blocks,
// blockquotes, bold/italic/code, images and links.
//
// One deliberate difference: link and image addresses are limited to http(s), site-relative
// (/...) and in-page (#...) targets, and quotes are escaped, so nothing in an article can
// break out of an attribute in the server-rendered page.

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Text arrives already escaped, so &amp; etc. are fine; anything else that isn't a plain
// web or site address is dropped.
function safeUrl(u) {
  const url = String(u).trim();
  if (/^(https?:\/\/|\/(?!\/)|#)/i.test(url)) return url;
  return null;
}

function inline(t) {
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  t = t.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, src) => {
    const url = safeUrl(src);
    return url ? `<img src="${url}" alt="${alt}" loading="lazy" style="max-width:100%;border-radius:6px;margin:6px 0;display:block;">` : alt;
  });
  t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, text, href) => {
    const url = safeUrl(href);
    return url ? `<a href="${url}" target="_blank" rel="noopener">${text}</a>` : text;
  });
  return t;
}

function mdToHtml(src) {
  if (!src) return '';
  const lines = esc(src).replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let inCode = false, codeBuf = [];
  let listBuf = [], listType = null;
  let paraBuf = [];
  const flushList = () => {
    if (listBuf.length) {
      html += `<${listType}>` + listBuf.map(li => `<li>${inline(li)}</li>`).join('') + `</${listType}>`;
      listBuf = []; listType = null;
    }
  };
  const flushPara = () => {
    if (paraBuf.length) { html += `<p>${inline(paraBuf.join(' '))}</p>`; paraBuf = []; }
  };
  const emitCodeBlock = () => {
    html += `<div class="hs-codeblock"><pre><code>${codeBuf.join('\n')}</code></pre></div>`;
  };
  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      flushPara(); flushList();
      if (!inCode) { inCode = true; codeBuf = []; } else { emitCodeBlock(); inCode = false; }
      continue;
    }
    if (inCode) { codeBuf.push(line); continue; }
    if (/^###\s+/.test(line)) { flushPara(); flushList(); html += `<h3>${inline(line.replace(/^###\s+/, ''))}</h3>`; continue; }
    if (/^##\s+/.test(line)) { flushPara(); flushList(); const h = line.replace(/^##\s+/, ''); html += `<h2 id="${slugify(h)}">${inline(h)}</h2>`; continue; }
    if (/^#\s+/.test(line)) { flushPara(); flushList(); html += `<h1>${inline(line.replace(/^#\s+/, ''))}</h1>`; continue; }
    if (/^&gt;\s?/.test(line)) { flushPara(); flushList(); html += `<blockquote>${inline(line.replace(/^&gt;\s?/, ''))}</blockquote>`; continue; }
    if (/^-\s+/.test(line)) { flushPara(); if (listType !== 'ul') { flushList(); listType = 'ul'; } listBuf.push(line.replace(/^-\s+/, '')); continue; }
    if (/^\d+\.\s+/.test(line)) { flushPara(); if (listType !== 'ol') { flushList(); listType = 'ol'; } listBuf.push(line.replace(/^\d+\.\s+/, '')); continue; }
    if (line.trim() === '') { flushPara(); flushList(); continue; }
    paraBuf.push(line.trim());
  }
  flushPara(); flushList();
  if (inCode && codeBuf.length) emitCodeBlock();
  return html;
}

// Plain-text summary of an article body for <meta name="description">: drops code blocks,
// markdown symbols and link addresses, and cuts at a word boundary.
function plainSummary(body, max = 155) {
  let t = String(body || '')
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+.*$/gm, ' ')
    .replace(/^\s*(&gt;|>|-|\d+\.)\s+/gm, '')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= max) return t;
  t = t.slice(0, max);
  const cut = t.lastIndexOf(' ');
  return (cut > max * 0.6 ? t.slice(0, cut) : t).replace(/[\s,.;:-]+$/, '') + '...';
}

// Address of the first picture in an article (markdown ![alt](address)), for share
// previews. Same rules as the renderer: only http(s) and site-relative addresses.
function firstImage(body) {
  const re = /!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g;
  let m;
  while ((m = re.exec(String(body || '')))) {
    const url = safeUrl(m[1]);
    if (url && !url.startsWith('#')) return url;
  }
  return null;
}

module.exports = { mdToHtml, plainSummary, esc, firstImage };
