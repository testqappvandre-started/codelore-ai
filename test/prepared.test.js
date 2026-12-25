'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Readable } = require('node:stream');
const { once } = require('node:events');
const { execFileSync, spawnSync } = require('node:child_process');
const { createServer } = require('../server');
const { draftWithLocalModel } = require('../assistant');
const { exportPortal, markdownToHtml, sourceLegend } = require('../portal');
const { prepareSources, receiveAttachments, readAttachmentChunks } = require('../ingest');

test('junta texto, imagem e transcrição com identificação das fontes', async () => {
  const attach = (name, bytes) => ({ name, base64: Buffer.from(bytes).toString('base64') });
  const inputs = [
    attach('guia.md', 'Instrução de configuração'),
    attach('tela.png', Buffer.from('89504e470d0a1a0a', 'hex')),
    attach('fluxo.mp4', 'mídia sintética')
  ];
  const sources = await prepareSources('Contexto', 'Nota', inputs, async (ext, bytes) => {
    if (ext === '.png') return { image: bytes.toString('base64') };
    assert.equal(ext, '.mp4');
    assert.equal(bytes.toString(), 'mídia sintética');
    return { text: 'Transcrição', note: 'Cenas não foram interpretadas visualmente.' };
  });
  assert.deepEqual(sources.map(({ id, name }) => [id, name]), [
    ['F1', 'Contexto'], ['F2', 'guia.md'], ['F3', 'tela.png'], ['F4', 'fluxo.mp4']
  ]);
  assert.equal(sources[1].text, 'Instrução de configuração');
  assert.equal(sources[2].image, inputs[1].base64);
  assert.equal(sources[3].text, 'Transcrição');
  assert.match(sources[3].note, /não foram interpretadas visualmente/);
});

test('rejeita formatos, dados inválidos e texto extraído acima do limite', async () => {
  await assert.rejects(prepareSources('', '', [{ name: 'tela.png', base64: 'YQ==' }]), /assinatura/);
  await assert.rejects(prepareSources('', '', [{ name: 'guia.txt', base64: 'YQ!!' }]), /inválido/);
  await assert.rejects(prepareSources('', '', [{ name: 'site.html', base64: 'YQ==' }]), /não suportado/);
  await assert.rejects(prepareSources('', '', [{ name: 'guia.pdf', base64: 'YQ==' }], async () => ({ text: 'a'.repeat(40001) })), /ultrapassam/);
});

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { windowsHide: true }).status === 0;

test('amostra quadros ao longo de todo MOV, inclui WebP e rejeita vídeo corrompido', { skip: !ffmpegAvailable }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-media-test-'));
  const create = (name, outputArgs) => {
    const input = path.join(root, name);
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=2', ...outputArgs, input], { windowsHide: true });
    return input;
  };
  const read = async (input, name) => {
    const chunks = [];
    for await (const part of readAttachmentChunks({ input, name, ext: path.extname(name).toLowerCase() }, root)) chunks.push(part);
    return chunks;
  };
  try {
    const movie = create('tela.mov', ['-t', '25', '-c:v', 'mpeg4', '-r', '1', '-an']);
    const webp = create('tela.webp', ['-frames:v', '1', '-c:v', 'libwebp']);
    const frames = [];
    for await (const part of readAttachmentChunks({ input: movie, name: 'tela.MOV', ext: '.mov' }, root)) frames.push(part);
    assert.ok(frames.length > 1);
    assert.ok(frames.every(part => part.images.length <= 3));
    const times = frames.flatMap(part => part.text.match(/\d{2}:\d{2}:\d{2}/g));
    assert.ok(times.length >= 10 && times.length <= 12, `${times.length} frames`);
    assert.equal(times[0], '00:00:00');
    assert.ok(times.at(-1) >= '00:00:20', `last frame at ${times.at(-1)}`);
    assert.match(frames[0].note, /ao longo de todo o vídeo/);
    for (const [input, name] of [[webp, 'tela.webp']]) {
      const [frame, ...rest] = await read(input, name);
      assert.equal(rest.length, 0);
      assert.equal(Buffer.from(frame.image, 'base64').toString('hex', 0, 3), 'ffd8ff');
    }
    const corrupt = path.join(root, 'corrompido.mov');
    fs.writeFileSync(corrupt, 'Não é um vídeo');
    await assert.rejects(read(corrupt, 'corrompido.mov'), /Não foi possível ler corrompido\.mov/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('grava cinco anexos de exatamente 200 MB sem exigir um buffer integral', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-upload-test-'));
  const size = 200_000_000;
  const header = Buffer.from(JSON.stringify({ files: Array.from({ length: 5 }, (_, i) => ({ name: `${i}.mp4`, size })) }) + '\n');
  async function* payload() {
    yield header.subarray(0, 10);
    yield header.subarray(10);
    const block = Buffer.alloc(1_000_000);
    for (let i = 0; i < 1000; i++) yield block;
  }
  try {
    const { files } = await receiveAttachments(Readable.from(payload()), root);
    assert.equal(files.length, 5);
    for (const { input } of files) assert.equal(fs.statSync(input).size, size);
    const request = (files, body = '') => Readable.from([Buffer.from(JSON.stringify({ files }) + '\n' + body)]);
    await assert.rejects(receiveAttachments(request([{ name: 'grande.mp4', size: size + 1 }]), root), { status: 413 });
    await assert.rejects(receiveAttachments(request(Array(6).fill({ name: 'teste.md', size: 1 })), root), /cinco arquivos/);
    await assert.rejects(receiveAttachments(request([{ name: 'truncado.txt', size: 2 }], 'x'), root), /incompleto/);
    await assert.rejects(receiveAttachments(request([], 'x'), root), /tamanho declarado/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('API de anexos entrega um documento único sem repetir os resumos individuais', async t => {
  const received = [];
  const ollama = http.createServer(async (req, res) => {
    const body = [];
    for await (const bytes of req) body.push(bytes);
    const request = JSON.parse(Buffer.concat(body));
    received.push(request);
    const final = request.options.num_predict === 1200;
    const content = final
      ? '# Guia de operação\n\n## Como executar\n\nExecute `npm start` [F1] e confira `/health` [F2].\n\n## Pontos a validar\n* Nenhum.'
      : '# Achados intermediários\n\nResumo interno de uma fonte';
    res.end(JSON.stringify({ prompt_eval_count: 100, done_reason: 'stop', message: { content } }));
  }).listen(0, '127.0.0.1');
  const app = createServer().listen(0, '127.0.0.1');
  t.after(async () => {
    await Promise.all([ollama, app].map(server => new Promise(resolve => server.close(resolve))));
  });
  await Promise.all([once(app, 'listening'), once(ollama, 'listening')]);
  const config = { CODELORE_AI_ENABLED: '1', CODELORE_AI_UNISOLATED_ACKNOWLEDGED: '1', CODELORE_OLLAMA_PORT: String(ollama.address().port) };
  for (const [name, value] of Object.entries(config)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const base = `http://127.0.0.1:${app.address().port}`;
  const formats = await (await fetch(`${base}/api/ai/formats`)).json();
  assert.ok(formats.images.includes('.webp') && formats.video.includes('.mov') && formats.audio.includes('.m4a'));
  const text = Buffer.from(`${'a'.repeat(2099)}ç${'b'.repeat(2200)}FIM`);
  const health = Buffer.from('Verifique /health');
  const metadata = { files: [{ name: 'guia.md', size: text.length }, { name: 'saude.txt', size: health.length }] };
  const analyze = origin => fetch(`${base}/api/ai/draft`, { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-CodeLore-Model': 'gemma3:4b', Origin: origin },
    body: new Blob([JSON.stringify(metadata), '\n', text, health]) });
  assert.equal((await analyze('http://example.test')).status, 403);
  const response = await analyze(base);
  const draft = await response.json();
  assert.equal(response.status, 200, draft.error);
  assert.deepEqual(draft.stats, [{ name: 'guia.md', chunks: 3 }, { name: 'saude.txt', chunks: 1 }]);
  assert.equal(draft.calls, 7);
  assert.equal(draft.promptTokens, 700);
  assert.match(draft.content, /Execute `npm start` \[F1\] e confira `\/health` \[F2\]/);
  assert.match(draft.content, /\[F1\] guia\.md/);
  assert.match(draft.content, /\[F2\] saude\.txt/);
  assert.doesNotMatch(draft.content, /## Pontos a validar|## Evidências por fonte|Resumo interno/);
  assert.ok(draft.content.includes(sourceLegend));
  assert.match(received[1].messages[1].content, /ç/);
  assert.ok(received.some(item => item.messages[1].content.endsWith('FIM')));
  assert.ok(received.slice(0, -1).every(item => item.options.num_ctx >= 4096 && item.options.num_predict === 512));
  assert.equal(received.at(-1).options.num_predict, 1200);
  const system = item => item.messages[0].content;
  assert.match(system(received[0]), /Omita repetições, saídas de rotina/);
  const merge = received.find(item => item.messages.length === 3);
  assert.match(system(merge), /preservando referências, exemplos úteis, pré-condições e divergências/);
  assert.match(system(received.at(-1)), /tutoriais.*passos numerados.*arquitetura.*componentes e fluxos/);
  assert.match(system(received.at(-1)), /sem afirmar que a informação não existe fora da amostra/);
  assert.match(received.at(-1).messages[1].content, /\[F1\] guia\.md/);
  assert.match(received.at(-1).messages[2].content, /\[F2\] saude\.txt/);
});

test('IA exige confirmação explícita antes de fazer requisições', () => {
  const enabled = process.env.CODELORE_AI_ENABLED;
  const isolated = process.env.CODELORE_LOCAL_ISOLATION_CONFIRMED;
  delete process.env.CODELORE_AI_ENABLED;
  delete process.env.CODELORE_LOCAL_ISOLATION_CONFIRMED;
  try {
    assert.throws(() => draftWithLocalModel({ model: 'local', sourceName: 'teste', source: 'texto' }), /desativada/);
  } finally {
    if (enabled === undefined) delete process.env.CODELORE_AI_ENABLED;
    else process.env.CODELORE_AI_ENABLED = enabled;
    if (isolated === undefined) delete process.env.CODELORE_LOCAL_ISOLATION_CONFIRMED;
    else process.env.CODELORE_LOCAL_ISOLATION_CONFIRMED = isolated;
  }
});

test('portal preserva conteúdo como texto e não executa HTML do documento', () => {
  const html = markdownToHtml('## Seção\n\n<script>alert(1)</script>\n\n- item');
  assert.match(html, /<h3>Seção<\/h3>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test('leitura explica citações existentes sem duplicar a legenda dos novos documentos', () => {
  const start = 'Detalhe [F1]\n\n## Fontes fornecidas\n\n';
  const sources = '- [F1] guia.md';
  for (const text of [start + sources, start + sourceLegend + '\n\n' + sources]) {
    const html = markdownToHtml(text);
    assert.equal(html.split(sourceLegend).length - 1, 1);
    assert.ok(html.indexOf(sourceLegend) < html.indexOf('<li>[F1] guia.md</li>'));
  }
  assert.ok(!markdownToHtml('## Fontes fornecidas\n\n- Manual interno').includes(sourceLegend));
});

test('exportação cria diretórios independentes e rejeita base vazia', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codelore-portal-'));
  try {
    assert.throws(() => exportPortal([], {}, root), /ao menos um documento/);
    const docs = [{ pillar: 'produto', title: 'Teste', content: '# Teste\n\nConteúdo' }];
    const first = exportPortal(docs, { produto: 'Produto' }, root);
    const second = exportPortal(docs, { produto: 'Produto' }, root);
    assert.notEqual(first.directory, second.directory);
    assert.match(fs.readFileSync(path.join(first.directory, 'index.html'), 'utf8'), /Conteúdo/);
    assert.match(fs.readFileSync(path.join(first.directory, 'index.html'), 'utf8'), /src="favicon\.svg"/);
    assert.ok(fs.statSync(path.join(first.directory, 'favicon.svg')).size > 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
