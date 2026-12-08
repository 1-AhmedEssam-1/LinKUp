import { sendWithRetry } from '/reliability/retry.js';
import { requestJson } from '/browser-common.js';
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_MS = 120000;
export function newVoiceId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function sendVoice(to, blob, durationMs, messageId) {
  if (!blob.size || blob.size > MAX_BYTES) throw new Error('Choose an audio recording up to 5 MiB.');
  return sendWithRetry({ messageId, to }, { timeoutMs: 20000, maxRetries: 2,
    send: (_packet, { signal }) => requestJson(`/api/messages/voice?${new URLSearchParams({ to, messageId, durationMs: String(durationMs) })}`, {
      method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob, signal,
    }, 18000),
  });
}
function error(message, code) { return Object.assign(new Error(message), { code }); }
export function createVoiceRecorder({ onState, onReady, onError } = {}) {
  let recorder, stream, chunks = [], timeout, started = 0, bytes = 0, generation = 0, state = 'idle';
  function notify(value) { state = value; onState?.(value); }
  function release() { clearTimeout(timeout); stream?.getTracks().forEach(track => track.stop()); stream = null; }
  function cancel() {
    generation++; release();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    recorder = null; chunks = []; notify('idle');
  }
  async function start() {
    if (state !== 'idle') return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw error('Phone microphone recording needs HTTPS. Choose an audio recording below, or use localhost on the laptop.', 'SECURE_CONTEXT_REQUIRED');
    }
    if (!window.MediaRecorder) throw error('This browser cannot record here. Choose an audio recording instead.', 'UNSUPPORTED_RECORDING');
    const current = ++generation; notify('requesting');
    try {
      const acquired = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (current !== generation) { acquired.getTracks().forEach(track => track.stop()); return; }
      stream = acquired; chunks = []; bytes = 0;
      const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
        .find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw error('No supported recording format. Choose an audio recording instead.', 'UNSUPPORTED_RECORDING');
      const active = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 }); recorder = active;
      active.addEventListener('dataavailable', event => {
        if (current !== generation) return;
        bytes += event.data.size;
        if (bytes > MAX_BYTES) { cancel(); onError?.(new Error('Recording exceeded 5 MiB and was discarded.')); return; }
        if (event.data.size) chunks.push(event.data);
      });
      active.addEventListener('error', () => {
        if (current !== generation) return;
        cancel(); onError?.(new Error('The microphone recording failed. Please try again.'));
      });
      active.addEventListener('stop', () => {
        if (current !== generation) return;
        const durationMs = Math.min(MAX_MS, Math.max(1, Math.round(performance.now() - started)));
        const blob = new Blob(chunks, { type: active.mimeType });
        release(); recorder = null; chunks = []; notify('idle');
        if (blob.size) onReady?.(blob, durationMs); else onError?.(new Error('The recording was empty. Please try again.'));
      });
      active.start(250); started = performance.now(); notify('recording');
      timeout = setTimeout(stop, MAX_MS);
    } catch (problem) {
      if (current !== generation) return;
      release(); recorder = null; notify('idle');
      throw problem.name === 'NotAllowedError' ? error('Microphone permission was denied. Allow it in your browser or choose an audio recording.', 'MICROPHONE_DENIED') : problem;
    }
  }
  function stop() { if (recorder?.state === 'recording') { notify('stopping'); recorder.stop(); } }
  return { start, stop, cancel, get state() { return state; } };
}
export async function prepareAudioFile(file) {
  if (!file || !file.size || file.size > MAX_BYTES) throw new Error('Choose an audio recording up to 5 MiB.');
  const aliases = { 'audio/x-m4a': 'audio/mp4', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/mp3': 'audio/mpeg' };
  const extensions = { webm: 'audio/webm', m4a: 'audio/mp4', mp4: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', mp3: 'audio/mpeg' };
  let mime = file.type.split(';')[0].toLowerCase(); mime = aliases[mime] || mime || extensions[file.name.split('.').pop().toLowerCase()];
  if (!Object.values(extensions).includes(mime)) throw new Error('Choose a WebM, MP4/M4A, Ogg, WAV or MP3 recording.');
  const blob = new Blob([file], { type: mime });
  const url = URL.createObjectURL(blob);
  try {
    const durationMs = await new Promise((resolve, reject) => {
      const audio = new Audio(); const timer = setTimeout(() => finish(new Error('Could not read that recording.')), 8000);
      function finish(problem, duration) {
        clearTimeout(timer); audio.removeAttribute('src'); audio.load();
        if (problem) reject(problem); else resolve(duration);
      }
      audio.addEventListener('loadedmetadata', () => finish(null, Number.isFinite(audio.duration) ? Math.max(1, Math.round(audio.duration * 1000)) : 0), { once: true });
      audio.addEventListener('error', () => finish(new Error('This browser cannot play that audio format.')), { once: true });
      audio.preload = 'metadata'; audio.src = url;
    });
    if (durationMs > MAX_MS) throw new Error('Choose a recording of two minutes or less.');
    return { blob, durationMs };
  } finally { URL.revokeObjectURL(url); }
}
