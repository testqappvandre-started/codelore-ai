'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.CODELORE_ENTERPRISE_HOST = 'github.example.test';
const { createServer } = require('../server');
const { draftWithLocalModel } = require('../assistant');
const { parseRepository, readRepository } = require('../public-repository');
const { createAnalysisManager } = require('../analysis-jobs');

function fakeFetch(handler) {
  return async (url, options) => {
    assert.equal(options.redirect, 'error');
    const body = handler(url);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body));
  };
}

test('aceita somente URLs principais HTTPS dos serviços permitidos', () => {
  assert.deepEqual(parseRepository('https://gitlab.com/grupo/subgrupo/projeto.git'), { host: 'gitlab.com', project: 'grupo/subgrupo/projeto' });
  assert.deepEqual(parseRepository('https://github.example.test/empresa/projeto'), { host: 'github.example.test', project: 'empresa/projeto' });
  for (const url of ['http://github.com/a/b', 'https://github.com.evil.test/a/b', 'https://github.example.test.evil.test/a/b', 'https://user:pw@github.com/a/b', 'https://github.com/a/b/tree/main', 'https://gitlab.com/a/b?token=x', 'https://127.0.0.1/a/b']) {
    assert.throws(() => parseRepository(url));
  }
});

test('lê somente arquivos públicos selecionados no GitHub', async () => {
  const hash = 'a'.repeat(40);
  const calls = [];
  const fetcher = fakeFetch(url => {
    calls.push(url);
    if (url.endsWith('/repos/acme/demo')) return { private: false, default_branch: 'main' };
    if (url.includes('/git/trees/')) return { truncated: false, tree: [
      { type: 'blob', mode: '100644', path: '.env', sha: hash, size: 10 },
      { type: 'blob', mode: '120000', path: 'link.md', sha: hash, size: 10 },
      { type: 'blob', mode: '100644', path: 'README.md', sha: hash, size: 10 }
    ] };
    if (url.includes('/git/blobs/')) return { encoding: 'base64', content: Buffer.from('Projeto de exemplo').toString('base64') };
    throw new Error('URL inesperada');
  });

  const result = await readRepository('https://github.com/acme/demo', fetcher);
  assert.deepEqual(result.selected, ['github.com/acme/demo/README.md']);
  assert.equal(result.sources[0].text, 'Projeto de exemplo');
  assert.equal(calls.length, 3);
  await assert.rejects(readRepository('https://github.com/acme/private', fakeFetch(() => ({ private: true, default_branch: 'main' }))), /públicos/);
});

test('leitura detalhada aplica limites de arquivo e bytes e informa cobertura parcial', async () => {
  const hash = 'a'.repeat(40);
  const fetcher = fakeFetch(url => {
    if (url.endsWith('/repos/acme/demo')) return { private: false, default_branch: 'main' };
    if (url.includes('/git/trees/')) return { truncated: true, tree: [
      { type: 'blob', mode: '100644', path: 'README.md', sha: hash, size: 10 },
      { type: 'blob', mode: '100644', path: 'grande.js', sha: hash, size: 300000 },
      { type: 'blob', mode: '100644', path: 'outro.js', sha: hash, size: 10 }
    ] };
    if (url.includes('/git/blobs/')) return { encoding: 'base64', content: Buffer.from('0123456789').toString('base64') };
    throw new Error('URL inesperada');
  });
  const result = await readRepository('https://github.com/acme/demo', fetcher, undefined, { detailed: true, maxBytes: 10 });
  assert.equal(result.sources.length, 1);
  assert.equal(result.coverage.bytes, 10);
  assert.equal(result.coverage.treeLimited, true);
  assert.ok(result.coverage.skipped.some(item => item.reason === 'acima do limite por arquivo'));
  assert.ok(result.coverage.skipped.some(item => item.reason === 'limite total de bytes'));
});

test('lê repositório público do GitLab e ignora arquivos grandes', async () => {
  const fetcher = fakeFetch(url => {
    if (url.endsWith('/projects/grupo%2Fprojeto')) return { visibility: 'public', default_branch: 'main' };
    if (url.includes('/repository/tree?')) return [
      { type: 'blob', mode: '100644', path: 'README.md' },
      { type: 'blob', mode: '100644', path: 'src/main.js' }
    ];
    if (url.includes('README.md/raw')) return 'x'.repeat(8001);
    if (url.includes('src%2Fmain.js/raw')) return 'console.log("demo");';
    throw new Error('URL inesperada');
  });
  const result = await readRepository('https://gitlab.com/grupo/projeto', fetcher);
  assert.deepEqual(result.selected, ['gitlab.com/grupo/projeto/src/main.js']);
  assert.equal(result.limited, true);
  await assert.rejects(readRepository('https://gitlab.com/grupo/privado', fakeFetch(() => ({ visibility: 'private', default_branch: 'main' }))), /públicos/);
});

test('usa credencial somente no Enterprise e respeita a visibilidade', async () => {
  const hash = 'c'.repeat(40);
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push(url);
    assert.ok(url.startsWith('https://github.example.test/api/v3/repos/'));
    assert.equal(options.headers.Authorization, 'Basic teste');
    assert.equal(options.redirect, 'error');
    let data;
    if (url.endsWith('/empresa/projeto')) data = { visibility: 'internal', private: true, default_branch: 'main' };
    else if (url.includes('/git/trees/')) data = { tree: [{ type: 'blob', mode: '100644', path: 'README.md', sha: hash, size: 12 }] };
    else if (url.includes('/git/blobs/')) data = { encoding: 'base64', content: Buffer.from('Fonte sintética').toString('base64') };
    else throw new Error('URL inesperada');
    return new Response(JSON.stringify(data));
  };
  const result = await readRepository('https://github.example.test/empresa/projeto', fetcher, async () => 'Basic teste');
  assert.deepEqual(result.selected, ['github.example.test/empresa/projeto/README.md']);
  assert.equal(calls.length, 3);
  await assert.rejects(readRepository('https://github.example.test/empresa/privado', fakeFetch(() => ({ visibility: 'private', private: true })), async () => 'Basic teste'), /públicos/);
  const publicFetcher = async (url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    return new Response(JSON.stringify({ private: true }));
  };
  await assert.rejects(readRepository('https://github.com/acme/privado', publicFetcher, () => { throw new Error('Não deve ler credenciais'); }), /públicos/);
});

test('API gera rascunho com os arquivos públicos identificados e modelo local', async () => {
  const hash = 'b'.repeat(40);
  let lateEvidence = '';
  const originalFetch = global.fetch;
  const previous = { ...process.env };
  const provider = fakeFetch(url => {
    if (url.endsWith('/repos/acme/demo')) return { private: false, default_branch: 'main' };
    if (url.includes('/git/trees/')) return { tree: [{ type: 'blob', mode: '100644', path: 'README.md', sha: hash, size: 12 }] };
    if (url.includes('/git/blobs/')) return { encoding: 'base64', content: Buffer.from(`Fonte pública\n${'dados '.repeat(600)}\nFim do arquivo${lateEvidence}`).toString('base64') };
    throw new Error('URL inesperada');
  });

  global.fetch = (url, options) => String(url).startsWith('https://api.github.com/') ? provider(url, options) : originalFetch(url, options);
  let modelRequest;
  let reviewContent;
  let finishReason = 'stop';
  let modelContent = JSON.stringify({ facts: [{ section: 'purpose', text: 'Projeto de exemplo', source: 'F1' }], gaps: ['Confirmar a instalação'] });
  const model = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    modelRequest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ done_reason: finishReason, message: { content: modelRequest.messages.length === 3 ? reviewContent : modelContent } }));
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  process.env.CODELORE_AI_ENABLED = '1';
  process.env.CODELORE_AI_UNISOLATED_ACKNOWLEDGED = '1';
  process.env.CODELORE_OLLAMA_PORT = String(model.address().port);
  const app = createServer();
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const analyze = () => fetch(`${base}/api/ai/repository`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ model: 'gemma3:4b', url: 'https://github.com/acme/demo' })
    });
    const response = await analyze();
    const draft = await response.json();
    assert.equal(response.status, 200, draft.error);
    assert.equal(modelRequest.format.type, 'object');
    assert.match(modelRequest.messages[0].content, /Uma sigla não prova a finalidade/);
    assert.match(modelRequest.messages[0].content, /conecte informações complementares/);
    assert.match(modelRequest.messages[1].content, /Fonte pública/);
    assert.doesNotMatch(modelRequest.messages[1].content, /Fim do arquivo/);
    assert.match(draft.content, /^# demo\n/);
    assert.match(draft.content, /Projeto de exemplo \[F1\]/);
    assert.match(draft.content, /github\.com\/acme\/demo\/README\.md/);
    assert.deepEqual(draft.selected, ['github.com/acme/demo/README.md']);
    assert.equal(draft.limited, true);
    assert.ok(Number.isInteger(draft.durationMs));
    modelContent = JSON.stringify({ facts: [], gaps: ['Confirmar o propósito'] });
    const noFacts = await analyze();
    assert.equal(noFacts.status, 200);
    assert.match((await noFacts.json()).content, /Nenhuma evidência clara/);
    modelContent = JSON.stringify({ facts: [{ section: 'configuration', text: 'PIE é mencionado [F1]', source: 'F1' }], gaps: [] });
    const configuration = await (await analyze()).json();
    assert.match(configuration.content, /## Configuração e ambientes\n\n- PIE é mencionado \[F1\]/);
    assert.doesNotMatch(configuration.content, /## Pontos a validar|\[F1\] \[F1\]/);
    lateEvidence = '\nAmbientes configurados no arquivo: PIE e STG.';
    modelContent = JSON.stringify({ facts: [], gaps: ['Quais nomes de ambientes aparecem na configuração?', 'Confirmar quem mantém o projeto'] });
    const reviewFact = { section: 'configuration', text: 'PIE e STG aparecem na configuração', source: 'F2',
      quote: 'Ambientes configurados no arquivo: PIE e STG.' };
    reviewContent = JSON.stringify({ facts: [reviewFact], gaps: [] });
    const reviewed = await (await analyze()).json();
    assert.match(reviewed.content, /PIE e STG aparecem na configuração \[F2\]/);
    assert.match(reviewed.content, /\[F2\].*README\.md \(linhas 3–4, trecho parcial\)/);
    assert.doesNotMatch(reviewed.content, /Quais nomes de ambientes/);
    assert.match(reviewed.content, /Confirmar quem mantém o projeto/);
    reviewContent = JSON.stringify({ facts: [{ ...reviewFact, quote: 'São os únicos ambientes de teste.' }], gaps: [] });
    const unsupported = await (await analyze()).json();
    assert.match(unsupported.content, /Quais nomes de ambientes/);
    assert.match(unsupported.content, /Revisão adicional descartada/);
    assert.doesNotMatch(unsupported.content, /PIE e STG aparecem na configuração/);
    modelContent = JSON.stringify({ facts: [{ section: 'purpose', text: 'Sem evidência', source: 'F9' }], gaps: [] });
    const invalid = await analyze();
    assert.equal(invalid.status, 502);
    assert.match((await invalid.json()).error, /referência inválida/);
    finishReason = 'length';
    const truncated = await analyze();
    assert.equal(truncated.status, 502);
    assert.match((await truncated.json()).error, /limite de geração/);
  } finally {
    await new Promise(resolve => app.close(resolve));
    await new Promise(resolve => model.close(resolve));
    global.fetch = originalFetch;
    for (const name of ['CODELORE_AI_ENABLED', 'CODELORE_AI_UNISOLATED_ACKNOWLEDGED', 'CODELORE_OLLAMA_PORT']) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test('falha de conexão com Ollama orienta a reiniciar a aplicação', async () => {
  const previous = { ...process.env };
  const model = http.createServer(req => req.socket.destroy());
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  process.env.CODELORE_AI_ENABLED = '1';
  process.env.CODELORE_AI_UNISOLATED_ACKNOWLEDGED = '1';
  process.env.CODELORE_OLLAMA_PORT = String(model.address().port);
  try {
    await assert.rejects(draftWithLocalModel({ model: 'gemma3:4b', sourceName: 'teste', source: 'texto' }), /Reinicie a aplicação/);
  } finally {
    await new Promise(resolve => model.close(resolve));
    for (const name of ['CODELORE_AI_ENABLED', 'CODELORE_AI_UNISOLATED_ACKNOWLEDGED', 'CODELORE_OLLAMA_PORT']) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test('API detalhada organiza evidências de arquivos distintos no mesmo assunto e preserva fontes', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-api-'));
  const originalFetch = global.fetch;
  const previous = { ...process.env };
  const files = [
    { type: 'blob', mode: '100644', path: 'README.md', sha: 'd'.repeat(40), size: 20 },
    { type: 'blob', mode: '100644', path: 'config/environments.js', sha: 'e'.repeat(40), size: 20 },
    { type: 'blob', mode: '100644', path: 'docs/deploy.md', sha: 'f'.repeat(40), size: 20 }
  ];
  const texts = ['Ambiente PIE é mencionado', 'Ambiente STG é configurado', 'Ambiente PIE é mencionado'];
  const provider = fakeFetch(url => {
    if (url.endsWith('/repos/acme/demo')) return { private: false, default_branch: 'main' };
    if (url.includes('/git/trees/')) return { tree: files };
    const index = files.findIndex(file => url.endsWith(`/git/blobs/${file.sha}`));
    if (index !== -1) return { encoding: 'base64', content: Buffer.from(texts[index]).toString('base64') };
    throw new Error('URL inesperada');
  });
  global.fetch = (url, options) => String(url).startsWith('https://api.github.com/') ? provider(url, options) : originalFetch(url, options);
  const received = [];
  const model = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks));
    received.push(request);
    const [{ id, excerpt }] = JSON.parse(request.messages[1].content);
    res.end(JSON.stringify({ done_reason: 'stop', prompt_eval_count: 600, message: {
      content: JSON.stringify({ facts: [{ section: 'configuration', text: excerpt, source: id }] })
    } }));
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  process.env.CODELORE_AI_ENABLED = '1';
  process.env.CODELORE_AI_UNISOLATED_ACKNOWLEDGED = '1';
  process.env.CODELORE_OLLAMA_PORT = String(model.address().port);
  const app = createServer({ analysisManager: createAnalysisManager({ directory }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const response = await fetch(`${base}/api/analyses`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ model: 'gemma3:4b', url: 'https://github.com/acme/demo', budget: 200000 })
    });
    assert.equal(response.status, 202);
    const { id } = await response.json();
    let status;
    for (let i = 0; i < 100; i++) {
      status = await (await fetch(`${base}/api/analyses/${id}`)).json();
      if (['completed', 'failed'].includes(status.status)) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(status.status, 'completed', status.error);
    assert.equal(status.promptTokens, 1800);
    assert.equal(status.completed, 3);
    assert.equal(received.length, 3);
    assert.ok(received.every(request => !Object.hasOwn(request.format.properties, 'gaps')));
    assert.ok(received.every(request => JSON.parse(request.messages[1].content).length === 2));
    const document = await (await fetch(`${base}/api/analyses/${id}/documents/0`)).json();
    assert.match(document.content, /## Configuração e ambientes\n\n- Ambiente PIE é mencionado \[F1\]\n- Ambiente STG é configurado \[F3\]/);
    assert.equal(document.content.match(/PIE é mencionado/g).length, 1);
    assert.doesNotMatch(document.content, /Pontos a validar|## Trecho/);
    assert.match(document.content, /\[F1\] github\.com\/acme\/demo\/README\.md \(linhas 1–1\)/);
    assert.match(document.content, /\[F3\] github\.com\/acme\/demo\/config\/environments\.js \(linhas 1–1\)/);
    const persisted = createAnalysisManager({ directory }).status(id);
    assert.equal(persisted.status, 'completed');
    assert.equal(persisted.promptTokens, 1800);
    const invalidOrigin = await fetch(`${base}/api/analyses/${id}/pause`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://example.test' }, body: '{}'
    });
    assert.equal(invalidOrigin.status, 403);
  } finally {
    await new Promise(resolve => app.close(resolve));
    await new Promise(resolve => model.close(resolve));
    global.fetch = originalFetch;
    for (const name of ['CODELORE_AI_ENABLED', 'CODELORE_AI_UNISOLATED_ACKNOWLEDGED', 'CODELORE_OLLAMA_PORT']) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
