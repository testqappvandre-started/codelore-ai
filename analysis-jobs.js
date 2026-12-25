'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseRepository, readRepository } = require('./public-repository');
const { runExclusive, requestDraft, contextTokens, repositorySections, sourceLabel } = require('./assistant');
const { sourceLegend } = require('./portal');
const { relatedExcerpt } = require('./evidence-search');

const MAX_DOCUMENT_LENGTH = 70000;

function splitSources(sources) {
  const chunks = [];
  for (const source of sources) {
    let start = 0;
    let line = 1;
    while (start < source.text.length) {
      let end = Math.min(start + 1400, source.text.length);
      if (end < source.text.length && /[\uD800-\uDBFF]/.test(source.text[end - 1])) end--;
      const text = source.text.slice(start, end);
      const lineBreaks = (text.match(/\n/g) || []).length;
      if (text.trim()) {
        chunks.push({ id: `F${chunks.length + 1}`, name: source.name, text,
          note: `linhas ${line}–${line + lineBreaks}${start > 0 || end < source.text.length ? ', trecho parcial' : ''}` });
      }
      line += lineBreaks;
      start = end;
    }
  }
  return chunks;
}

function legacyDocuments(project, outputs) {
  const docs = [];
  let content = `# ${project} — documentação\n\n`;
  for (let i = 0; i < outputs.length; i++) {
    const body = outputs[i].replace(/^# [^\r\n]+\r?\n*/, '').replace(/^## /gm, '### ');
    const section = `## Trecho ${i + 1}\n\n${body}\n`;
    if (content.length + section.length > MAX_DOCUMENT_LENGTH && content.includes('## Trecho ')) {
      docs.push(content);
      content = `# ${project} — documentação (continuação)\n\n`;
    }
    content += section;
  }
  if (outputs.length) docs.push(content);
  return docs;
}

function documents(job) {
  const legacy = job.outputs.filter(item => typeof item === 'string');
  const docs = legacyDocuments(job.project, legacy);
  const extracted = job.outputs.filter(Array.isArray);
  if (!extracted.length) return docs;

  const facts = extracted.flat();
  const labels = new Map(job.chunks.map(chunk => [chunk.id, `- ${sourceLabel(chunk)}\n`]));
  const footer = `\n## Fontes fornecidas\n\n${sourceLegend}\n\n`;
  const scope = `> Evidências de ${extracted.length}/${job.chunks.length} trechos selecionados. A análise não comprova cobertura de todo o repositório.\n`;
  const start = () => `# ${job.project} — documentação${docs.length ? ' (continuação)' : ''}\n\n${scope}`;
  const references = new Map();
  let referenceLength = 0;
  let content = start();
  function closePart() {
    docs.push(content + footer + [...references.values()].join(''));
    content = start();
    references.clear();
    referenceLength = 0;
  }
  for (const [section, title] of Object.entries(repositorySections)) {
    const heading = `\n## ${title}\n\n`;
    const seen = new Set();
    let opened = false;
    for (const fact of facts) {
      if (fact.section !== section) continue;
      const text = fact.text.trim();
      if (seen.has(text)) continue;
      seen.add(text);
      const line = `- ${text} [${fact.source}]\n`;
      const reference = labels.get(fact.source);
      if (references.size && content.length + (opened ? 0 : heading.length) + line.length +
          footer.length + referenceLength + (references.has(fact.source) ? 0 : reference.length) > MAX_DOCUMENT_LENGTH) {
        closePart();
        opened = false;
      }
      if (!opened) { content += heading; opened = true; }
      content += line;
      if (!references.has(fact.source)) {
        references.set(fact.source, reference);
        referenceLength += reference.length;
      }
    }
  }
  if (references.size) closePart();
  else if (!facts.length) docs.push(`${content}\n## Evidências\n\nNenhuma evidência relevante foi extraída dos trechos processados.\n`);
  return docs;
}

function createAnalysisManager({ directory, read = readRepository, exclusive = runExclusive, generate = requestDraft, context = contextTokens }) {
  const live = new Map();
  const file = id => path.join(directory, `${id}.json`);
  const validId = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
  function save(job) {
    fs.mkdirSync(directory, { recursive: true });
    const temp = path.join(directory, `${job.id}.${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, JSON.stringify(job), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, file(job.id));
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  function load(id) {
    if (!validId(id)) throw new Error('Identificador de análise inválido.');
    if (live.has(id)) return live.get(id);
    let job;
    try { job = JSON.parse(fs.readFileSync(file(id), 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('Análise não encontrada.');
      throw new Error('Não foi possível ler o arquivo da análise.');
    }
    if (['reading', 'processing', 'stopping'].includes(job.status)) {
      job.status = 'interrupted';
      job.error = 'A aplicação foi encerrada durante a análise. Retome para continuar.';
      save(job);
    }
    return job;
  }
  function summary(job) {
    return { id: job.id, url: job.url, model: job.model, budget: job.budget, status: job.status,
      completed: job.cursor, total: job.chunks?.length || 0, promptTokens: job.promptTokens,
      coverage: job.coverage, selected: job.selected, limited: job.limited,
      documentCount: documents(job).length, error: job.error, createdAt: job.createdAt };
  }
  async function process(job) {
    if (!job.chunks) {
      job.status = 'reading'; save(job);
      const repo = await read(job.url, undefined, undefined, { detailed: true, maxBytes: job.budget * 4, shouldStop: () => job.stopRequested });
      job.project = repo.project;
      job.coverage = repo.coverage;
      job.selected = repo.selected;
      job.limited = repo.limited;
      job.chunks = splitSources(repo.sources);
      save(job);
    }
    if (context() !== job.context) throw new Error('O contexto configurado mudou. Use a mesma configuração para retomar esta análise.');
    job.status = 'processing'; job.error = ''; save(job);
    while (job.cursor < job.chunks.length) {
      if (job.stopRequested) {
        job.status = 'interrupted'; job.error = 'Análise pausada pelo usuário.'; save(job); return;
      }
      if (job.promptTokens + job.context > job.budget) {
        job.limited = true; job.status = 'completed';
        job.error = 'Limite de tokens atingido; há trechos não processados.';
        save(job); return;
      }
      const primary = job.chunks[job.cursor];
      const related = relatedExcerpt(primary, job.chunks);
      const draft = await generate(job.model, related ? [primary, related] : [primary], job.project, 'repository-extract');
      if (!Number.isInteger(draft.promptTokens) || draft.promptTokens < 1 || draft.promptTokens > job.context) {
        throw new Error('O modelo não informou uma contagem de tokens válida; a análise foi interrompida.');
      }
      job.outputs.push(draft.facts);
      job.promptTokens += draft.promptTokens;
      job.cursor++;
      save(job);
    }
    job.status = 'completed'; save(job);
  }
  function start(job) {
    job.stopRequested = false;
    let work;
    try { work = exclusive(job.model, () => process(job)); }
    catch (error) { job.status = 'interrupted'; job.error = error.message; save(job); throw error; }
    live.set(job.id, job);
    work.catch(error => {
      job.status = error.code === 'ANALYSIS_PAUSED' ? 'interrupted' : 'failed'; job.error = error.message;
      try { save(job); } catch (saveError) { console.error('Falha ao salvar análise:', saveError.message); }
    }).finally(() => live.delete(job.id));
  }
  function create({ url, model, budget }) {
    parseRepository(url);
    if (![50000, 200000, 500000].includes(budget)) throw new Error('Selecione um limite de tokens válido.');
    const ctx = context();
    if (ctx >= budget) throw new Error('O contexto por chamada deve ser menor que o orçamento total selecionado.');
    const job = { id: crypto.randomUUID(), url, model, budget, context: ctx, status: 'reading',
      createdAt: new Date().toISOString(), chunks: null, outputs: [], cursor: 0, promptTokens: 0, error: '' };
    save(job);
    start(job);
    return summary(job);
  }
  function resume(id) {
    const job = load(id);
    if (!['interrupted', 'failed'].includes(job.status)) throw new Error('Somente análises interrompidas ou com falha podem ser retomadas.');
    job.error = ''; job.status = job.chunks ? 'processing' : 'reading';
    save(job); start(job);
    return summary(job);
  }
  function pause(id) {
    const job = live.get(id);
    if (!job) throw new Error('A análise não está em execução.');
    job.stopRequested = true; job.status = 'stopping'; save(job);
    return summary(job);
  }
  function list() {
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory).filter(name => validId(name.replace(/\.json$/, '')) && name.endsWith('.json'))
      .map(name => summary(load(name.slice(0, -5)))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  function document(id, index) {
    const docs = documents(load(id));
    if (!Number.isInteger(index) || index < 0 || index >= docs.length) throw new Error('Documento da análise não encontrado.');
    return { content: docs[index] };
  }
  return { create, resume, pause, list, status: id => summary(load(id)), document };
}

module.exports = { createAnalysisManager, splitSources };
