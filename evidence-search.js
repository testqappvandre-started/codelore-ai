'use strict';

const topics = [
  { question: /ambient|environ|deploy|implanta/i, path: /config|environ|deploy|setting|profile/i,
    text: /\benv\b|environment|ambiente|deploy|implanta|staging|\bprofile\b/i },
  { question: /instal|depend.ncia|execut|inici|setup|comando|pr.-requis/i, path: /readme|package\.json|dockerfile|setup|install|requirements|runbook/i,
    text: /npm (?:run|start|install|ci)|pip install|docker compose|dotnet run|pr[eé]-requis|requirements|instala|execut|start/i },
  { question: /test|verifica|valida|qualidade/i, path: /test|spec|readme|package\.json|quality/i,
    text: /\btests?\b|pytest|jest|vitest|testes?|valida[cç]|verifica[cç]/i }
];

function excerpts(text, patterns, maxLength = 1000) {
  const lines = text.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length && hits.length < 2; i++) {
    const match = patterns.map(pattern => pattern.exec(lines[i])).find(Boolean);
    if (!match) continue;
    const start = Math.max(0, i - 1);
    const end = Math.min(lines.length, i + 3);
    const perLine = Math.floor(maxLength / (end - start)) - 1;
    const singleLine = lines[i].length > perLine;
    const offset = Math.max(0, match.index - Math.floor(maxLength / 3));
    const snippet = singleLine
      ? lines[i].slice(offset, offset + maxLength)
      : lines.slice(start, end).map(line => line.slice(0, perLine)).join('\n');
    hits.push({ text: snippet.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, ''),
      note: `linhas ${singleLine ? `${i + 1}` : `${start + 1}–${end}`}, trecho parcial` });
    i = end - 1;
  }
  return hits;
}

function relatedExcerpt(primary, chunks) {
  const patterns = topics.filter(topic => topic.text.test(primary.text)).map(topic => topic.text);
  if (!patterns.length) return;
  const related = chunks.find(chunk => chunk.name !== primary.name && patterns.some(pattern => pattern.test(chunk.text)));
  if (!related) return;
  const [snippet] = excerpts(related.text, patterns, 500);
  return { ...related, text: snippet.text, note: `${related.note}; subtrecho de contexto` };
}

module.exports = { topics, excerpts, relatedExcerpt };
