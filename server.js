'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { draftWithLocalModel, draftAttachments, draftRepository, aiStatus } = require('./assistant');
const { MAX_UPLOAD, attachmentFormats } = require('./ingest');
const { documentPage, exportPortal } = require('./portal');
const { createAnalysisManager } = require('./analysis-jobs');

const root = __dirname;
const dataRoot = path.join(root, 'data', 'docs');
const analyses = createAnalysisManager({ directory: path.join(root, 'data', 'analyses') });
const pillars = {
  onboarding: 'Onboarding e setup',
  produto: 'Produto e negócio',
  qualidade: 'Requisitos e qualidade',
  arquitetura: 'Arquitetura e código',
  operacao: 'Operação e sustentação'
};
const ignored = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', 'coverage', '.venv', 'venv', '__pycache__']);
const codeExtensions = new Set(['.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.cs', '.go', '.rb', '.php', '.rs', '.kt', '.swift', '.sql']);
let choosingFolder = false;

async function chooseFolder() {
  if (process.platform !== 'win32') throw new Error('A seleção de pasta está disponível no Windows. Digite o caminho manualmente.');
  if (choosingFolder) throw new Error('A seleção de pasta já está aberta.');
  choosingFolder = true;
  const script = "$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Selecione a pasta do repositório'; try { if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($d.SelectedPath) } } finally { $d.Dispose() }";
  try {
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 120000, maxBuffer: 32768, windowsHide: true, encoding: 'utf8' });
    return { path: stdout || null };
  } catch {
    throw new Error('Não foi possível abrir a seleção de pasta. Digite o caminho manualmente.');
  } finally { choosingFolder = false; }
}

function hash(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function documentPath(id) {
  if (typeof id !== 'string' || !/^(onboarding|produto|qualidade|arquitetura|operacao)\/[0-9a-f-]{36}\.md$/.test(id)) {
    throw Object.assign(new Error('Identificador de documento inválido.'), { status: 404 });
  }
  return path.join(dataRoot, ...id.split('/'));
}

function readDocument(id) {
  const content = fs.readFileSync(documentPath(id), 'utf8');
  return { id, pillar: id.split('/')[0], title: (content.match(/^#\s+(.+)$/m) || [null, 'Sem título'])[1], content, revision: hash(content) };
}

function listDocuments() {
  const docs = [];
  for (const pillar of Object.keys(pillars)) {
    const dir = path.join(dataRoot, pillar);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && /^[0-9a-f-]{36}\.md$/.test(entry.name)) docs.push(readDocument(`${pillar}/${entry.name}`));
    }
  }
  return docs.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
}

function saveDocument({ id, pillar, content, revision }) {
  if (typeof content !== 'string' || !content.trim() || content.length > 200000) throw new Error('O conteúdo deve ter entre 1 e 200.000 caracteres.');
  if (!/^#\s+\S+/m.test(content)) throw new Error('Inclua um título Markdown começando com "# ".');
  if (!id) {
    if (!Object.hasOwn(pillars, pillar)) throw new Error('Selecione um pilar válido.');
    id = `${pillar}/${crypto.randomUUID()}.md`;
  }
  const file = documentPath(id);
  if (fs.existsSync(file)) {
    if (!revision || hash(fs.readFileSync(file, 'utf8')) !== revision) {
      const error = new Error('O documento foi alterado desde a abertura. Reabra-o antes de salvar.');
      error.status = 409;
      throw error;
    }
  } else if (revision) {
    const error = new Error('O documento não existe mais. Reabra a lista antes de salvar.');
    error.status = 409;
    throw error;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
  return readDocument(id);
}

function scanRepository(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('Informe um caminho absoluto para o repositório local.');
  const repo = fs.realpathSync(input);
  if (!fs.statSync(repo).isDirectory()) throw new Error('O caminho informado não é uma pasta.');
  const files = [];
  let truncated = false;
  function walk(dir, depth) {
    if (depth > 6) { truncated = true; return; }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= 4000) { truncated = true; return; }
      if (entry.name.startsWith('.') || ignored.has(entry.name) || entry.isSymbolicLink()) continue;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(absolute, depth + 1);
      else if (entry.isFile()) files.push(path.relative(repo, absolute).split(path.sep).join('/'));
    }
  }
  walk(repo, 0);
  const counts = {};
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (codeExtensions.has(ext)) counts[ext] = (counts[ext] || 0) + 1;
  }
  const tests = files.filter(file => /(^|\/)(__tests__|tests?|spec)(\/|$)|(^|[._-])(test|spec)\.[^.]+$/i.test(file));
  const manifests = files.filter(file => /(^|\/)(package\.json|pom\.xml|build\.gradle|go\.mod|pyproject\.toml|requirements\.txt|Cargo\.toml|Dockerfile|openapi\.(json|ya?ml))$/i.test(file));
  return { repo, files: files.length, counts, tests: tests.slice(0, 100), manifests: manifests.slice(0, 100), truncated };
}

function inspectDrift(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('Informe um caminho absoluto para o repositório local.');
  const repo = fs.realpathSync(input);
  let output;
  try {
    output = execFileSync('git', ['--no-optional-locks', '-C', repo, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'utf8', timeout: 10000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  } catch (error) {
    throw new Error(`Não foi possível consultar o Git. Verifique o caminho e o Git instalado. ${String(error.stderr || '').trim()}`);
  }
  const parts = output.split('\0');
  const changes = [];
  for (let i = 0; i < parts.length; i++) {
    const record = parts[i];
    if (!record) continue;
    const status = record.slice(0, 2);
    changes.push({ status, file: record.slice(3) });
    if (/[RC]/.test(status)) i++;
  }
  const docs = changes.filter(item => /(^|\/)(docs?|documentation)\//i.test(item.file) || /\.md$/i.test(item.file));
  const code = changes.filter(item => codeExtensions.has(path.extname(item.file).toLowerCase()));
  return { changes, code, docs, warning: code.length > 0 && docs.length === 0 };
}

function searchDocuments(query, docs = listDocuments()) {
  if (typeof query !== 'string' || !query.trim() || query.length > 500) throw new Error('Digite uma busca de até 500 caracteres.');
  const words = [...new Set((query.toLocaleLowerCase('pt-BR').match(/[\p{L}\p{N}]{3,}/gu) || []))];
  if (!words.length) return [];
  const results = [];
  for (const doc of docs) {
    let section = doc.title;
    for (const line of doc.content.split(/\r?\n/)) {
      const heading = line.match(/^#{1,6}\s+(.+)/);
      if (heading) section = heading[1];
      const normalized = line.toLocaleLowerCase('pt-BR');
      const score = words.filter(word => normalized.includes(word)).length;
      if (score && line.trim() && !heading) results.push({ id: doc.id, title: doc.title, section, excerpt: line.trim().slice(0, 350), score });
    }
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 8);
}

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}

function createServer({ analysisManager = analyses } = {}) {
  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host;
      const port = req.socket.localPort;
      if (host !== `127.0.0.1:${port}`) return send(res, 403, { error: 'Acesse a aplicação pelo endereço local indicado no terminal.' });
      const url = new URL(req.url, `http://${host}`);
      const contentType = req.headers['content-type'] || '';
      const attachmentStream = url.pathname === '/api/ai/draft' && contentType === 'application/octet-stream';
      if (req.method === 'POST' && (req.headers.origin !== `http://${host}` || (!attachmentStream && !/^application\/json(?:\s*;|$)/i.test(contentType)))) {
        return send(res, 403, { error: 'Origem ou tipo de requisição não permitido.' });
      }
      if (req.method === 'POST' && attachmentStream) {
        const controller = new AbortController();
        res.once('close', () => {
          if (!res.writableEnded) controller.abort(new Error('Envio ou análise cancelada pelo cliente.'));
        });
        const draft = await draftAttachments(req.headers['x-codelore-model'], req, controller.signal);
        if (!res.destroyed) return send(res, 200, draft);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/docs') return send(res, 200, { pillars, documents: listDocuments() });
      if (req.method === 'GET' && url.pathname === '/leitura') {
        let doc;
        try {
          const id = url.searchParams.get('id');
          if (!fs.lstatSync(documentPath(id)).isFile()) return send(res, 404, { error: 'Documento não encontrado.' });
          doc = readDocument(id);
        } catch (error) {
          if (error.code === 'ENOENT' || error.status === 404) return send(res, 404, { error: 'Documento não encontrado.' });
          throw error;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'"
        });
        return res.end(documentPage(doc, pillars[doc.pillar]));
      }
      if (req.method === 'GET' && url.pathname === '/api/search') return send(res, 200, { results: searchDocuments(url.searchParams.get('q')) });
      if (req.method === 'GET' && url.pathname === '/api/ai/formats') return send(res, 200, attachmentFormats);
      if (req.method === 'GET' && url.pathname === '/api/ai/status') return send(res, 200, await aiStatus());
      if (req.method === 'GET' && url.pathname === '/api/analyses') return send(res, 200, { analyses: analysisManager.list() });
      const analysisRoute = url.pathname.match(/^\/api\/analyses\/([0-9a-f-]+)(?:\/(resume|pause|documents)(?:\/(\d+))?)?$/);
      if (req.method === 'GET' && analysisRoute) {
        if (!analysisRoute[2]) return send(res, 200, analysisManager.status(analysisRoute[1]));
        if (analysisRoute[2] === 'documents' && analysisRoute[3] !== undefined) {
          return send(res, 200, analysisManager.document(analysisRoute[1], Number(analysisRoute[3])));
        }
      }
      if (req.method === 'POST' && (['/api/docs', '/api/scan', '/api/drift', '/api/ai/draft', '/api/ai/repository', '/api/choose-folder', '/api/portal', '/api/analyses'].includes(url.pathname) ||
          (analysisRoute && ['resume', 'pause'].includes(analysisRoute[2]) && analysisRoute[3] === undefined))) {
        const limit = url.pathname === '/api/ai/draft' ? Math.ceil(MAX_UPLOAD / 3) * 4 + 250000 : 250000;
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > limit) return send(res, 413, { error: 'Conteúdo excede o limite permitido.' });
          chunks.push(chunk);
        }
        let payload;
        try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'JSON inválido.' }); }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return send(res, 400, { error: 'Dados inválidos.' });
        if (url.pathname === '/api/docs') return send(res, 200, saveDocument(payload));
        if (url.pathname === '/api/scan') return send(res, 200, scanRepository(payload.path));
        if (url.pathname === '/api/ai/draft') return send(res, 200, await draftWithLocalModel(payload));
        if (url.pathname === '/api/ai/repository') return send(res, 200, await draftRepository(payload));
        if (url.pathname === '/api/analyses') return send(res, 202, analysisManager.create(payload));
        if (analysisRoute?.[2] === 'resume') return send(res, 202, analysisManager.resume(analysisRoute[1]));
        if (analysisRoute?.[2] === 'pause') return send(res, 202, analysisManager.pause(analysisRoute[1]));
        if (url.pathname === '/api/choose-folder') return send(res, 200, await chooseFolder());
        if (url.pathname === '/api/portal') return send(res, 200, exportPortal(listDocuments(), pillars, path.join(root, 'data', 'exports')));
        return send(res, 200, inspectDrift(payload.path));
      }
      const assets = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/favicon.svg': ['favicon.svg', 'image/svg+xml'] };
      if (req.method !== 'GET' || !Object.hasOwn(assets, url.pathname)) return send(res, 404, { error: 'Página não encontrada.' });
      const [file, type] = assets[url.pathname];
      res.writeHead(200, {
        'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer'
      });
      fs.createReadStream(path.join(root, 'public', file)).pipe(res);
    } catch (error) {
      console.error(error);
      if (!res.destroyed) send(res, error.status || 400, { error: error.message || 'Falha ao processar a solicitação.' });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4173);
  createServer().listen(port, '127.0.0.1', () => console.log(`CodeLore disponível em http://127.0.0.1:${port}`));
}

module.exports = { createServer, scanRepository, inspectDrift, searchDocuments, saveDocument, listDocuments, pillars };
