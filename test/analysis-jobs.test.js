'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAnalysisManager, splitSources } = require('../analysis-jobs');

async function waitFor(manager, id, statuses) {
  for (let i = 0; i < 500; i++) {
    const state = manager.status(id);
    if (statuses.includes(state.status)) return state;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('A análise não concluiu no prazo do teste.');
}

test('divide o arquivo inteiro sem perder caracteres ou quebrar pares Unicode', () => {
  const text = `${'a'.repeat(1399)}😀\n${'b'.repeat(2800)}\nfim`;
  const chunks = splitSources([{ name: 'arquivo.js', text }]);
  assert.equal(chunks.map(chunk => chunk.text).join(''), text);
  assert.ok(chunks.every(chunk => !/[\uD800-\uDBFF]$/.test(chunk.text)));
  assert.match(chunks.at(-1).note, /linhas 2–3/);
});

test('respeita orçamento de 500 mil tokens, registra cobertura e mantém os trechos para revisão', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-analysis-'));
  let calls = 0;
  const manager = createAnalysisManager({
    directory,
    read: async () => ({
      project: 'demo', sources: [{ name: 'demo/code.js', text: 'a'.repeat(1400 * 130) }],
      selected: ['demo/code.js'], limited: false,
      coverage: { listed: 1, eligible: 1, skipped: [], treeLimited: false, unlisted: 0 }
    }),
    exclusive: (_, work) => Promise.resolve().then(work),
    context: () => 4096,
    generate: async (_, chunks) => {
      calls++;
      return { facts: ['A', 'B'].map(label => ({
        section: 'architecture', text: `Fato ${label} ${calls}: ${'x'.repeat(450)}`, source: chunks[0].id
      })), promptTokens: 4096 };
    }
  });
  try {
    const created = manager.create({ url: 'https://github.com/acme/demo', model: 'local', budget: 500000 });
    const done = await waitFor(manager, created.id, ['completed', 'failed']);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(done.promptTokens, 122 * 4096);
    assert.ok(done.promptTokens > 200000 && done.promptTokens <= 500000);
    assert.equal(calls, 122);
    assert.equal(done.total, 130);
    assert.equal(done.limited, true);
    assert.match(done.error, /não processados/);
    assert.equal(done.documentCount, 2);
    const parts = [0, 1].map(index => manager.document(created.id, index).content);
    assert.ok(parts.every(content => content.length <= 70000 && content.includes('## Estrutura e funcionamento')));
    assert.match(parts[0], /- \[F1\] demo\/code\.js \(linhas/);
    assert.match(parts[1], /Fato B 122: x+ \[F122\]/);
    assert.match(parts[1], /- \[F122\] demo\/code\.js \(linhas/);
    assert.equal(manager.list()[0].id, created.id);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('retoma checkpoint persistido após falha, sem repetir o trecho concluído', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-analysis-'));
  let calls = 0;
  const config = {
    directory,
    read: async () => ({
      project: 'demo', sources: [{ name: 'demo/file', text: 'a'.repeat(2800) }],
      selected: ['demo/file'], limited: false,
      coverage: { listed: 1, eligible: 1, skipped: [], treeLimited: false, unlisted: 0 }
    }),
    exclusive: (_, work) => Promise.resolve().then(work),
    context: () => 4096,
    generate: async (_, chunks) => {
      calls++;
      if (calls === 2) throw new Error('Falha simulada');
      return { facts: [{ section: 'purpose', text: `Fato do trecho ${calls}`, source: chunks[0].id }], promptTokens: 1000 };
    }
  };
  try {
    let manager = createAnalysisManager(config);
    const created = manager.create({ url: 'https://github.com/acme/demo', model: 'local', budget: 50000 });
    const failed = await waitFor(manager, created.id, ['failed']);
    assert.equal(failed.completed, 1);
    const checkpointPath = path.join(directory, `${created.id}.json`);
    const checkpoint = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
    checkpoint.status = 'processing';
    checkpoint.outputs[0] = '# demo\n\nAchado da versão anterior [F1]';
    fs.writeFileSync(checkpointPath, JSON.stringify(checkpoint));
    manager = createAnalysisManager(config);
    assert.equal(manager.status(created.id).status, 'interrupted');
    manager.resume(created.id);
    const done = await waitFor(manager, created.id, ['completed']);
    assert.equal(done.completed, 2);
    assert.equal(done.promptTokens, 2000);
    assert.equal(calls, 3);
    assert.match(manager.document(created.id, 0).content, /Achado da versão anterior \[F1\]/);
    assert.match(manager.document(created.id, 1).content, /Fato do trecho 3 \[F2\]/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('pausa durante uma chamada e retoma sem repetir o trecho salvo', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-analysis-'));
  let release;
  let started;
  const inFlight = new Promise(resolve => { started = resolve; });
  let calls = 0;
  const config = {
    directory,
    read: async () => ({ project: 'demo', sources: [{ name: 'file.js', text: 'a'.repeat(2800) }], selected: ['file.js'] }),
    exclusive: (_, work) => Promise.resolve().then(work),
    context: () => 4096,
    generate: async (_, chunks) => {
      calls++;
      if (calls === 1) {
        started();
        await new Promise(resolve => { release = resolve; });
      }
      return { facts: [{ section: 'purpose', text: `Fato do trecho ${calls}`, source: chunks[0].id }], promptTokens: 1000 };
    }
  };
  try {
    const manager = createAnalysisManager(config);
    const { id } = manager.create({ url: 'https://github.com/acme/demo', model: 'local', budget: 50000 });
    await inFlight;
    assert.equal(manager.pause(id).status, 'stopping');
    release();
    const paused = await waitFor(manager, id, ['interrupted']);
    assert.equal(paused.completed, 1);
    const reopened = createAnalysisManager(config);
    reopened.resume(id);
    const done = await waitFor(reopened, id, ['completed', 'failed']);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(done.completed, 2);
    assert.equal(calls, 2);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('retoma a leitura quando a pausa ocorre antes do checkpoint inicial', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-analysis-'));
  let started;
  let release;
  let reads = 0;
  const inFlight = new Promise(resolve => { started = resolve; });
  const config = {
    directory,
    read: async (_, __, ___, options) => {
      reads++;
      if (reads === 1) {
        started();
        await new Promise(resolve => { release = resolve; });
        if (options.shouldStop()) throw Object.assign(new Error('Leitura pausada'), { code: 'ANALYSIS_PAUSED' });
      }
      return { project: 'demo', sources: [{ name: 'file.js', text: 'conteúdo' }], selected: ['file.js'] };
    },
    exclusive: (_, work) => Promise.resolve().then(work),
    context: () => 4096,
    generate: async () => ({ facts: [], promptTokens: 1000 })
  };
  try {
    const manager = createAnalysisManager(config);
    const { id } = manager.create({ url: 'https://github.com/acme/demo', model: 'local', budget: 50000 });
    await inFlight;
    manager.pause(id);
    release();
    await waitFor(manager, id, ['interrupted']);
    const reopened = createAnalysisManager(config);
    reopened.resume(id);
    const done = await waitFor(reopened, id, ['completed', 'failed']);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(reads, 2);
    assert.equal(done.completed, 1);
    assert.match(reopened.document(id, 0).content, /Nenhuma evidência relevante foi extraída/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
