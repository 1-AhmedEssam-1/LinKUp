import { connectToServer } from '/client-connection.js';
import { connectThroughHttp } from '/http-client-connection.js';
import { requestJson } from '/browser-common.js';
const element = id => document.getElementById(id);
const protocol = new URL(location.href).searchParams.get('protocol') === 'http' ? 'http' : 'websocket';
element('protocol').value = protocol;
let me;
try { me = await requestJson('/api/auth/me'); }
catch (error) {
  if (error.code === 'AUTH_ERROR') location.assign('/signin');
  else element('status').textContent = 'Server unavailable. Refresh to retry.';
  throw error;
}
element('client-id').textContent = `${me.user.username} (${me.clientId})`;
const chats = new Map();
const names = new Map();
let sending = false;
function log(text) {
  element('events').textContent = (element('events').textContent + text + '\n').split('\n').slice(-30).join('\n');
}
function updateButton() { element('send').disabled = sending || !connection.isConnected(); }
function render() {
  element('chat').replaceChildren();
  const selected = element('recipient').value.trim();
  const messages = [...(chats.get(selected)?.values() || [])].sort((a, b) => a.id - b.id);
  for (const message of messages) {
    const item = document.createElement('li');
    item.textContent = `${message.from === me.clientId ? 'Sent' : 'Received'}: ${message.text}`;
    element('chat').append(item);
  }
  element('contacts').replaceChildren();
  for (const [id, name] of names) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = name;
    button.addEventListener('click', () => { element('recipient').value = id; loadHistory(); });
    element('contacts').append(button);
  }
}
function record(message) {
  const peer = message.from === me.clientId ? message.to : message.from;
  if (!chats.has(peer)) chats.set(peer, new Map());
  chats.get(peer).set(message.id, message);
  if (!names.has(peer)) names.set(peer, peer);
}
async function loadHistory() {
  const peer = element('recipient').value.trim(); render();
  if (!/^[a-f0-9-]{36}$/i.test(peer)) return;
  try {
    const result = await requestJson(`/api/messages?peer=${encodeURIComponent(peer)}`);
    for (const message of result.messages) record(message);
    render();
  } catch (error) { log(error.message); }
}
async function refreshContacts() {
  try {
    const result = await requestJson('/api/users');
    for (const user of result.users) names.set(user.id, user.username);
    render();
  } catch (error) { log(error.message); }
}
const connect = protocol === 'http' ? connectThroughHttp : connectToServer;
const connection = connect({
  onOpen() { element('status').textContent = `Connected through ${protocol}`; updateButton(); },
  onClose() { element('status').textContent = 'Disconnected; reconnecting automatically'; updateButton(); },
  onError(error) {
    log(`${error.code || 'ERROR'}: ${error.message}`);
    if (error.code === 'AUTH_ERROR') location.assign('/signin');
  },
  onPacket(packet) {
    if (packet.type === 'welcome') log(`Signed in as ${packet.user.username}`);
    else if (packet.type === 'metrics') element('metrics').textContent = JSON.stringify(packet, null, 2);
    else if (packet.type === 'chat') {
      if (!element('recipient').value) element('recipient').value = packet.from;
      record(packet); render();
    } else if (packet.type === 'error') log(packet.message);
  },
});
element('recipient').addEventListener('change', loadHistory);
element('message-form').addEventListener('submit', async event => {
  event.preventDefault(); if (sending) return;
  const to = element('recipient').value.trim(); const text = element('message').value;
  sending = true; element('message').disabled = true; updateButton();
  element('send-status').textContent = 'Waiting for server acknowledgement...';
  try {
    const ack = await connection.sendChat(to, text);
    record({ id: ack.id, messageId: ack.messageId, from: me.clientId, to, text }); render();
    element('message').value = '';
    element('send-status').textContent = 'Saved in PostgreSQL. This is not a read receipt.';
  } catch (error) {
    element('send-status').textContent = `Not confirmed: ${error.message}. Your text is kept for retry.`;
  } finally { sending = false; element('message').disabled = false; updateButton(); }
});
element('protocol').addEventListener('change', () => {
  connection.disconnect(); location.href = `/network-test?protocol=${element('protocol').value}`;
});
element('new-session').addEventListener('click', async () => {
  try { await requestJson('/api/auth/logout', { method: 'POST' }); connection.disconnect(); location.assign('/signin'); }
  catch (error) { log(`Could not sign out: ${error.message}`); }
});
element('refresh-contacts').addEventListener('click', refreshContacts);
window.addEventListener('pagehide', () => connection.disconnect());
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
refreshContacts();
