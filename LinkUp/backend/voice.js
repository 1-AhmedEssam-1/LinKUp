const { createHash } = require('node:crypto');
const { UUID, fail } = require('../network/packet');
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_DURATION_MS = 120000;
const aliases = { 'audio/x-m4a': 'audio/mp4', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/mp3': 'audio/mpeg' };
function normalizeMime(value = '') {
  const mime = value.split(';')[0].trim().toLowerCase();
  return aliases[mime] || mime;
}
function validateAudio(bytes, rawMime) {
  const mime = normalizeMime(rawMime);
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw fail('The recording is empty');
  if (bytes.length > MAX_AUDIO_BYTES) throw fail('Voice recordings must be at most 5 MiB', 413);
  const matches = {
    'audio/webm': bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
    'audio/mp4': bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp',
    'audio/ogg': bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS',
    'audio/wav': bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE',
    'audio/mpeg': bytes.length >= 3 && (bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)),
  };
  if (!Object.hasOwn(matches, mime)) throw fail('Use a WebM, MP4/M4A, Ogg, WAV or MP3 audio recording', 415);
  if (!matches[mime]) throw fail('The recording does not match its audio format');
  return { bytes, mimeType: mime, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}
async function readVoiceUpload(request, url) {
  const to = url.searchParams.get('to');
  const messageId = url.searchParams.get('messageId');
  const duration = url.searchParams.get('durationMs') ?? '0';
  if (!UUID.test(to || '')) { request.resume(); throw fail('Recipient must be a user UUID'); }
  if (!messageId || !messageId.trim() || messageId.length > 128 || messageId.includes('\0')) { request.resume(); throw fail('A valid messageId is required'); }
  if (!/^\d+$/.test(duration) || Number(duration) > MAX_DURATION_MS) { request.resume(); throw fail('Voice recordings may be at most two minutes'); }
  if (Number(request.headers['content-length']) > MAX_AUDIO_BYTES) { request.resume(); throw fail('Voice recordings must be at most 5 MiB', 413); }
  let size = 0; const chunks = [];
  for await (const chunk of request) { size += chunk.length; if (size <= MAX_AUDIO_BYTES) chunks.push(chunk); }
  if (size > MAX_AUDIO_BYTES) throw fail('Voice recordings must be at most 5 MiB', 413);
  return { type: 'chat', kind: 'voice', to: to.toLowerCase(), messageId, text: 'Voice message',
    audio: { ...validateAudio(Buffer.concat(chunks), request.headers['content-type']), durationMs: Number(duration) } };
}
function serveAudio(request, response, audio) {
  const size = audio.bytes.length;
  const extension = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/mpeg': 'mp3' }[audio.mimeType];
  const headers = { 'Content-Type': audio.mimeType, 'Content-Length': size, 'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename="voice-message.${extension}"` };
  let start = 0, end = size - 1, status = 200;
  if (request.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
    let valid = Boolean(match && (match[1] || match[2]));
    if (valid) {
      if (!match[1]) { const suffix = Number(match[2]); valid = Number.isSafeInteger(suffix) && suffix > 0; start = Math.max(0, size - suffix); }
      else { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1; }
      valid &&= Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start < size && end >= start;
    }
    if (!valid) { response.writeHead(416, { 'Content-Range': `bytes */${size}` }); return response.end(); }
    status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${size}`; headers['Content-Length'] = end - start + 1;
  }
  response.writeHead(status, headers);
  response.end(request.method === 'HEAD' ? undefined : audio.bytes.subarray(start, end + 1));
}
module.exports = { readVoiceUpload, validateAudio, normalizeMime, serveAudio, MAX_AUDIO_BYTES, MAX_DURATION_MS };
