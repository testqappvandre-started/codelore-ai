'use strict';

const $ = selector => document.querySelector(selector);
const state = { pillars: {}, docs: [], current: null, baseline: '' };
const descriptions = {
  onboarding: 'Primeiros passos, acessos e ambiente',
  produto: 'Domínio, regras e jornadas',
  qualidade: 'Requisitos, cenários e testes',
  arquitetura: 'Serviços, contratos e decisões',
  operacao: 'Deploy, incidentes e runbooks'
};
const symbols = { onboarding: '↗', produto: '◇', qualidade: '✓', arquitetura: '⌘', operacao: '≡' };

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function request(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Não foi possível concluir a operação.');
  return body;
}

function post(url, body) {
  return request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

function message(text, isError = false) {
  const area = $('#message');
  area.textContent = text;
  area.classList.toggle('error', isError);
  area.classList.add('visible');
  clearTimeout(message.timer);
  message.timer = setTimeout(() => area.classList.remove('visible'), 6000);
}

function showView() {
  const route = location.hash.slice(1).split('?')[0] || 'inicio';
  const valid = ['inicio', 'documentos', 'repositorio', 'consulta', 'ia'].includes(route) ? route : 'inicio';
  document.querySelectorAll('.view').forEach(view => { view.hidden = view.id !== `view-${valid}`; });
  document.querySelectorAll('[data-nav]').forEach(link => {
    if (link.dataset.nav === valid) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function renderPillars() {
  const list = $('#pillar-list');
  list.replaceChildren();
  for (const [id, name] of Object.entries(state.pillars)) {
    const link = element('a', undefined, 'pillar-row');
    link.href = '#documentos';
    link.addEventListener('click', () => { $('#filter').value = id; renderDocuments(); });
    const icon = element('span', symbols[id], 'pillar-icon');
    icon.setAttribute('aria-hidden', 'true');
    const text = element('span', undefined, 'pillar-copy');
    text.append(element('strong', name), element('small', descriptions[id]));
    const count = state.docs.filter(doc => doc.pillar === id).length;
    link.append(icon, text, element('span', `${count} ${count === 1 ? 'documento' : 'documentos'}`, 'count'), element('span', '›', 'chevron'));
    list.append(link);
  }
}

function renderDocuments() {
  const list = $('#docs-list');
  const docs = state.docs.filter(doc => !$('#filter').value || doc.pillar === $('#filter').value);
  list.replaceChildren();
  if (!docs.length) {
    list.append(element('p', 'Nenhum documento neste pilar. Crie o primeiro para começar.', 'list-empty'));
    return;
  }
  for (const doc of docs) {
    const row = element('div', undefined, 'doc-entry');
    const link = element('a', undefined, 'doc-row');
    link.href = readingUrl(doc.id);
    link.target = '_blank';
    link.rel = 'noopener';
    link.append(element('strong', doc.title), element('small', 'Abrir leitura ↗'));
    const edit = element('button', 'Editar', 'doc-edit');
    edit.type = 'button';
    edit.setAttribute('aria-label', `Editar ${doc.title}`);
    edit.addEventListener('click', () => openEditor(doc));
    if (state.current?.id === doc.id) row.classList.add('selected');
    row.append(link, edit);
    list.append(row);
  }
}

function readingUrl(id) {
  return `/leitura?id=${encodeURIComponent(id)}`;
}

function openLinkedEditor() {
  const [view, query] = location.hash.slice(1).split('?');
  if (view !== 'documentos' || !query) return;
  const id = new URLSearchParams(query).get('editar');
  if (!id) return;
  const doc = state.docs.find(item => item.id === id);
  history.replaceState(null, '', '#documentos');
  if (doc) openEditor(doc);
  else message('Documento não encontrado na biblioteca.', true);
}

function canLeaveEditor() {
  const input = $('#doc-content');
  return !input || input.value === state.baseline || window.confirm('Há alterações não salvas. Descartá-las?');
}

function openEditor(doc = null, initialContent = null) {
  if (!canLeaveEditor()) return false;
  state.current = doc;
  const editor = $('#editor');
  editor.replaceChildren();
  const form = element('form', undefined, 'editor-form');
  const heading = element('div', undefined, 'editor-head');
  const title = element('div');
  title.append(element('h3', doc ? 'Editar documento' : 'Novo documento'), element('p', 'Markdown editável, salvo apenas nesta POC.'));
  heading.append(title);
  if (doc) {
    const read = element('a', 'Abrir leitura ↗', 'button secondary');
    read.href = readingUrl(doc.id);
    read.target = '_blank';
    read.rel = 'noopener';
    heading.append(read);
  }
  const label = element('label', 'Pilar');
  label.htmlFor = 'doc-pillar';
  const select = element('select');
  select.id = 'doc-pillar';
  for (const [id, name] of Object.entries(state.pillars)) {
    const option = element('option', name);
    option.value = id;
    select.append(option);
  }
  select.value = doc ? doc.pillar : ($('#filter').value || 'onboarding');
  select.disabled = Boolean(doc);
  const contentLabel = element('label', 'Conteúdo em Markdown');
  contentLabel.htmlFor = 'doc-content';
  const content = element('textarea');
  content.id = 'doc-content';
  content.required = true;
  content.maxLength = 200000;
  content.value = doc ? doc.content : (initialContent || '# Título do documento\n\n## Contexto\n\nDescreva o que o time precisa saber.\n\n## Fontes e validação\n\nRegistre a origem e quem deve revisar este conteúdo.\n');
  state.baseline = initialContent ? '' : content.value;
  const help = element('p', 'Comece com um título (#). Não inclua segredos ou dados sensíveis.', 'help');
  const actions = element('div', undefined, 'editor-actions');
  const save = element('button', 'Salvar documento', 'button primary');
  save.type = 'submit';
  actions.append(save);
  form.append(heading, label, select, contentLabel, content, help, actions);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = true;
    content.disabled = true;
    select.disabled = true;
    try {
      const saved = await post('/api/docs', { id: doc && doc.id, pillar: select.value, content: content.value, revision: doc && doc.revision });
      state.baseline = content.value;
      await refresh();
      openEditor(saved);
      message('Documento salvo localmente.');
    } catch (error) { message(error.message, true); }
    finally { save.disabled = false; content.disabled = false; select.disabled = Boolean(doc); }
  });
  editor.append(form);
  renderDocuments();
  content.focus();
  return true;
}

async function refresh() {
  const data = await request('/api/docs');
  state.docs = data.documents;
  state.pillars = data.pillars;
  const filter = $('#filter');
  const selected = filter.value;
  filter.replaceChildren(new Option('Todos os pilares', ''));
  for (const [id, name] of Object.entries(state.pillars)) filter.add(new Option(name, id));
  filter.value = selected;
  renderPillars();
  renderDocuments();
}

function resultSection(title, items, parent) {
  const section = element('section', undefined, 'result-section');
  section.append(element('h3', title));
  if (!items.length) section.append(element('p', 'Nenhum arquivo encontrado.', 'help'));
  else {
    const list = element('ul', undefined, 'file-list');
    for (const item of items) list.append(element('li', item));
    section.append(list);
  }
  parent.append(section);
}

async function analyze(kind) {
  const input = $('#repo-path');
  if (!input.reportValidity()) return;
  const result = $('#repo-result');
  result.replaceChildren(element('p', 'Analisando...', 'help'));
  const buttons = $('#repo-form').querySelectorAll('button');
  buttons.forEach(button => { button.disabled = true; });
  try {
    const data = await post(`/api/${kind}`, { path: input.value.trim() });
    localStorage.setItem('codelore-repo-path', input.value.trim());
    result.replaceChildren();
    if (kind === 'scan') {
      result.append(element('h3', 'Mapa da estrutura'), element('p', `${data.files} arquivos encontrados em ${data.repo}${data.truncated ? ' (análise limitada).' : '.'}`, 'help'));
      const languages = Object.entries(data.counts).sort((a, b) => b[1] - a[1]).map(([ext, count]) => `${ext}: ${count}`);
      resultSection('Arquivos de código por extensão', languages, result);
      resultSection('Manifestos e contratos pelo nome', data.manifests, result);
      resultSection('Possíveis testes pelo nome', data.tests, result);
      result.append(element('p', 'Esta análise usa nomes e extensões; não interpreta código, APIs ou comportamento.', 'disclaimer'));
    } else {
      result.append(element('h3', data.warning ? 'Possível drift documental' : 'Verificação consultiva'),
        element('p', data.warning ? 'Há alterações em código sem alterações em Markdown ou docs/. Revise a documentação relacionada.' : 'Não foi identificada essa combinação de alterações. Isso não garante que a documentação esteja atualizada.', 'help'));
      resultSection('Alterações locais no Git', data.changes.map(item => `${item.status} ${item.file}`), result);
      result.append(element('p', 'Esta verificação é baseada apenas em nomes de arquivos alterados no working tree; não compara semântica nem pull requests.', 'disclaimer'));
    }
  } catch (error) { result.replaceChildren(element('p', error.message, 'error-text')); }
  finally { buttons.forEach(button => { button.disabled = false; }); }
}

$('#repo-form').addEventListener('submit', event => { event.preventDefault(); analyze('scan'); });
$('#check-drift').addEventListener('click', () => analyze('drift'));
$('#choose-folder').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const data = await post('/api/choose-folder', {});
    if (data.path) $('#repo-path').value = data.path;
  } catch (error) { message(error.message, true); }
  finally { button.disabled = false; }
});
function showDraft(result, draft) {
  result.replaceChildren(element('h3', 'Documento consolidado'), element('p', 'Confira as afirmações e as referências antes de salvar ou baixar.', 'help'));
  if (draft.selected) {
    result.append(element('p', `Concluído em ${Math.max(1, Math.round(draft.durationMs / 1000))} s. ${draft.limited ? 'A análise usa uma seleção parcial de arquivos ou trechos.' : 'Arquivos selecionados:'}`, 'help'));
    resultSection('Arquivos lidos', draft.selected, result);
  }
  const preview = element('pre', draft.content, 'draft-preview');
  const edit = element('button', 'Revisar como novo documento', 'button secondary');
  edit.type = 'button';
  edit.addEventListener('click', () => {
    if (openEditor(null, draft.content) !== false) location.hash = '#documentos';
  });
  const download = element('button', 'Baixar Markdown', 'button secondary');
  download.type = 'button';
  download.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([draft.content], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'documentacao-consolidada.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const actions = element('div', undefined, 'button-group');
  actions.append(edit, download);
  result.append(preview, actions);
}
$('#public-repo-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  const result = $('#public-repo-result');
  const progress = $('#repo-progress');
  const started = performance.now();
  const updateElapsed = () => { $('#repo-elapsed').textContent = `${Math.floor((performance.now() - started) / 1000)} s decorridos`; };
  result.hidden = true;
  progress.hidden = false;
  button.disabled = true;
  button.textContent = 'Analisando…';
  updateElapsed();
  const timer = setInterval(updateElapsed, 1000);
  try {
    const draft = await post('/api/ai/repository', { url: $('#repo-url').value.trim(), model: $('#ai-model').value.trim() });
    showDraft(result, draft);
  } catch (error) { result.replaceChildren(element('p', error.message, 'error-text')); }
  finally {
    clearInterval(timer);
    progress.hidden = true;
    result.hidden = false;
    button.disabled = false;
    button.textContent = 'Analisar com IA';
  }
});
let analysesTimer;
async function refreshAnalyses() {
  clearTimeout(analysesTimer);
  const list = $('#analysis-list');
  try {
    const data = await request('/api/analyses');
    list.replaceChildren();
    if (!data.analyses.length) list.append(element('p', 'Nenhuma análise detalhada ainda.', 'help'));
    for (const job of data.analyses) {
      const item = element('section', undefined, 'result-section');
      const labels = { reading: 'Lendo repositório', processing: 'Processando', stopping: 'Pausando após a operação atual', interrupted: 'Pausada', failed: 'Falhou', completed: 'Concluída' };
      item.append(element('h3', job.url), element('p', `${labels[job.status] || job.status}: ${job.completed}/${job.total} trechos; ${job.promptTokens.toLocaleString('pt-BR')} de ${job.budget.toLocaleString('pt-BR')} tokens de entrada.`, 'help'));
      if (job.coverage) {
        const c = job.coverage;
        item.append(element('p', `${job.selected.length} arquivos lidos de ${c.eligible} elegíveis; ${c.listed - c.eligible} com formato ou nome excluído, ${c.skipped.length} ignorados, ${c.unlisted} além do limite de arquivos${c.treeLimited ? '; lista remota incompleta' : ''}.`, 'help'));
        const details = element('details');
        details.append(element('summary', 'Ver arquivos e motivos de exclusão'));
        resultSection('Arquivos lidos', job.selected, details);
        resultSection('Arquivos ignorados', c.skipped.map(entry => `${entry.name}: ${entry.reason}`), details);
        item.append(details);
      }
      if (job.limited) item.append(element('p', 'Cobertura parcial: confira os arquivos e limites antes de usar a documentação.', 'help'));
      if (job.error) item.append(element('p', job.error, job.status === 'failed' ? 'error-text' : 'help'));
      const actions = element('div', undefined, 'button-group');
      if (['reading', 'processing'].includes(job.status)) {
        const pause = element('button', 'Pausar análise', 'button secondary');
        pause.type = 'button';
        pause.addEventListener('click', async () => {
          pause.disabled = true;
          try { await post(`/api/analyses/${job.id}/pause`, {}); await refreshAnalyses(); }
          catch (error) { message(error.message, true); pause.disabled = false; }
        });
        actions.append(pause);
      }
      if (['interrupted', 'failed'].includes(job.status)) {
        const resume = element('button', 'Retomar análise', 'button secondary');
        resume.type = 'button';
        resume.addEventListener('click', async () => {
          resume.disabled = true;
          try { await post(`/api/analyses/${job.id}/resume`, {}); await refreshAnalyses(); }
          catch (error) { message(error.message, true); resume.disabled = false; }
        });
        actions.append(resume);
      }
      for (let i = 0; i < job.documentCount; i++) {
        const edit = element('button', `Revisar parte ${i + 1}`, 'button secondary');
        edit.type = 'button';
        edit.addEventListener('click', async () => {
          try {
            const doc = await request(`/api/analyses/${job.id}/documents/${i}`);
            if (openEditor(null, doc.content) !== false) location.hash = '#documentos';
          } catch (error) { message(error.message, true); }
        });
        actions.append(edit);
      }
      item.append(actions);
      list.append(item);
    }
    if (data.analyses.some(job => ['reading', 'processing', 'stopping'].includes(job.status))) {
      analysesTimer = setTimeout(refreshAnalyses, 5000);
    }
  } catch (error) { list.replaceChildren(element('p', `Não foi possível carregar as análises: ${error.message}`, 'error-text')); }
}
$('#start-detailed').addEventListener('click', async event => {
  const button = event.currentTarget;
  if (!$('#repo-url').reportValidity()) return;
  button.disabled = true;
  try {
    await post('/api/analyses', { url: $('#repo-url').value.trim(), model: $('#ai-model').value.trim(), budget: Number($('#analysis-budget').value) });
    await refreshAnalyses();
  } catch (error) { message(error.message, true); }
  finally { button.disabled = false; }
});
$('#filter').addEventListener('change', renderDocuments);
$('#create-doc').addEventListener('click', () => openEditor());
$('#empty-create').addEventListener('click', () => openEditor());
$('#new-shortcut').addEventListener('click', () => { openEditor(); });
$('#export-portal').addEventListener('click', async event => {
  const button = event.currentTarget;
  const result = $('#export-result');
  button.disabled = true;
  result.textContent = 'Gerando portal local...';
  try {
    const data = await post('/api/portal', {});
    result.textContent = `Portal gerado em ${data.directory}. Abra index.html nessa pasta. Nada foi publicado.`;
  } catch (error) { result.textContent = error.message; }
  finally { button.disabled = false; }
});
const aiFiles = $('#ai-file');
const extensionOf = name => /\.[a-z0-9]+$/i.exec(name)?.[0].toLowerCase();
let formats = {};
let acceptedExtensions;
request('/api/ai/formats').then(data => {
  const groups = { documents: 'Texto, código e PDF', images: 'Imagens', audio: 'Áudio', video: 'Vídeo' };
  formats = Object.fromEntries(Object.keys(groups).map(key => [key, new Set(data[key])]));
  acceptedExtensions = new Set(Object.values(formats).flatMap(group => [...group]));
  aiFiles.accept = [...acceptedExtensions].join(',');
  const list = $('#ai-formats');
  for (const [key, label] of Object.entries(groups)) {
    const row = element('div');
    row.append(element('dt', label), element('dd', [...formats[key]].join(', ')));
    list.append(row);
  }
  $('#ai-formats-status').hidden = true;
}).catch(() => {
  $('#ai-formats-status').textContent = 'Não foi possível carregar a lista de formatos. Recarregue a página para tentar novamente.';
});
aiFiles.addEventListener('change', () => {
  const extensions = Array.from(aiFiles.files, file => extensionOf(file.name));
  let tip = 'Prefira trechos relevantes para agilizar.';
  if (acceptedExtensions && extensions.some(ext => !acceptedExtensions.has(ext))) {
    tip = 'Há um arquivo em formato não suportado. Consulte a lista abaixo.';
  } else if (extensions.some(ext => formats.video?.has(ext) || formats.audio?.has(ext))) {
    tip = 'Corte partes desnecessárias para transcrever menos minutos.';
  } else if (extensions.includes('.pdf')) {
    tip = 'PDF com texto selecionável? Anexe um .txt para agilizar.';
  } else if (extensions.some(ext => formats.images?.has(ext))) {
    tip = 'Anexe só as capturas necessárias para explicar o conteúdo.';
  }
  $('#ai-file-tip').textContent = tip;
});
$('#ai-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  if (button.disabled) return;
  const result = $('#ai-result');
  const progress = $('#ai-progress');
  let timer;
  try {
    const files = Array.from(aiFiles.files);
    const source = $('#ai-source').value;
    const sourceName = $('#ai-source-name').value.trim();
    const model = $('#ai-model').value.trim();
    if (files.length > 5 || files.some(file => file.size < 1 || file.size > 200_000_000)) {
      throw new Error('Selecione até cinco arquivos não vazios, com até 200 MB cada.');
    }
    const unsupported = acceptedExtensions && files.find(file => !acceptedExtensions.has(extensionOf(file.name)));
    if (unsupported) throw new Error(`Formato não suportado: ${unsupported.name}. Consulte “Formatos suportados” no formulário.`);
    if (!files.length && !source.trim()) throw new Error('Cole um texto ou adicione um anexo.');
    if (source.trim() && !sourceName) throw new Error('Identifique a fonte do texto colado.');
    button.disabled = true;
    button.textContent = 'Analisando…';
    result.replaceChildren();
    progress.hidden = false;
    const started = performance.now();
    const updateElapsed = () => {
      const seconds = Math.floor((performance.now() - started) / 1000);
      const minutes = Math.floor(seconds / 60);
      $('#ai-elapsed').textContent = minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
    };
    updateElapsed();
    timer = setInterval(updateElapsed, 1000);
    const metadata = { sourceName, source, files: files.map(({ name, size }) => ({ name, size })) };
    const draft = await request('/api/ai/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-CodeLore-Model': model },
      body: new Blob([JSON.stringify(metadata), '\n', ...files])
    });
    updateElapsed();
    showDraft(result, draft);
    const details = element('details', undefined, 'ai-tips');
    details.append(element('summary', 'Detalhes da análise'),
      element('p', `${$('#ai-elapsed').textContent} decorridos; ${draft.calls} chamadas locais; ${draft.promptTokens.toLocaleString('pt-BR')} tokens de entrada.`, 'help'));
    resultSection('Trechos analisados por fonte', draft.stats.map(({ name, chunks, frames, emptyAudio }) =>
      `${name}: ${chunks} trechos${frames ? `, ${frames} quadros de vídeo` : ''}${emptyAudio ? `; ${emptyAudio} segmentos de áudio sem fala transcrita` : ''}`), details);
    result.append(details);
  } catch (error) { result.replaceChildren(element('p', error.message, 'error-text')); }
  finally {
    clearInterval(timer);
    progress.hidden = true;
    button.disabled = false;
    button.textContent = 'Gerar rascunho';
  }
});
$('#search-form').addEventListener('submit', async event => {
  event.preventDefault();
  const result = $('#search-result');
  result.replaceChildren(element('p', 'Buscando...', 'help'));
  try {
    const data = await request(`/api/search?q=${encodeURIComponent($('#query').value)}`);
    result.replaceChildren();
    if (!data.results.length) {
      result.append(element('h3', 'Nenhum trecho encontrado'), element('p', 'Tente outras palavras ou registre a lacuna em um documento.', 'help'));
      return;
    }
    for (const match of data.results) {
      const item = element('article', undefined, 'search-item');
      item.append(element('h3', match.title), element('p', `${match.id} / ${match.section}`, 'source'), element('p', match.excerpt));
      const link = element('a', 'Abrir documento');
      link.href = readingUrl(match.id);
      link.target = '_blank';
      link.rel = 'noopener';
      item.append(link);
      result.append(item);
    }
  } catch (error) { result.replaceChildren(element('p', error.message, 'error-text')); }
});

window.addEventListener('hashchange', () => { showView(); openLinkedEditor(); });
window.addEventListener('beforeunload', event => {
  const input = $('#doc-content');
  if (input && input.value !== state.baseline) event.preventDefault();
});
$('#repo-path').value = localStorage.getItem('codelore-repo-path') || '';
showView();
refresh().then(openLinkedEditor).catch(error => message(`Não foi possível carregar documentos: ${error.message}`, true));
refreshAnalyses();
request('/api/ai/status').then(status => {
  $('#ai-status').textContent = status.message;
  if (status.model && $('#ai-model').value === 'gemma3:4b') $('#ai-model').value = status.model;
})
  .catch(() => { $('#ai-status').textContent = 'Não foi possível verificar o estado da IA.'; });
