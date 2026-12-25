'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify, TextDecoder } = require('node:util');

const MAX_UPLOAD = 12 * 1024 * 1024;
const MAX_FILE = 200_000_000;
const MAX_SOURCE = 40000;
const MAX_VIDEO_FRAMES = 12;
const VIDEO_FRAME_BATCH = 3;
const textFormats = ['.txt', '.md', '.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.cs', '.go', '.json', '.yml', '.yaml'];
const imageFormats = { '.png': 'png_pipe', '.jpg': 'jpeg_pipe', '.jpeg': 'jpeg_pipe', '.webp': 'webp_pipe',
  '.gif': 'gif', '.bmp': 'bmp_pipe', '.tif': 'tiff_pipe', '.tiff': 'tiff_pipe' };
const audioFormats = { '.wav': 'wav', '.mp3': 'mp3', '.m4a': 'mov', '.aac': 'aac', '.flac': 'flac',
  '.ogg': 'ogg', '.oga': 'ogg', '.opus': 'ogg', '.aif': 'aiff', '.aiff': 'aiff' };
const videoFormats = { '.mp4': 'mov', '.mov': 'mov', '.webm': 'matroska', '.mkv': 'matroska',
  '.avi': 'avi', '.m4v': 'mov', '.mpg': 'mpeg', '.mpeg': 'mpeg', '.3gp': 'mov' };
const attachmentFormats = { documents: ['.pdf', ...textFormats], images: Object.keys(imageFormats),
  audio: Object.keys(audioFormats), video: Object.keys(videoFormats) };
const allowedExtensions = new Set(Object.values(attachmentFormats).flat());
const run = promisify(execFile);

function attachmentExtension(file) {
  if (!file || typeof file.name !== 'string' || !/^[^/\\:\x00-\x1f\x7f]{1,180}$/u.test(file.name)) {
    throw new Error('Nome de arquivo inválido.');
  }
  const ext = path.extname(file.name).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    throw new Error(`Formato não suportado: ${file.name}. Consulte “Formatos suportados” no formulário.`);
  }
  return ext;
}

const imageSignatures = { '.png': '89504e470d0a1a0a', '.jpg': 'ffd8ff', '.jpeg': 'ffd8ff' };

function checkImage(ext, bytes, name) {
  const signature = imageSignatures[ext];
  if (signature && !bytes.toString('hex', 0, signature.length / 2).startsWith(signature)) {
    throw new Error(`A assinatura da imagem não corresponde ao formato: ${name}.`);
  }
}

function decodeAttachment(file) {
  const ext = attachmentExtension(file);
  if (typeof file.base64 !== 'string' || file.base64.length > Math.ceil(MAX_UPLOAD / 3) * 4) {
    throw new Error('Arquivo excede o limite de 12 MiB.');
  }
  const bytes = Buffer.from(file.base64, 'base64');
  if (!bytes.length || bytes.length > MAX_UPLOAD || bytes.toString('base64') !== file.base64) {
    throw new Error('Arquivo vazio, inválido ou acima do limite de 12 MiB.');
  }
  checkImage(ext, bytes, file.name);
  return { name: file.name, ext, bytes };
}

async function convertAttachment(ext, bytes, name) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codelore-ingest-'));
  const input = path.join(dir, `input${ext}`);
  try {
    await fs.writeFile(input, bytes, { flag: 'wx' });
    let text = '';
    let note;
    let emptyAudio = false;
    const signal = AbortSignal.timeout(120000);
    for await (const part of readAttachmentChunks({ name, ext, input }, dir, signal)) {
      if (part.image) return part;
      if (part.emptyAudio) { emptyAudio = true; continue; }
      if (note && part.note !== note) text += '\n\n';
      text += part.text;
      note = part.note;
      if (text.length > MAX_SOURCE) throw new Error('As fontes ultrapassam 40.000 caracteres de texto somados. Divida a fonte.');
    }
    if (emptyAudio && !text) throw new Error(`Nenhuma fala foi transcrita de ${name}.`);
    return { text: text.trim(), ...(Object.hasOwn(videoFormats, ext) && { note: 'Transcrição do áudio; cenas não foram interpretadas visualmente.' }) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function convertFile(input, output, dir, seconds, signal) {
  const executable = process.env.CODELORE_DOCLING_EXE;
  const artifacts = process.env.CODELORE_DOCLING_MODELS;
  if (!executable || !path.isAbsolute(executable) || !artifacts || !path.isAbsolute(artifacts)) {
    throw new Error('Configure os caminhos absolutos do executável Docling e dos modelos locais no README.');
  }
  if (process.platform === 'win32' && path.extname(executable).toLowerCase() !== '.exe') {
    throw new Error('No Windows, selecione o executável .exe do Docling.');
  }
  const args = ['convert', '--to', 'md', '--image-export-mode', 'placeholder', '--output-file', output, '--artifacts-path', artifacts, '--document-timeout', String(seconds - 30), '--abort-on-error'];
  if (path.extname(input) !== '.pdf') args.push('--asr-model', 'whisper_tiny_native');
  try {
    await run(executable, [...args, input], {
      cwd: dir, signal, timeout: seconds * 1000, maxBuffer: 1024 * 1024, windowsHide: true,
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        TEMP: dir, TMP: dir, HOME: dir, USERPROFILE: dir,
        HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTHONUTF8: '1'
      }
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (path.extname(input) !== '.pdf' && /ASR conversion resulted in an empty document/.test(error.stderr || '')) {
      return false;
    }
    if (error.code === 'ENOENT') throw new Error('Executável do Docling não encontrado.');
    if (error.killed) throw new Error('A conversão multimodal excedeu o tempo limite.');
    throw new Error('O Docling não conseguiu converter o arquivo. Confira formato, modelos locais e FFmpeg para mídia.');
  }
  return true;
}

function pastedSource(sourceName, source) {
  if (typeof source !== 'string' || source.length > MAX_SOURCE) throw new Error('Texto da fonte inválido ou acima de 40.000 caracteres.');
  if (source.trim() && (typeof sourceName !== 'string' || !sourceName.trim() || sourceName.length > 200 || /[\x00-\x1f\x7f]/.test(sourceName))) {
    throw new Error('Identifique a fonte de texto em até 200 caracteres em uma linha.');
  }
  return source.trim() ? { name: sourceName.trim(), text: source.trim() } : null;
}

async function prepareSources(sourceName, source, attachments = [], convert = convertAttachment) {
  if (!Array.isArray(attachments) || attachments.length > 5) throw new Error('Selecione até cinco arquivos.');
  const pasted = pastedSource(sourceName, source);
  const files = attachments.map(decodeAttachment);
  if (files.reduce((sum, file) => sum + file.bytes.length, 0) > MAX_UPLOAD) throw new Error('O conjunto de arquivos excede 12 MiB.');
  const sources = pasted ? [pasted] : [];
  for (const { name, ext, bytes } of files) {
    let part;
    if (textFormats.includes(ext)) {
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim(); }
      catch { throw new Error(`Salve ${name} em UTF-8 antes de anexá-lo.`); }
      part = { text };
    } else {
      part = await convert(ext, bytes, name);
    }
    if (!part.image && (!part.text || part.text.includes('\0'))) throw new Error(`Nenhum texto válido encontrado em ${name}.`);
    sources.push({ name, ...part });
    if (sources.reduce((sum, item) => sum + (item.text?.length || 0), 0) > MAX_SOURCE) {
      throw new Error('As fontes ultrapassam 40.000 caracteres de texto somados. Divida os insumos.');
    }
  }
  if (!sources.length) throw new Error('Informe um texto ou selecione pelo menos um arquivo.');
  return sources.map((item, index) => ({ id: `F${index + 1}`, ...item }));
}

async function receiveAttachments(stream, dir) {
  let header = Buffer.alloc(0);
  let metadata;
  let files;
  let index = 0;
  let remaining = 0;
  let handle;
  try {
    for await (let chunk of stream.iterator({ destroyOnReturn: false })) {
      if (!metadata) {
        const newline = chunk.indexOf(10);
        const length = newline < 0 ? chunk.length : newline;
        if (header.length + length > 250000) throw new Error('Metadados dos anexos excedem o limite.');
        header = Buffer.concat([header, chunk.subarray(0, length)]);
        if (newline < 0) continue;
        try { metadata = JSON.parse(header.toString('utf8')); }
        catch { throw new Error('Metadados dos anexos inválidos.'); }
        if (!Array.isArray(metadata?.files) || metadata.files.length > 5) throw new Error('Selecione até cinco arquivos.');
        files = metadata.files.map((file, i) => {
          const ext = attachmentExtension(file);
          if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_FILE) {
            throw Object.assign(new Error('Cada arquivo deve ter entre 1 byte e 200 MB.'), { status: 413 });
          }
          return { name: file.name, ext, size: file.size, input: path.join(dir, `input-${i}${ext}`) };
        });
        chunk = chunk.subarray(newline + 1);
      }
      while (chunk.length) {
        if (index === files.length) throw new Error('O corpo excede o tamanho declarado dos anexos.');
        if (!handle) {
          remaining = files[index].size;
          handle = await fs.open(files[index].input, 'wx', 0o600);
        }
        const length = Math.min(remaining, chunk.length);
        await handle.writeFile(chunk.subarray(0, length));
        remaining -= length;
        chunk = chunk.subarray(length);
        if (!remaining) {
          await handle.close();
          handle = null;
          index++;
        }
      }
    }
    if (!metadata || index !== files.length) throw new Error('Envio de anexos incompleto.');
    return { files, pasted: pastedSource(metadata.sourceName, metadata.source ?? '') };
  } finally {
    if (handle) await handle.close();
  }
}

async function* readTextChunks(input, name) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const bytes of createReadStream(input, { highWaterMark: 2100 })) {
    let text;
    try { text = decoder.decode(bytes, { stream: true }); }
    catch { throw new Error(`Salve ${name} em UTF-8 antes de anexá-lo.`); }
    if (text.includes('\0')) throw new Error(`Texto inválido em ${name}.`);
    if (text.trim()) yield { text };
  }
  try { decoder.decode(); }
  catch { throw new Error(`Salve ${name} em UTF-8 antes de anexá-lo.`); }
}

async function prepareMedia({ name, ext, input }, dir, signal, frame) {
  const video = Object.hasOwn(videoFormats, ext);
  const format = imageFormats[ext] || audioFormats[ext] || videoFormats[ext];
  const output = `${input}${frame ? '.jpg' : '-%03d.wav'}`;
  try {
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe',
      ...(format === 'mov' ? ['-enable_drefs', '0'] : []),
      ...(frame ? ['-max_pixels', '40000000'] : []), '-f', format, '-i', input,
      ...(frame ? ['-map', video ? '0:V:0' : '0:v:0', '-frames:v', '1', '-vf',
        'scale=1024:1024:force_original_aspect_ratio=decrease', '-update', '1']
        : ['-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-t', '14401', '-f', 'segment', '-segment_time', '300']), output],
    { cwd: dir, signal, timeout: 900000, maxBuffer: 1024 * 1024, windowsHide: true });
  } catch (error) {
    signal?.throwIfAborted();
    if (video && !frame && /Stream map .* matches no streams/i.test(error.stderr || '')) return;
    if (error.code === 'ENOENT') throw new Error('FFmpeg não encontrado. Inicie com npm start.');
    if (error.killed) throw new Error(`FFmpeg excedeu o tempo de processamento de ${name}.`);
    throw new Error(`Não foi possível ler ${name}. Verifique se o arquivo abre normalmente e se usa um codec compatível.`);
  }
  return output;
}

function formatTime(seconds) {
  const total = Math.round(seconds);
  return `${String(Math.floor(total / 3600)).padStart(2, '0')}:${String(Math.floor(total / 60) % 60).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

async function sampleVideo(file, dir, signal) {
  const { name, ext, input } = file;
  const format = videoFormats[ext];
  let duration;
  try {
    const result = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe',
      ...(format === 'mov' ? ['-enable_drefs', '0'] : []), '-f', format, '-i', input,
      '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1'],
    { cwd: dir, signal, timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true });
    duration = Number(result.stdout.trim());
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'ENOENT') throw new Error('FFprobe não encontrado. Inicie com npm start.');
    throw new Error(`Não foi possível determinar a duração de ${name}. Verifique se o vídeo está íntegro.`);
  }
  if (!Number.isFinite(duration) || duration <= 0 || duration > 4 * 60 * 60) {
    throw new Error(`${name} precisa ter duração válida de até quatro horas.`);
  }
  const rate = Math.min(1, (MAX_VIDEO_FRAMES - 1) / duration);
  const prefix = `${path.basename(input)}-frame-`;
  const output = `${prefix}%03d.jpg`;
  try {
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe',
      ...(format === 'mov' ? ['-enable_drefs', '0'] : []), '-f', format, '-i', input,
      '-vf', `fps=${rate},scale=768:768:force_original_aspect_ratio=decrease`,
      '-frames:v', String(MAX_VIDEO_FRAMES), '-q:v', '4', output],
    { cwd: dir, signal, timeout: 900000, maxBuffer: 1024 * 1024, windowsHide: true });
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'ENOENT') throw new Error('FFmpeg não encontrado. Inicie com npm start.');
    if (error.killed) throw new Error(`A amostragem de quadros excedeu o tempo limite para ${name}.`);
    throw new Error(`Não foi possível amostrar os quadros de ${name}. Confira o codec de vídeo.`);
  }
  const names = (await fs.readdir(dir)).filter(entry => entry.startsWith(prefix) && entry.endsWith('.jpg')).sort();
  if (!names.length) throw new Error(`Nenhum quadro foi extraído de ${name}.`);
  const frames = await Promise.all(names.map(async (entry, index) => ({
    time: formatTime(index / rate),
    image: (await fs.readFile(path.join(dir, entry))).toString('base64')
  })));
  return frames;
}

async function* readAttachmentChunks(file, dir, signal) {
  const { name, ext, input } = file;
  if (textFormats.includes(ext)) {
    yield* readTextChunks(input, name);
    return;
  }
  if (ext === '.pdf') {
    const output = `${input}.md`;
    await convertFile(input, output, dir, 1800, signal);
    yield* readTextChunks(output, name);
    return;
  }
  if (Object.hasOwn(imageFormats, ext)) {
    if (Object.hasOwn(imageSignatures, ext)) {
      const handle = await fs.open(input, 'r');
      const signature = Buffer.alloc(8);
      try { await handle.read(signature); } finally { await handle.close(); }
      checkImage(ext, signature, name);
    }
    const output = await prepareMedia(file, dir, signal, true);
    yield { image: (await fs.readFile(output)).toString('base64') };
    return;
  }
  const video = Object.hasOwn(videoFormats, ext);
  const extracted = await prepareMedia(file, dir, signal, false);
  const prefix = `${path.basename(input)}-`;
  const segments = extracted ? (await fs.readdir(dir)).filter(file => file.startsWith(prefix) && file.endsWith('.wav')).sort() : [];
  const sizes = await Promise.all(segments.map(async file => (await fs.stat(path.join(dir, file))).size));
  // Allow for WAV headers when measuring 16-bit mono PCM at 16 kHz.
  if (sizes.reduce((sum, size) => sum + size, 0) > 14400 * 32000 + 8192) {
    throw new Error(`${name} excede quatro horas de áudio. Divida a gravação.`);
  }
  let transcribed = false;
  for (const [index, filename] of segments.entries()) {
    const segment = path.join(dir, filename);
    const transcript = `${segment}.md`;
    if (await convertFile(segment, transcript, dir, 900, signal)) {
      for await (const part of readTextChunks(transcript, name)) {
        transcribed = true;
        yield { ...part, note: `Transcrição de áudio a partir de ${index * 5} min${video ? '; cenas não analisadas.' : '.'}` };
      }
      await fs.unlink(transcript);
    } else {
      yield { emptyAudio: true };
    }
    await fs.unlink(segment);
  }
  if (video) {
    const frames = await sampleVideo(file, dir, signal);
    for (let offset = 0; offset < frames.length; offset += VIDEO_FRAME_BATCH) {
      const batch = frames.slice(offset, offset + VIDEO_FRAME_BATCH);
      yield {
        images: batch.map(frame => frame.image),
        frameCount: batch.length,
        text: `Analise estes quadros em ordem temporal. Horários: ${batch.map(frame => frame.time).join(', ')}.`,
        note: `Análise visual de ${frames.length} quadros amostrados ao longo de todo o vídeo; cenas entre quadros podem não aparecer.`
      };
    }
  } else if (!segments.length) {
    yield { emptyAudio: true };
  }
}

module.exports = { MAX_UPLOAD, attachmentFormats, receiveAttachments, readAttachmentChunks, prepareSources };
