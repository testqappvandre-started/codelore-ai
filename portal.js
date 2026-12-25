'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const sourceLegend = 'As marcas [F1], [F2], [F3] etc. indicam a fonte consultada para a afirmação ao lado. Use a lista abaixo para localizar o arquivo, texto ou trecho correspondente.';

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function inlineMarkdown(text) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g).map((part, index) => {
    if (index % 2 === 0) return escapeHtml(part);
    if (part.startsWith('`')) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    if (part.startsWith('**')) return `<strong>${escapeHtml(part.slice(2, -2))}</strong>`;
    return `<em>${escapeHtml(part.slice(1, -1))}</em>`;
  }).join('');
}

function markdownToHtml(markdown, headingOffset = 1) {
  const lines = markdown.split(/\r?\n/);
  const html = [];
  let code = false;
  let list = '';
  const closeList = () => { if (list) { html.push(`</${list}>`); list = ''; } };
  for (const [index, line] of lines.entries()) {
    if (/^\s*```/.test(line)) {
      closeList();
      html.push(code ? '</code></pre>' : '<pre><code>');
      code = !code;
    } else if (code) {
      html.push(`${escapeHtml(line)}\n`);
    } else {
      const heading = line.match(/^(#{1,6})\s+(.+)/);
      const item = line.match(/^\s*([-*]|\d+\.)\s+(.+)/);
      const quote = line.match(/^>\s?(.+)/);
      if (heading) {
        closeList();
        const level = Math.min(heading[1].length + headingOffset, 6);
        html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
        if (heading[2].trim() === 'Fontes fornecidas') {
          let next = index + 1;
          while (next < lines.length && !lines[next].trim()) next++;
          if (/^\s*[-*]\s+\[F\d+\]\s/.test(lines[next] || '')) {
            html.push(`<p>${escapeHtml(sourceLegend)}</p>`);
          }
        }
      } else if (item) {
        const type = item[1].endsWith('.') ? 'ol' : 'ul';
        if (list !== type) { closeList(); html.push(`<${type}>`); list = type; }
        html.push(`<li>${inlineMarkdown(item[2])}</li>`);
      } else {
        closeList();
        if (quote) html.push(`<blockquote>${inlineMarkdown(quote[1])}</blockquote>`);
        else if (line.trim()) html.push(`<p>${inlineMarkdown(line)}</p>`);
      }
    }
  }
  closeList();
  if (code) html.push('</code></pre>');
  return html.join('\n');
}

function documentPage(doc, pillar) {
  const title = escapeHtml(doc.title);
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | CodeLore AI</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/style.css"></head>
<body><header class="topbar"><div class="reader-toolbar"><a class="brand" href="/#documentos"><img src="/favicon.svg" width="44" height="38" alt=""><span>CodeLore AI<small>Voltar à documentação</small></span></a><a class="button secondary" href="/#documentos?editar=${encodeURIComponent(doc.id)}">Editar documento</a></div></header>
<main class="reader"><article><header><p class="reader-pillar">${escapeHtml(pillar)}</p><h1>${title}</h1></header>
<div class="reader-content">${markdownToHtml(doc.content.replace(/^#\s+.+(?:\r?\n|$)/m, ''), 0)}</div></article></main></body></html>`;
}

function exportPortal(docs, pillars, exportRoot) {
  if (!docs.length) throw new Error('Crie ao menos um documento antes de gerar o portal.');
  const sections = Object.entries(pillars).map(([id, name]) => {
    const items = docs.filter(doc => doc.pillar === id);
    const articles = items.map(doc => `<article><h3>${escapeHtml(doc.title)}</h3><div class="document">${markdownToHtml(doc.content.replace(/^#\s+.+(?:\r?\n|$)/, ''))}</div></article>`).join('\n');
    return `<section><h2>${escapeHtml(name)}</h2>${articles || '<p class="empty">Nenhum documento neste pilar.</p>'}</section>`;
  }).join('\n');
  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CodeLore AI | Portal de documentação</title><link rel="icon" href="favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="style.css"></head>
<body><header><div class="portal-brand"><img src="favicon.svg" width="44" height="38" alt=""><div><strong>CodeLore AI</strong><span>Portal de documentação</span></div></div></header>
<main><h1>Conhecimento do time</h1><p>Documentação exportada para revisão.</p>
<label for="search">Filtrar documentos</label><input id="search" type="search" placeholder="Digite para filtrar">
<div id="documents">${sections}</div><p id="no-results" hidden>Nenhum documento encontrado.</p></main>
<footer>Revise o conteúdo e a visibilidade antes de publicar.</footer><script src="search.js"></script></body></html>`;
  const css = `:root{font-family:"Segoe UI",Arial,sans-serif;color:#0b2d49;background:#eef4f7}*{box-sizing:border-box}body{margin:0;line-height:1.55}header{background:#0b2d49;color:#fff;padding:16px 22px;border-bottom:3px solid #08bdd9}.portal-brand,main,footer{max-width:920px;margin:auto}.portal-brand{display:flex;gap:10px;align-items:center}.portal-brand img{object-fit:contain;padding:4px;border-radius:4px;background:#fff}header span{display:block;color:#c9dce6;font-size:13px}main{padding:36px 22px}h1{font-size:clamp(24px,5vw,36px);margin:0}h2{border-left:4px solid #08bdd9;padding-left:12px;margin-top:36px}h3{margin-top:0}label{display:block;font-weight:600;margin:24px 0 6px}input{width:100%;padding:12px;border:1px solid #8299a9;border-radius:4px}article{background:#fff;border:1px solid #cfdee6;border-radius:6px;padding:clamp(14px,4vw,32px);margin:14px 0;overflow-wrap:anywhere}.document{max-width:72ch}pre{overflow:auto;background:#0b2d49;color:#e3f6fa;border-left:3px solid #08bdd9;padding:16px}footer{padding:20px 22px;color:#506778}.empty{color:#506778}[hidden]{display:none!important}:focus-visible{outline:3px solid #00677c;outline-offset:3px}`;
  const js = `'use strict';\nconst search = document.querySelector('#search');\nsearch.addEventListener('input', () => {\n  const query = search.value.toLocaleLowerCase('pt-BR').trim();\n  let count = 0;\n  document.querySelectorAll('section').forEach(section => {\n    let visible = 0;\n    section.querySelectorAll('article').forEach(article => {\n      article.hidden = !article.textContent.toLocaleLowerCase('pt-BR').includes(query);\n      if (!article.hidden) { visible++; count++; }\n    });\n    section.hidden = Boolean(query) && visible === 0;\n  });\n  document.querySelector('#no-results').hidden = !query || count > 0;\n});\n`;
  fs.mkdirSync(exportRoot, { recursive: true });
  const dir = path.join(exportRoot, crypto.randomUUID());
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'index.html'), html, { encoding: 'utf8', flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'style.css'), css, { encoding: 'utf8', flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'search.js'), js, { encoding: 'utf8', flag: 'wx' });
  fs.copyFileSync(path.join(__dirname, 'public', 'favicon.svg'), path.join(dir, 'favicon.svg'), fs.constants.COPYFILE_EXCL);
  return { directory: dir, count: docs.length };
}

module.exports = { escapeHtml, markdownToHtml, documentPage, exportPortal, sourceLegend };
