'use strict';

const { TextDecoder } = require('node:util');
const { execFile } = require('node:child_process');
const { topics, excerpts } = require('./evidence-search');

const ENTERPRISE_HOST = (process.env.CODELORE_ENTERPRISE_HOST || '').trim().toLowerCase();
if (ENTERPRISE_HOST && (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(ENTERPRISE_HOST) ||
    ENTERPRISE_HOST.length > 253 || ['github.com', 'api.github.com', 'gitlab.com'].includes(ENTERPRISE_HOST))) {
  throw new Error('CODELORE_ENTERPRISE_HOST deve identificar um domínio próprio do GitHub Enterprise.');
}
const MAX_FILES = 5;
const MAX_FILE_BYTES = 8000;
const MAX_EXCERPT = 1400;
const MAX_API_BYTES = 2 * 1024 * 1024;
const allowedFile = /(?:^|\/)(?:readme(?:\.[a-z0-9]+)?|package\.json|pyproject\.toml|go\.mod|cargo\.toml|pom\.xml|dockerfile|[^/]+\.(?:md|txt|js|jsx|ts|tsx|py|java|cs|go|rs|kt|sql|ya?ml))$/i;

function parseRepository(input) {
  let url;
  try { url = new URL(input); } catch { throw new Error('Informe uma URL HTTPS válida do GitHub ou GitLab.'); }
  if (url.protocol !== 'https:' || !['github.com', 'gitlab.com', ENTERPRISE_HOST].includes(url.hostname) ||
      url.port || url.username || url.password || url.search || url.hash) {
    throw new Error('Use uma URL HTTPS do GitHub, GitLab ou GitHub Enterprise.');
  }
  const parts = url.pathname.replace(/\/$/, '').replace(/\.git$/, '').split('/').slice(1);
  if (parts.length < 2 || (url.hostname !== 'gitlab.com' && parts.length !== 2) ||
      parts.some(part => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part) || part === '..')) {
    throw new Error('Informe a URL principal do repositório, sem caminhos de arquivos ou branches.');
  }
  return { host: url.hostname, project: parts.join('/') };
}

function enterpriseAuthorization() {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', 'credential.interactive=never', 'credential', 'fill'], {
      encoding: 'utf8', timeout: 20000, maxBuffer: 32768, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
    }, (error, stdout) => {
      if (error) return reject(new Error('Não foi possível obter a credencial Git sem interação. Configure o acesso corporativo no Git e tente novamente.'));
      const fields = {};
      for (const line of stdout.split(/\r?\n/)) {
        const index = line.indexOf('=');
        if (index > 0) fields[line.slice(0, index)] = line.slice(index + 1);
      }
      if (!fields.username || !fields.password || /[\r\n]/.test(fields.username + fields.password)) {
        return reject(new Error('A credencial Git não está disponível ou não é compatível.'));
      }
      resolve(`Basic ${Buffer.from(`${fields.username}:${fields.password}`).toString('base64')}`);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`protocol=https\nhost=${ENTERPRISE_HOST}\n\n`);
  });
}

async function get(url, responseType = 'json', fetchImpl = fetch, limit = MAX_API_BYTES, authorization) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: responseType === 'json' ? 'application/json' : 'text/plain', 'User-Agent': 'CodeLore-local-POC', ...(authorization && { Authorization: authorization }) },
      redirect: 'error', signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw new Error('Não foi possível acessar a API pública do repositório. Verifique a conexão.');
  }
  if (!response.ok) throw new Error(`A API do repositório respondeu HTTP ${response.status}. Verifique suas permissões, a autenticação e os limites de acesso.`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('A resposta do repositório excedeu o limite permitido.'), { code: 'TOO_LARGE' });
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (responseType === 'text') {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw Object.assign(new Error('O arquivo do repositório não está em UTF-8.'), { code: 'INVALID_TEXT' }); }
  }
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('A API do repositório retornou dados inválidos.'); }
}

function eligible(file) {
  return typeof file.path === 'string' && file.path.length <= 240 && !/[\x00-\x1f\x7f]/.test(file.path) &&
    !file.path.split('/').some(part => part.startsWith('.')) &&
    allowedFile.test(file.path) && (!file.size || file.size <= MAX_FILE_BYTES);
}

function priority(file) {
  const name = file.path.toLowerCase();
  if (/^readme(?:\.[^/]+)?$/.test(name)) return 0;
  if (/^(package\.json|pyproject\.toml|go\.mod|cargo\.toml|pom\.xml)$/.test(name)) return 1;
  if (/(^|\/)(index|main|app|server)\.[^/]+$/.test(name)) return 2;
  if (/(^|\/)(src|lib|app|api|routes)\//.test(name) && !name.endsWith('.md')) return 3;
  if (/^(docs\/|architecture[.-])/.test(name)) return 4;
  if (name.endsWith('.md')) return 6;
  return 5;
}

async function readRepository(input, fetchImpl = fetch, getAuthorization = enterpriseAuthorization, options = {}) {
  const { host, project } = parseRepository(input);
  const isGitHub = host !== 'gitlab.com';
  const authorization = host === ENTERPRISE_HOST ? await getAuthorization() : undefined;
  const base = isGitHub
    ? `https://${host === 'github.com' ? 'api.github.com' : `${ENTERPRISE_HOST}/api/v3`}/repos/${project.split('/').map(encodeURIComponent).join('/')}`
    : `https://gitlab.com/api/v4/projects/${encodeURIComponent(project)}`;
  const metadata = await get(base, 'json', fetchImpl, MAX_API_BYTES, authorization);
  const enterpriseVisible = metadata.visibility === 'public' || metadata.visibility === 'internal' ||
    (metadata.visibility === undefined && metadata.private === false);
  if ((host === ENTERPRISE_HOST && !enterpriseVisible) || (host === 'github.com' && metadata.private !== false) || (host === 'gitlab.com' && metadata.visibility !== 'public')) {
    throw new Error('São aceitos apenas repositórios públicos ou internos da instância Enterprise.');
  }
  if (typeof metadata.default_branch !== 'string' || !metadata.default_branch) throw new Error('O repositório não possui branch padrão disponível.');
  const branch = encodeURIComponent(metadata.default_branch);
  let files;
  let treeLimited = false;
  if (isGitHub) {
    const tree = await get(`${base}/git/trees/${branch}?recursive=1`, 'json', fetchImpl, MAX_API_BYTES, authorization);
    if (!Array.isArray(tree.tree)) throw new Error('A API retornou uma lista de arquivos inválida.');
    files = tree.tree.filter(item => item.type === 'blob' && ['100644', '100755'].includes(item.mode) && /^[a-f0-9]{40,64}$/.test(item.sha));
    treeLimited = tree.truncated === true;
  } else {
    files = [];
    for (let page = 1; page <= 3; page++) {
      const entries = await get(`${base}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${branch}`, 'json', fetchImpl);
      if (!Array.isArray(entries)) throw new Error('A API retornou uma lista de arquivos inválida.');
      files.push(...entries.filter(item => item.type === 'blob' && ['100644', '100755'].includes(item.mode)));
      if (entries.length < 100) break;
      if (page === 3) treeLimited = true;
    }
  }
  const maxFileBytes = options.detailed ? 256 * 1024 : MAX_FILE_BYTES;
  const eligibleFiles = files.filter(file => eligible({ ...file, size: 0 }));
  const candidates = eligibleFiles.filter(file => !file.size || file.size <= maxFileBytes)
    .sort((a, b) => priority(a) - priority(b) || a.path.localeCompare(b.path));
  const coverage = { listed: files.length, eligible: eligibleFiles.length,
    skipped: eligibleFiles.filter(file => file.size > maxFileBytes).map(file => ({ name: file.path, reason: 'acima do limite por arquivo' })), treeLimited };
  const sources = [];
  async function readFile(file) {
    let text;
    if (isGitHub) {
      const blob = await get(`${base}/git/blobs/${file.sha}`, 'json', fetchImpl, MAX_API_BYTES, authorization);
      if (blob.encoding !== 'base64' || typeof blob.content !== 'string') throw new Error(`Não foi possível ler ${file.path} como texto.`);
      const bytes = Buffer.from(blob.content.replace(/\s/g, ''), 'base64');
      if (bytes.length > maxFileBytes) return null;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { return null; }
    } else {
      try {
        text = await get(`${base}/repository/files/${encodeURIComponent(file.path)}/raw?ref=${branch}`, 'text', fetchImpl, maxFileBytes);
      } catch (error) {
        if (error.code === 'TOO_LARGE' || error.code === 'INVALID_TEXT') return null;
        throw error;
      }
    }
    if (!text.trim() || text.includes('\0')) return null;
    const partial = !options.detailed && text.length > MAX_EXCERPT;
    return {
      name: `${host}/${project}/${file.path}`,
      text,
      ...(partial && { note: 'trecho parcial' })
    };
  }
  const maxFiles = options.detailed ? 500 : MAX_FILES;
  const maxBytes = options.detailed ? options.maxBytes : Infinity;
  const shortlist = candidates.slice(0, options.detailed ? 500 : 15);
  const quickReads = new Map();
  let totalBytes = 0;
  for (let offset = 0; offset < shortlist.length && sources.length < maxFiles;) {
    if (options.shouldStop?.()) throw Object.assign(new Error('Análise pausada pelo usuário durante a leitura.'), { code: 'ANALYSIS_PAUSED' });
    const batch = shortlist.slice(offset, offset + Math.min(5, maxFiles - sources.length));
    offset += batch.length;
    const readable = await Promise.all(batch.map(readFile));
    for (let i = 0; i < readable.length; i++) {
      let file = readable[i];
      if (!file) {
        coverage.skipped.push({ name: batch[i].path, reason: 'vazio, binário, UTF-8 inválido ou acima do limite por arquivo' });
        continue;
      }
      if (!options.detailed) {
        quickReads.set(batch[i].path, file);
        if (file.note) file = { ...file,
          text: `${file.text.slice(0, MAX_EXCERPT).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}\n[trecho parcial]` };
      }
      const bytes = Buffer.byteLength(file.text);
      if (totalBytes + bytes > maxBytes) {
        coverage.skipped.push({ name: batch[i].path, reason: 'limite total de bytes' });
        continue;
      }
      totalBytes += bytes;
      sources.push({ id: `F${sources.length + 1}`, ...file });
    }
  }
  if (!sources.length) throw new Error('Nenhum arquivo de texto compatível foi encontrado na seleção.');
  coverage.unlisted = Math.max(0, candidates.length - shortlist.length);
  coverage.bytes = totalBytes;
  async function findEvidence(gaps) {
    const matching = topics.filter(topic => gaps.some(gap => topic.question.test(gap)));
    if (!matching.length) return [];
    const targets = candidates.filter(file => matching.some(topic => topic.path.test(file.path)));
    const extra = targets.filter(file => !quickReads.has(file.path)).slice(0, 5);
    const more = await Promise.all(extra.map(readFile));
    const targetsRead = [...more.filter(Boolean), ...quickReads.values()];
    const found = [];
    for (const file of targetsRead) {
      const original = sources.find(source => source.name === file.name);
      for (const excerpt of excerpts(file.text, matching.map(topic => topic.text))) {
        if (original?.text.includes(excerpt.text)) continue;
        found.push({ ...excerpt, name: file.name, id: `F${sources.length + found.length + 1}` });
        if (found.length === 3) return found;
      }
    }
    return found;
  }
  return { project: project.split('/').at(-1), sources, selected: sources.map(source => source.name), coverage,
    limited: treeLimited || files.length > sources.length || sources.some(source => source.note),
    ...(!options.detailed && { findEvidence }) };
}

module.exports = { parseRepository, readRepository };
