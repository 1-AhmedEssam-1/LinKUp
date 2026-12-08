import { connectToServer } from '/client-connection.js';
import { connectThroughHttp } from '/http-client-connection.js';
const element = id => document.getElementById(id);
const protocol = new URL(location.href).searchParams.get('protocol') === 'http' ? 'http' : 'websocket';
element('protocol').value = protocol;
const chats = new Map();
let sending = false;
function log(text) {
  element('events').textContent = (element('events').textContent + text + '\n').split('\n').slice(-30).join('\n');
}
function updateButton() { element('send').disabled = sending || !connection.isConnected(); }
function render() {
  element('chat').replaceChildren();
  for (const message of chats.get(element('recipient').value.trim()) || []) {
    const item = document.createElement('li');
    item.textContent = `${message.direction}: ${message.text}`;
    element('chat').append(item);
  }
  element('contacts').replaceChildren();
  for (const id of chats.keys()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = id;
    button.addEventListener('click', () => { element('recipient').value = id; render(); });
    element('contacts').append(button);
  }
}
function record(peer, text, direction) {
  if (!chats.has(peer)) chats.set(peer, []);
  chats.get(peer).push({ text, direction });
  render();
}
const connect = protocol === 'http' ? connectThroughHttp : connectToServer;
const connection = connect({
  onOpen() { element('status').textContent = `Connected through ${protocol}`; updateButton(); },
  onClose() { element('status').textContent = 'Disconnected; reconnecting automatically'; updateButton(); },
  onError(error) { log(`${error.code || 'ERROR'}: ${error.message}`); },
  onPacket(packet) {
    if (packet.type === 'welcome') {
      element('client-id').textContent = packet.clientId;
      log(`Session resumed: ${packet.clientId}`);
    } else if (packet.type === 'metrics') {
      element('metrics').textContent = JSON.stringify(packet, null, 2);
    } else if (packet.type === 'chat') {
      if (!element('recipient').value) element('recipient').value = packet.from;
      record(packet.from, packet.text, 'Received');
    } else if (packet.type === 'error') log(packet.message);
  },
});
element('recipient').addEventListener('input', render);
element('message-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (sending) return;
  const to = element('recipient').value.trim();
  const text = element('message').value;
  sending = true;
  element('message').disabled = true;
  updateButton();
  element('send-status').textContent = 'Waiting for server acknowledgement...';
  try {
    const ack = await connection.sendChat(to, text);
    record(to, text, 'Sent');
    element('message').value = '';
    element('send-status').textContent = `Stored by server (${ack.messageId}). This is not a read receipt.`;
  } catch (error) {
    element('send-status').textContent = `Not confirmed: ${error.message}. Your text is kept for retry.`;
  } finally {
    sending = false;
    element('message').disabled = false;
    updateButton();
  }
});
element('protocol').addEventListener('change', () => {
  connection.disconnect();
  location.href = `/network-test?protocol=${element('protocol').value}`;
});
element('new-session').addEventListener('click', () => {
  connection.disconnect();
  sessionStorage.removeItem('linkup.network.session');
  location.reload();
});
window.addEventListener('pagehide', () => connection.disconnect());
