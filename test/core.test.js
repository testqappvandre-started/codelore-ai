'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createServer, scanRepository, inspectDrift, searchDocuments, saveDocument } = require('../server');

test('salvamento protege edições externas e valida o documento', () => {
  const saved = saveDocument({ pillar: 'onboarding', content: '# Setup\n\nConteúdo inicial' });
  const file = path.join(__dirname, '..', 'data', 'docs', ...saved.id.split('/'));
  try {
    fs.writeFileSync(file, '# Setup\n\nEdição externa', 'utf8');
    assert.throws(() => saveDocument({ id: saved.id, content: '# Setup\n\nMinha edição', revision: saved.revision }), /alterado/);
    assert.match(fs.readFileSync(file, 'utf8'), /Edição externa/);
    assert.throws(() => saveDocument({ pillar: 'onboarding', content: 'Sem título' }), /título/);
    assert.throws(() => saveDocument({ id: '../fora.md', content: '# Título' }), /inválido/);
  } finally {
    fs.unlinkSync(file);
  }
});

test('busca cita arquivo e seção sem inventar resultados', () => {
  const docs = [{ id: 'onboarding/example.md', title: 'Ambiente', content: '# Ambiente\n\n## Instalação\nExecute o comando de instalação.\n' }];
  const result = searchDocuments('comando instalação', docs);
  assert.equal(result.length, 1);
  assert.equal(result[0].section, 'Instalação');
  assert.equal(result[0].id, docs[0].id);
  assert.deepEqual(searchDocuments('assunto ausente', docs), []);
});

test('análise ignora diretórios ocultos e drift sinaliza código sem docs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-test-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    fs.writeFileSync(path.join(dir, 'server.js'), 'const x = 1;');
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'node_modules', 'ignore.js'), '');
    fs.writeFileSync(path.join(dir, '.secret'), 'secret');
    const scan = scanRepository(dir);
    assert.equal(scan.files, 1);
    assert.equal(scan.counts['.js'], 1);
    assert.equal(inspectDrift(dir).warning, true);
    fs.mkdirSync(path.join(dir, 'docs'));
    fs.writeFileSync(path.join(dir, 'docs', 'guide.md'), '# Guide');
    assert.equal(inspectDrift(dir).warning, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('API local recusa escrita de outra origem', async () => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/api/docs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://example.com' },
      body: JSON.stringify({ pillar: 'onboarding', content: '# Exemplo' })
    });

    assert.equal(response.status, 403);
    assert.equal((await fetch(`${base}/api/docs`)).status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('documento salvo abre em uma página HTML de leitura com Markdown formatado', async () => {
  const saved = saveDocument({ pillar: 'arquitetura', content: '# Guia & revisão\n\n## Primeiros passos\n\n1. Execute `npm start`.\n2. Revise **as fontes**.\n\n<script>alert(1)</script>' });
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/leitura?id=${encodeURIComponent(saved.id)}`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const body = await response.text();
    assert.match(body, /<h1>Guia &amp; revisão<\/h1>/);
    assert.match(body, /<ol>[\s\S]*<code>npm start<\/code>[\s\S]*<strong>as fontes<\/strong>[\s\S]*<\/ol>/);
    assert.match(body, /&lt;script&gt;/);
    assert.doesNotMatch(body, /<script>alert/);
    assert.match(body, /#documentos\?editar=/);
    assert.equal((await fetch(`${url.split('?')[0]}?id=..%2Ffora.md`)).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.unlinkSync(path.join(__dirname, '..', 'data', 'docs', ...saved.id.split('/')));
  }
});
