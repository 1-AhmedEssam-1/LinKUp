// Builds docs/design/report.html from the template + committed benchmark
// results, then prints docs/DesignReport.pdf with headless Edge.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('@playwright/test');

const ROOT = path.resolve(__dirname, '../..');
const OUT = __dirname;
const data = require(path.join(ROOT, 'docs/benchmarks/native/results.json'));

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const min = values => Math.min(...values);
const max = values => Math.max(...values);
const round = (value, places = 2) => Number(value.toFixed(places));
const fmt = (value, places = 2) => round(value, places).toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places });
const reps = data.repetitions;

const HTTP = '#e0912f', WS = '#2563eb';
const INK = '#17222f', MUTED = '#5b6b7d', LINE = '#d9e3ef';

const perProtocol = (pick) => ({
  http: reps.map(rep => pick(rep.private.http)),
  websocket: reps.map(rep => pick(rep.private.websocket)),
});

const latency = perProtocol(item => item.latency);
const throughput = perProtocol(item => item.throughput);
const scaled = (protocol, clients) => reps.map(rep =>
  rep.scalability[protocol].find(row => row.clients === clients));

const stats = {
  http: {
    avg: latency.http.map(item => item.averageMs), p95: latency.http.map(item => item.p95Ms),
    rate: throughput.http.map(item => item.messagesPerSecond),
    bytes: throughput.http.map(item => item.bytesPerSecond),
    failures: latency.http.reduce((sum, item) => sum + item.failed, 0) + throughput.http.reduce((sum, item) => sum + item.failed, 0),
  },
  websocket: {
    avg: latency.websocket.map(item => item.averageMs), p95: latency.websocket.map(item => item.p95Ms),
    rate: throughput.websocket.map(item => item.messagesPerSecond),
    bytes: throughput.websocket.map(item => item.bytesPerSecond),
    failures: latency.websocket.reduce((sum, item) => sum + item.failed, 0) + throughput.websocket.reduce((sum, item) => sum + item.failed, 0),
  },
};

const group = {
  http: { recipient: reps.map(rep => rep.group.http.recipientDelivery.averageMs),
    recipientP95: reps.map(rep => rep.group.http.recipientDelivery.p95Ms),
    all: reps.map(rep => rep.group.http.allRecipients.averageMs),
    ack: reps.map(rep => rep.group.http.ack.averageMs),
    rate: reps.map(rep => rep.group.http.completeMessagesPerSecond),
    delivered: reps.reduce((sum, rep) => sum + rep.group.http.receivedDeliveries, 0),
    expected: reps.reduce((sum, rep) => sum + rep.group.http.expectedDeliveries, 0),
    failures: reps.reduce((sum, rep) => sum + rep.group.http.failedMessages + rep.group.http.missingDeliveries + rep.group.http.duplicateDeliveries, 0) },
  websocket: { recipient: reps.map(rep => rep.group.websocket.recipientDelivery.averageMs),
    recipientP95: reps.map(rep => rep.group.websocket.recipientDelivery.p95Ms),
    all: reps.map(rep => rep.group.websocket.allRecipients.averageMs),
    ack: reps.map(rep => rep.group.websocket.ack.averageMs),
    rate: reps.map(rep => rep.group.websocket.completeMessagesPerSecond),
    delivered: reps.reduce((sum, rep) => sum + rep.group.websocket.receivedDeliveries, 0),
    expected: reps.reduce((sum, rep) => sum + rep.group.websocket.expectedDeliveries, 0),
    failures: reps.reduce((sum, rep) => sum + rep.group.websocket.failedMessages + rep.group.websocket.missingDeliveries + rep.group.websocket.duplicateDeliveries, 0) },
};
const totalFailures = data.totalFailures;

// ---------- SVG chart helpers ----------
const esc = text => String(text).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const svgOpen = (width, height) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="Segoe UI, Arial, sans-serif">`;

function barChart({ title, unit, categories, series, maxValue, width = 340, height = 206 }) {
  const m = { left: 44, right: 8, top: 26, bottom: 32 };
  const pw = width - m.left - m.right, ph = height - m.top - m.bottom;
  const y = value => m.top + ph - (value / maxValue) * ph;
  const groupWidth = pw / categories.length;
  const barWidth = Math.min(46, groupWidth * 0.3);
  let svg = svgOpen(width, height);
  svg += `<text x="${m.left}" y="14" font-size="11" font-weight="700" fill="${INK}">${esc(title)}</text>`;
  const legendX = width - m.right - series.length * 78;
  series.forEach((item, index) => {
    svg += `<rect x="${legendX + index * 78}" y="7" width="9" height="9" rx="2" fill="${item.color}"/>`;
    svg += `<text x="${legendX + index * 78 + 13}" y="15" font-size="9.5" fill="${MUTED}">${esc(item.name)}</text>`;
  });
  for (let step = 0; step <= 4; step++) {
    const value = maxValue * step / 4;
    svg += `<line x1="${m.left}" y1="${y(value)}" x2="${width - m.right}" y2="${y(value)}" stroke="${LINE}" stroke-width="1"/>`;
    svg += `<text x="${m.left - 6}" y="${y(value) + 3}" text-anchor="end" font-size="9" fill="${MUTED}">${fmt(value, 0)}</text>`;
  }
  categories.forEach((category, groupIndex) => {
    const start = m.left + groupIndex * groupWidth + (groupWidth - series.length * barWidth - (series.length - 1) * 6) / 2;
    series.forEach((item, seriesIndex) => {
      const value = item.values[groupIndex];
      const x = start + seriesIndex * (barWidth + 6);
      const top = y(value);
      svg += `<rect x="${x}" y="${top}" width="${barWidth}" height="${m.top + ph - top}" rx="3" fill="${item.color}"/>`;
      svg += `<text x="${x + barWidth / 2}" y="${top - 4}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${INK}">${fmt(value)}</text>`;
    });
    svg += `<text x="${m.left + groupIndex * groupWidth + groupWidth / 2}" y="${height - 10}" text-anchor="middle" font-size="9.5" fill="${INK}">${esc(category)}</text>`;
  });
  svg += `<text x="10" y="${m.top + ph / 2}" transform="rotate(-90 10 ${m.top + ph / 2})" text-anchor="middle" font-size="9" fill="${MUTED}">${esc(unit)}</text>`;
  return svg + '</svg>';
}

function lineChart({ title, unit, xLabels, series, maxValue, width = 340, height = 206 }) {
  const m = { left: 44, right: 14, top: 28, bottom: 32 };
  const pw = width - m.left - m.right, ph = height - m.top - m.bottom;
  const x = index => m.left + (index / Math.max(1, xLabels.length - 1)) * pw;
  const y = value => m.top + ph - (value / maxValue) * ph;
  let svg = svgOpen(width, height);
  svg += `<text x="${m.left}" y="14" font-size="11" font-weight="700" fill="${INK}">${esc(title)}</text>`;
  const legendX = width - m.right - series.length * 78;
  series.forEach((item, index) => {
    svg += `<rect x="${legendX + index * 78}" y="7" width="9" height="9" rx="2" fill="${item.color}"/>`;
    svg += `<text x="${legendX + index * 78 + 13}" y="15" font-size="9.5" fill="${MUTED}">${esc(item.name)}</text>`;
  });
  for (let step = 0; step <= 4; step++) {
    const value = maxValue * step / 4;
    svg += `<line x1="${m.left}" y1="${y(value)}" x2="${width - m.right}" y2="${y(value)}" stroke="${LINE}" stroke-width="1"/>`;
    svg += `<text x="${m.left - 6}" y="${y(value) + 3}" text-anchor="end" font-size="9" fill="${MUTED}">${fmt(value, 0)}</text>`;
  }
  xLabels.forEach((label, index) => {
    svg += `<text x="${x(index)}" y="${height - 10}" text-anchor="middle" font-size="9.5" fill="${INK}">${esc(label)}</text>`;
  });
  series.forEach(item => {
    const points = item.values.map((value, index) => `${x(index)},${y(value)}`).join(' ');
    svg += `<polyline points="${points}" fill="none" stroke="${item.color}" stroke-width="2.4" stroke-linejoin="round"/>`;
    item.values.forEach((value, index) => {
      svg += `<circle cx="${x(index)}" cy="${y(value)}" r="3.6" fill="#fff" stroke="${item.color}" stroke-width="2"/>`;
      svg += `<text x="${x(index)}" y="${y(value) - 8}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${INK}">${fmt(value, value < 20 ? 1 : 0)}</text>`;
    });
  });
  svg += `<text x="10" y="${m.top + ph / 2}" transform="rotate(-90 10 ${m.top + ph / 2})" text-anchor="middle" font-size="9" fill="${MUTED}">${esc(unit)}</text>`;
  return svg + '</svg>';
}

function groupChart() {
  const width = 680, height = 168, m = { left: 148, right: 96, top: 34, bottom: 30 };
  const pw = width - m.left - m.right;
  const x = value => m.left + (Math.log10(Math.max(1, value)) / 3) * pw;
  const rows = [
    { label: 'HTTP short polling', value: mean(group.http.recipient), color: HTTP },
    { label: 'WebSocket push', value: mean(group.websocket.recipient), color: WS },
  ];
  let svg = svgOpen(width, height);
  svg += `<text x="${m.left}" y="14" font-size="11" font-weight="700" fill="${INK}">Average recipient delivery time (lower is better)</text>`;
  for (const tick of [1, 10, 100, 1000]) {
    svg += `<line x1="${x(tick)}" y1="${m.top}" x2="${x(tick)}" y2="${height - m.bottom}" stroke="${LINE}" stroke-width="1"/>`;
    svg += `<text x="${x(tick)}" y="${height - 12}" text-anchor="middle" font-size="9" fill="${MUTED}">${tick} ms</text>`;
  }
  svg += `<line x1="${x(400)}" y1="${m.top - 2}" x2="${x(400)}" y2="${height - m.bottom}" stroke="${HTTP}" stroke-width="1.2" stroke-dasharray="4 3"/>`;
  svg += `<text x="${x(400) + 4}" y="${m.top - 8}" font-size="8.5" fill="${HTTP}">poll interval 400 ms</text>`;
  rows.forEach((row, index) => {
    const top = m.top + 10 + index * 46;
    svg += `<text x="${m.left - 10}" y="${top + 17}" text-anchor="end" font-size="10.5" fill="${INK}">${esc(row.label)}</text>`;
    svg += `<rect x="${m.left}" y="${top}" width="${Math.max(2, x(row.value) - m.left)}" height="26" rx="4" fill="${row.color}"/>`;
    svg += `<text x="${x(row.value) + 8}" y="${top + 17}" font-size="10.5" font-weight="700" fill="${INK}">${fmt(row.value, row.value < 10 ? 2 : 1)} ms</text>`;
  });
  svg += `<text x="10" y="${height / 2}" transform="rotate(-90 10 ${height / 2})" text-anchor="middle" font-size="9" fill="${MUTED}">log scale</text>`;
  return svg + '</svg>';
}

function cards() {
  const httpRate = mean(stats.http.rate), wsRate = mean(stats.websocket.rate);
  const httpP95 = mean(stats.http.p95), wsP95 = mean(stats.websocket.p95);
  const httpGroup = mean(group.http.recipient), wsGroup = mean(group.websocket.recipient);
  const speedup = httpGroup / wsGroup;
  return [
    { label: 'ACK RTT p95 · HTTP / WS', value: `${fmt(httpP95)} / ${fmt(wsP95)} ms`, note: '30 samples per protocol per run; three runs' },
    { label: 'Acknowledged throughput', value: `${fmt(wsRate, 0)} msg/s`, note: `vs ${fmt(httpRate, 0)} msg/s over HTTP · 256-byte payload` },
    { label: 'Group delivery · HTTP / WS', value: `${fmt(httpGroup, 0)} / ${fmt(wsGroup, 1)} ms`, note: `≈ ${fmt(speedup, 0)}× faster fan-out; 4-member group` },
    { label: 'Failed attempts & missing deliveries', value: String(totalFailures), note: `${group.http.delivered}/${group.http.expected} delivered per protocol · 3 runs` },
  ].map(item => `<div class="stat"><span>${item.label}</span><b>${item.value}</b><small>${item.note}</small></div>`).join('\n');
}

function resultsTable() {
  const row = (name, key, color) => {
    const s = stats[key];
    return `<tr><td><span class="dot" style="background:${color}"></span>${name}</td>
      <td>${fmt(mean(s.avg))} <small>(${fmt(min(s.avg))}–${fmt(max(s.avg))})</small></td>
      <td>${fmt(mean(s.p95))} <small>(${fmt(min(s.p95))}–${fmt(max(s.p95))})</small></td>
      <td>${fmt(mean(s.rate), 0)}</td><td>${fmt(mean(s.bytes) / 1024, 0)} KiB</td><td>${s.failures}</td></tr>`;
  };
  return `<table class="tight num"><thead><tr><th>Private chat</th><th>Avg ACK RTT ms<br><small>mean (range)</small></th><th>p95 ACK RTT ms<br><small>mean (range)</small></th><th>ACKed msg/s</th><th>ACKed data/s</th><th>Failures</th></tr></thead><tbody>
    ${row('HTTP short polling', 'http', HTTP)}${row('WebSocket', 'websocket', WS)}</tbody></table>`;
}

function scaleTable() {
  const rows = [1, 4, 8].map(clients => {
    const h = scaled('http', clients), w = scaled('websocket', clients);
    return `<tr><td>${clients}</td><td>${h.reduce((sum, item) => sum + item.acknowledged, 0)}/${h.reduce((sum, item) => sum + item.attempted, 0)}</td>
      <td>${fmt(mean(h.map(item => item.messagesPerSecond)), 0)}</td><td>${fmt(mean(h.map(item => item.p95Ms)))}</td>
      <td>${w.reduce((sum, item) => sum + item.acknowledged, 0)}/${w.reduce((sum, item) => sum + item.attempted, 0)}</td>
      <td>${fmt(mean(w.map(item => item.messagesPerSecond)), 0)}</td><td>${fmt(mean(w.map(item => item.p95Ms)))}</td></tr>`;
  }).join('');
  return `<table class="tight num"><thead><tr><th>Senders</th><th>HTTP ACKed</th><th>HTTP msg/s</th><th>HTTP p95 ms</th><th>WS ACKed</th><th>WS msg/s</th><th>WS p95 ms</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function groupTable() {
  const row = (name, key, color) => {
    const g = group[key];
    return `<tr><td><span class="dot" style="background:${color}"></span>${name}</td>
      <td>${g.delivered}/${g.expected}</td><td>${fmt(mean(g.ack))}</td><td>${fmt(mean(g.recipient), 1)}</td>
      <td>${fmt(mean(g.all), 1)}</td><td>${fmt(mean(g.rate), 1)}</td><td>${g.failures}</td></tr>`;
  };
  return `<table class="tight num"><thead><tr><th>Group chat</th><th>Delivered</th><th>Send ACK ms</th><th>Recipient ms</th><th>All recipients ms</th><th>Group msg/s</th><th>Failures</th></tr></thead><tbody>
    ${row('HTTP short polling', 'http', HTTP)}${row('WebSocket', 'websocket', WS)}</tbody></table>`;
}

function groupFacts() {
  return `<div class="group-facts">
    <div><b style="color:${HTTP}">HTTP short polling</b><span>${fmt(mean(group.http.recipient), 1)} ms mean · ${fmt(mean(group.http.recipientP95), 0)} ms p95</span></div>
    <div><b style="color:${WS}">WebSocket push</b><span>${fmt(mean(group.websocket.recipient), 2)} ms mean · ${fmt(mean(group.websocket.recipientP95), 2)} ms p95</span></div>
  </div>`;
}

const environment = `${data.environment.postgresVersion.split(' on ')[0]} · Node ${data.environment.node} · ${data.environment.cpu} (${data.environment.logicalCpus} threads) · ${data.environment.platform}/${data.environment.arch} · loopback TCP, no TLS`;

const replacements = {
  CARDS: cards(),
  ENV: environment,
  LATENCY_CHART: barChart({
    title: 'Private chat ACK RTT', unit: 'ms', categories: ['average', 'p95'], maxValue: 4,
    series: [
      { name: 'HTTP', color: HTTP, values: [mean(stats.http.avg), mean(stats.http.p95)] },
      { name: 'WebSocket', color: WS, values: [mean(stats.websocket.avg), mean(stats.websocket.p95)] },
    ],
  }),
  THROUGHPUT_CHART: barChart({
    title: 'Acknowledged throughput', unit: 'messages/s', categories: ['HTTP', 'WebSocket'], maxValue: 900,
    series: [{ name: 'msg/s', color: '#0f9d6e', values: [mean(stats.http.rate), mean(stats.websocket.rate)] }],
  }),
  SCALE_CHART: lineChart({
    title: 'Aggregate throughput', unit: 'messages/s', xLabels: ['1', '4', '8'], maxValue: 900,
    series: [
      { name: 'HTTP', color: HTTP, values: [1, 4, 8].map(c => mean(scaled('http', c).map(item => item.messagesPerSecond))) },
      { name: 'WebSocket', color: WS, values: [1, 4, 8].map(c => mean(scaled('websocket', c).map(item => item.messagesPerSecond))) },
    ],
  }),
  SCALE_P95_CHART: lineChart({
    title: 'p95 ACK RTT', unit: 'ms', xLabels: ['1', '4', '8'], maxValue: 20,
    series: [
      { name: 'HTTP', color: HTTP, values: [1, 4, 8].map(c => mean(scaled('http', c).map(item => item.p95Ms))) },
      { name: 'WebSocket', color: WS, values: [1, 4, 8].map(c => mean(scaled('websocket', c).map(item => item.p95Ms))) },
    ],
  }),
  GROUP_CHART: groupChart(),
  GROUP_FACTS: groupFacts(),
  RESULTS_TABLE: resultsTable(),
  SCALE_TABLE: scaleTable(),
  GROUP_TABLE: groupTable(),
};

async function main() {
  await fsp.copyFile(path.join(ROOT, 'frontend/Assets/LOGO.png'), path.join(OUT, 'assets/logo.png'));
  let html = await fsp.readFile(path.join(OUT, 'report.template.html'), 'utf8');
  for (const [key, value] of Object.entries(replacements)) {
    html = html.split(`{{${key}}}`).join(value);
  }
  await fsp.writeFile(path.join(OUT, 'report.html'), html);

  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(path.join(OUT, 'report.html')).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth > 0));
    await page.emulateMedia({ media: 'print' });
    const heights = await page.evaluate(() => [...document.querySelectorAll('section.sheet')]
      .map(sheet => sheet.getBoundingClientRect().height * 25.4 / 96));
    heights.forEach((height, index) => console.log(`sheet ${index + 1}: ${height.toFixed(1)}mm`));
    if (heights.some(height => height > 275)) {
      throw new Error('A sheet exceeds the 275mm printable height; reduce its content before printing.');
    }
    await page.pdf({
      path: path.join(ROOT, 'docs/DesignReport.pdf'),
      format: 'A4', printBackground: true, displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;padding:0 12mm;font-family:Segoe UI,Arial,sans-serif;font-size:8px;color:#6b7a8c;display:flex;justify-content:space-between;">
        <span>LinkUp · CSEN 503 · Winter 2026</span><span>Design report · page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
      margin: { top: '9mm', bottom: '13mm', left: '12mm', right: '12mm' },
    });
  } finally { await browser.close(); }
  console.log('wrote docs/design/report.html and docs/DesignReport.pdf');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
