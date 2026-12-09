import { requestJson } from '/browser-common.js';

const dialog = document.getElementById('metricsDialog');
const toggle = document.getElementById('metricsToggle');
const status = document.getElementById('metricsStatus');
const values = document.getElementById('metricsValues');
let timer, controller, generation = 0;
const number = value => Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 });
const uptime = seconds => `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s`;
const fields = [
  ['activeConnections', 'Active connections', number],
  ['webSocketConnections', 'WebSocket connections', number],
  ['httpPollingClients', 'HTTP polling sessions', number],
  ['acceptedMessages', 'Messages stored', number],
  ['acceptedMessagesPerSecond', 'Messages / second', number],
  ['duplicateRetries', 'Duplicate retries avoided', number],
  ['failedSends', 'Failed storage attempts', number],
  ['averageProcessingMs', 'Average processing time', value => value == null ? 'No samples yet' : `${number(value)} ms`],
  ['memoryRssMiB', 'Server memory', value => `${number(value)} MiB`],
  ['uptimeSeconds', 'Server uptime', uptime],
];
function cancel() { generation++; clearTimeout(timer); controller?.abort(); }
async function refresh(current) {
  if (!dialog.open || current !== generation) return;
  if (document.visibilityState !== 'hidden') {
    controller = new AbortController();
    try {
      const metrics = await requestJson('/api/metrics', { signal: controller.signal });
      if (!dialog.open || current !== generation) return;
      values.replaceChildren();
      for (const [key, label, format] of fields) {
        const card = document.createElement('div');
        const term = document.createElement('dt'), value = document.createElement('dd');
        term.textContent = label; value.dataset.metric = key; value.textContent = format(metrics[key]);
        card.append(term, value); values.append(card);
      }
      status.textContent = `Live · updated ${new Date().toLocaleTimeString()}`;
    } catch (error) {
      if (current !== generation || !dialog.open) return;
      status.textContent = error.code === 'AUTH_ERROR' ? 'Sign in again to view statistics.' : 'Connection lost. Displayed values may be outdated; retrying…';
      if (error.code === 'AUTH_ERROR') return;
    }
  }
  if (dialog.open && current === generation) timer = setTimeout(() => refresh(current), 1000);
}
toggle.addEventListener('click', () => {
  cancel(); values.replaceChildren(); status.textContent = 'Loading statistics…';
  dialog.showModal(); refresh(generation);
});
document.getElementById('closeMetrics').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => { cancel(); toggle.focus(); });
window.addEventListener('pagehide', cancel);
