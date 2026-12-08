import { connectToServer } from '/client-connection.js';
import { connectThroughHttp } from '/http-client-connection.js';
import { requestJson } from '/browser-common.js';
import { createChatState } from './messenger-state.js';

const element = id => document.getElementById(id);
const dashboard = document.querySelector('.messenger-dashboard');
const area = element('messageArea');
const input = element('messageInput');
const protocol = new URL(location.href).searchParams.get('protocol') === 'http' ? 'http' : 'websocket';
const drafts = new Map(), pending = new Set(), statuses = new Map(), history = new Map();
const unconfirmed = new Map();
let me, state, connection, refreshTimer, initializing = false, closed = false, filter = 'chats';
let connectionLabel = 'Connecting…';
let section = 'chats', contactsVersion = 0;
let previousOutgoing = [];
const preferenceKey = () => `linkup.chat-preferences.${me.clientId}`;
const initials = name => Array.from(name).slice(0, 2).join('').toUpperCase();
function setTheme(theme, save = true) {
  const dark = theme === 'dark'; document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const toggle = element('themeToggle');
  toggle.querySelector('.theme-icon').textContent = dark ? '☾' : '☀';
  toggle.querySelector('.theme-text').textContent = dark ? 'Dark theme' : 'Light theme';
  toggle.setAttribute('aria-label', `Switch to ${dark ? 'light' : 'dark'} theme`);
  toggle.setAttribute('aria-pressed', String(dark));
  if (save) try { localStorage.setItem('linkup-theme', dark ? 'dark' : 'light'); } catch {}
}
try { setTheme(localStorage.getItem('linkup-theme'), false); } catch { setTheme('light', false); }
function persistPreferences() {
  try { localStorage.setItem(preferenceKey(), JSON.stringify(state.preferences())); } catch {}
}
function viewing(peer) {
  return state?.activePeer === peer && document.visibilityState === 'visible' &&
    (!window.matchMedia('(max-width: 700px)').matches || dashboard.classList.contains('chat-open'));
}
function markVisibleRead() {
  if (state?.activePeer && viewing(state.activePeer)) { state.markRead(state.activePeer); persistPreferences(); }
}
function fail(error) {
  if (error.code === 'AUTH_ERROR') { stop(); location.replace('/signin'); return; }
  element('sidebarStatus').textContent = error.message || 'Could not reach the server. Use + to retry.';
}
function stop() {
  closed = true; clearInterval(refreshTimer); connection?.disconnect();
}
function dateTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function updateComposer() {
  const peer = state?.activePeer;
  input.disabled = !peer || pending.has(peer);
  element('emojiButton').disabled = input.disabled;
  element('sendMessage').disabled = !peer || pending.has(peer) || !connection?.isConnected() || !input.value.trim();
  element('archiveConversation').disabled = !peer;
  element('composerStatus').textContent = peer ? statuses.get(peer) || '' : '';
  if (peer) {
    const archived = state.isArchived(peer);
    element('archiveConversation').title = archived ? 'Unarchive conversation' : 'Archive conversation';
    element('archiveConversation').setAttribute('aria-label', archived ? 'Unarchive conversation' : 'Archive conversation');
  }
}
function updateConnection(label) {
  connectionLabel = label; element('connectionStatus').textContent = label;
  element('chatStatus').textContent = state?.activePeer ? `Direct message · ${label}` : label;
  updateComposer();
}
function renderSidebar() {
  if (!state) return;
  const list = element('conversationList'); list.replaceChildren();
  const visible = state.visible(filter, element('conversationSearch').value.trim());
  for (const user of visible) {
    const card = document.createElement('button'); card.type = 'button';
    card.className = `conversation-card${state.activePeer === user.id ? ' active' : ''}`;
    card.dataset.userId = user.id; card.setAttribute('aria-label', `Chat with ${user.username}`);
    const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(user.username);
    const copy = document.createElement('span'); copy.className = 'conversation-copy';
    const name = document.createElement('span'); name.className = 'conversation-name';
    const label = document.createElement('span'); label.textContent = user.username; name.append(label);
    const latest = state.latest(user.id);
    const time = document.createElement('time'); time.textContent = latest ? dateTime(latest.createdAt) : ''; name.append(time);
    const preview = document.createElement('span'); preview.className = 'conversation-preview';
    preview.textContent = latest ? `${latest.from === me.clientId ? 'You: ' : ''}${latest.text}` : 'Start a conversation';
    copy.append(name, preview); card.append(avatar, copy);
    const unread = state.unread(user.id);
    if (unread) {
      const badge = document.createElement('span'); badge.className = 'unread-badge'; badge.textContent = String(unread);
      badge.setAttribute('aria-label', `${unread} unread messages`); card.append(badge);
    }
    card.addEventListener('click', () => selectPeer(user.id)); list.append(card);
  }
  if (!visible.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state'; empty.id = 'emptySearchState';
    empty.textContent = state.users.size === 0 ? 'No friends yet. Use + to send a friend request. Chat starts after they accept.'
      : filter === 'unread' ? 'No unread conversations.' : filter === 'archive' ? 'No archived conversations.' : 'No people match your search.';
    list.append(empty);
  }
  const unread = [...state.users.keys()].reduce((total, id) => total + state.unread(id), 0);
  const badge = element('chatUnreadCount'); badge.textContent = String(unread); badge.hidden = unread === 0;
  badge.setAttribute('aria-label', `${unread} unread messages`);
}
function renderThread(scrollToBottom = true) {
  const peer = state?.activePeer;
  const list = element('messageList'); list.replaceChildren();
  const messages = peer ? state.messages(peer) : [];
  const user = state?.users.get(peer);
  element('chatName').textContent = user?.username || 'Choose a conversation';
  element('chatAvatar').textContent = user ? initials(user.username) : '…';
  element('chatStatus').textContent = peer ? `Direct message · ${connectionLabel}` : connectionLabel;
  const meta = history.get(peer);
  const empty = element('chatEmptyState');
  empty.hidden = messages.length > 0 && !meta?.error;
  empty.textContent = !peer ? 'Choose someone from the list to start chatting.' : meta?.error ||
    (meta?.loading ? 'Loading messages…' : 'No messages yet. Say hello!');
  const older = element('olderMessages');
  older.hidden = !peer || (!meta?.hasOlder && !meta?.error);
  older.disabled = Boolean(meta?.loading); older.textContent = meta?.error ? 'Retry loading messages' : 'Load earlier messages';
  let previousDate;
  for (const message of messages) {
    const day = new Date(message.createdAt).toLocaleDateString();
    if (day !== previousDate) {
      const separator = document.createElement('div'); separator.className = 'date-separator';
      const label = document.createElement('span'); label.textContent = day; separator.append(label); list.append(separator);
      previousDate = day;
    }
    const outgoing = message.from === me.clientId;
    const row = document.createElement('article'); row.className = `message-row ${outgoing ? 'outgoing' : 'incoming'}`;
    row.dataset.messageId = String(message.id);
    const content = document.createElement('div'); content.className = 'message-content';
    const bubble = document.createElement('div'); bubble.className = 'message-bubble'; bubble.dir = 'auto'; bubble.textContent = message.text;
    const time = document.createElement('time'); time.textContent = `${dateTime(message.createdAt)}${outgoing ? ' · Sent' : ''}`;
    content.append(bubble, time); row.append(content); list.append(row);
  }
  if (scrollToBottom) area.scrollTop = area.scrollHeight;
  updateComposer();
}
async function loadHistory(peer, older = false) {
  if (!state || !peer) return;
  let meta = history.get(peer);
  if (!meta) { meta = { loading: false, loaded: false, hasOlder: false, oldest: Number.MAX_SAFE_INTEGER }; history.set(peer, meta); }
  if (meta.loading) return;
  meta.loading = true; meta.error = null;
  if (state.activePeer === peer) renderThread(false);
  try {
    const before = older ? `&before=${meta.oldest}` : '';
    const result = await requestJson(`/api/messages?peer=${encodeURIComponent(peer)}${before}`);
    if (closed) return;
    for (const message of result.messages) state.add(message);
    if (!meta.loaded || older) meta.hasOlder = result.messages.length === 200;
    if (result.messages.length) meta.oldest = Math.min(meta.oldest, result.messages[0].id);
    meta.loaded = true;
  } catch (error) { meta.error = 'Could not load messages. Please retry.'; fail(error); }
  finally {
    meta.loading = false;
    if (!closed && state.activePeer === peer) {
      const top = area.scrollTop, height = area.scrollHeight;
      markVisibleRead(); renderThread(!older);
      if (older) area.scrollTop = area.scrollHeight - height + top;
    }
    if (!closed) renderSidebar();
  }
}
function selectPeer(peer, showChat = true) {
  if (!state.users.has(peer)) return;
  if (state.activePeer) drafts.set(state.activePeer, input.value);
  state.select(peer); input.value = drafts.get(peer) || '';
  if (showChat) dashboard.classList.add('chat-open');
  markVisibleRead(); renderSidebar(); renderThread(); loadHistory(peer);
}
async function refreshContacts() {
  if (!state || closed) return;
  const version = ++contactsVersion;
  try {
    const [relationships, summaries] = await Promise.allSettled([requestJson('/api/friends'), requestJson('/api/conversations')]);
    if (closed || version !== contactsVersion) return;
    if (relationships.status === 'rejected') throw relationships.reason;
    state.replaceUsers(relationships.value.friends);
    renderFriendRequests(relationships.value);
    if (summaries.status === 'fulfilled') {
      for (const summary of summaries.value.conversations) if (state.users.has(summary.peer.id)) {
        state.addUser(summary.peer); state.add(summary.lastMessage);
      }
    }
    element('sidebarStatus').textContent = summaries.status === 'fulfilled' ? '' : 'Could not load recent conversations. Please retry.';
    markVisibleRead(); renderSidebar(); renderThread(false);
    if (!state.activePeer) {
      const first = state.visible('chats')[0]; if (first) selectPeer(first.id, false);
    }
  } catch (error) { fail(error); }
}
async function initialize() {
  if (initializing || connection || closed) return;
  initializing = true;
  try {
    me = await requestJson('/api/auth/me');
    let preferences;
    try { preferences = JSON.parse(localStorage.getItem(preferenceKey()) || '{}'); } catch {}
    state = createChatState(me.clientId, {
      read: preferences?.read && typeof preferences.read === 'object' ? preferences.read : {},
      archived: Array.isArray(preferences?.archived) ? preferences.archived : [],
    });
    element('profileName').textContent = me.user.username;
    element('profileAvatar').textContent = initials(me.user.username);
    await refreshContacts();
    if (closed) return;
    const connect = protocol === 'http' ? connectThroughHttp : connectToServer;
    connection = connect({
      onOpen() { updateConnection('Connected'); refreshContacts(); if (state.activePeer) loadHistory(state.activePeer); },
      onClose() { if (!closed) updateConnection('Reconnecting…'); },
      onError: fail,
      onPacket(packet) {
        if (packet.type === 'friends_changed') { refreshContacts(); return; }
        if (packet.type !== 'chat') return;
        const added = state.add(packet);
        markVisibleRead(); renderSidebar();
        if (added && state.activePeer && (packet.from === state.activePeer || packet.to === state.activePeer)) {
          const nearBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 100;
          renderThread(nearBottom);
        }
      },
    });
    dashboard.setAttribute('aria-busy', 'false');
    refreshTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshContacts(); }, 5000);
  } catch (error) { element('profileName').textContent = 'Connection unavailable'; fail(error); }
  finally { initializing = false; }
}

element('themeToggle').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
element('conversationSearch').addEventListener('input', renderSidebar);
document.querySelectorAll('.filter-tab:not(:disabled)').forEach(tab => tab.addEventListener('click', () => {
  filter = tab.dataset.filter;
  document.querySelectorAll('.filter-tab').forEach(item => { item.classList.toggle('active', item === tab); item.setAttribute('aria-selected', String(item === tab)); });
  renderSidebar();
}));
element('newConversation').addEventListener('click', async () => {
  showSection('friends'); if (!connection) await initialize(); else await refreshContacts(); element('friendUsername').focus();
});
element('friendRequestsNav').addEventListener('click', () => { showSection('friends'); refreshContacts(); });
document.querySelector('.nav-item[data-section="Chats"]').addEventListener('click', () => showSection('chats'));
element('backButton').addEventListener('click', () => dashboard.classList.remove('chat-open'));
element('olderMessages').addEventListener('click', () => loadHistory(state?.activePeer, history.get(state?.activePeer)?.loaded));
element('archiveConversation').addEventListener('click', () => {
  if (!state?.activePeer) return;
  state.toggleArchive(state.activePeer); persistPreferences(); renderSidebar(); updateComposer();
});
element('emojiButton').addEventListener('click', () => {
  input.setRangeText('🙂', input.selectionStart, input.selectionEnd, 'end');
  drafts.set(state.activePeer, input.value); updateComposer(); input.focus();
});
input.addEventListener('input', () => { if (state?.activePeer) drafts.set(state.activePeer, input.value); updateComposer(); });
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); element('composer').requestSubmit(); }
});
element('composer').addEventListener('submit', async event => {
  event.preventDefault(); const peer = state?.activePeer; const text = input.value;
  if (!peer || !text.trim() || pending.has(peer) || !connection?.isConnected()) return;
  if (text.length > 4000) { statuses.set(peer, 'Messages must be at most 4000 characters.'); updateComposer(); return; }
  drafts.set(peer, text); pending.add(peer); statuses.set(peer, 'Sending…'); updateComposer();
  try {
    let attempt = unconfirmed.get(peer);
    if (!attempt || attempt.text !== text) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      attempt = { text, messageId: Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') };
      unconfirmed.set(peer, attempt);
    }
    const ack = await connection.sendChat(peer, text, attempt.messageId);
    unconfirmed.delete(peer);
    state.add({ type: 'chat', id: ack.id, messageId: ack.messageId, from: me.clientId, to: peer, text, createdAt: new Date().toISOString() });
    if (drafts.get(peer) === text) drafts.delete(peer);
    if (state.activePeer === peer && input.value === text) input.value = '';
    statuses.set(peer, 'Sent'); renderSidebar();
    if (state.activePeer === peer) renderThread();
  } catch (error) { statuses.set(peer, `Not confirmed: ${error.message}. Your message is kept so you can retry.`); if (error.code === 'AUTH_ERROR') fail(error); }
  finally { pending.delete(peer); updateComposer(); }
});
element('logoutButton').addEventListener('click', async () => {
  const button = element('logoutButton'); button.disabled = true;
  try { await requestJson('/api/auth/logout', { method: 'POST' }); stop(); location.assign('/signin'); }
  catch (error) { button.disabled = false; fail(error); }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { markVisibleRead(); renderSidebar(); refreshContacts(); if (state?.activePeer) loadHistory(state.activePeer); } });
window.addEventListener('pagehide', stop);
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
initialize();

function showSection(name) {
  section = name;
  const friends = name === 'friends';
  element('sectionTitle').textContent = friends ? 'Friend Requests' : 'Chats';
  element('friendPanel').hidden = !friends;
  document.querySelector('.search-box').hidden = friends;
  document.querySelector('.filter-tabs').hidden = friends;
  element('conversationList').hidden = friends;
  element('sidebarStatus').hidden = friends;
  document.querySelector('.nav-item[data-section="Chats"]').classList.toggle('active', !friends);
  element('friendRequestsNav').classList.toggle('active', friends);
  dashboard.classList.remove('chat-open');
}
function renderFriendRequests(data) {
  for (const pending of previousOutgoing) {
    const accepted = data.friends.find(friend => friend.id === pending.to.id);
    if (accepted) element('friendFeedback').textContent = `${accepted.username} accepted your request. Open Chats to start messaging.`;
  }
  previousOutgoing = data.outgoing;
  const badge = element('friendRequestCount'); badge.hidden = data.incoming.length === 0;
  badge.textContent = String(data.incoming.length); badge.setAttribute('aria-label', `${data.incoming.length} incoming friend requests`);
  for (const [id, requests, incoming] of [['incomingRequests', data.incoming, true], ['outgoingRequests', data.outgoing, false]]) {
    const target = element(id); target.replaceChildren();
    if (!requests.length) {
      const empty = document.createElement('p'); empty.className = 'empty-state';
      empty.textContent = incoming ? 'No incoming requests.' : 'No pending sent requests.'; target.append(empty);
    }
    for (const request of requests) {
      const card = document.createElement('article'); card.className = 'friend-request-card';
      const title = document.createElement('strong'); title.textContent = incoming ? request.from.username : request.to.username;
      const actions = document.createElement('div'); actions.className = 'friend-request-actions';
      for (const action of incoming ? ['accept', 'decline'] : ['cancel']) {
        const button = document.createElement('button'); button.type = 'button';
        button.className = `friend-action${action !== 'accept' ? ' secondary' : ''}`;
        button.textContent = action[0].toUpperCase() + action.slice(1);
        button.setAttribute('aria-label', `${button.textContent} request ${incoming ? 'from' : 'to'} ${title.textContent}`);
        button.addEventListener('click', async () => {
          for (const control of actions.children) control.disabled = true;
          try {
            const result = await requestJson(`/api/friends/requests/${request.id}/${action}`, { method: 'POST' });
            element('friendFeedback').textContent = action === 'accept' ? `You and ${request.from.username} are now friends.` : 'Request updated.';
            await refreshContacts();
            if (action === 'accept') {
              state.addUser(result.request.peer); showSection('chats'); selectPeer(result.request.peer.id);
            }
          } catch (error) { element('friendFeedback').textContent = error.message; if (error.code === 'AUTH_ERROR') fail(error); }
          finally { for (const control of actions.children) control.disabled = false; }
        });
        actions.append(button);
      }
      card.append(title, actions); target.append(card);
    }
  }
}
element('friendRequestForm').addEventListener('submit', async event => {
  event.preventDefault(); const button = element('sendFriendRequest');
  if (button.disabled) return;
  button.disabled = true; element('friendFeedback').textContent = 'Sending request…';
  try {
    const result = await requestJson('/api/friends/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: element('friendUsername').value }) });
    element('friendFeedback').textContent = `Friend request sent to ${result.request.to.username}. You can chat after they accept.`;
    element('friendUsername').value = ''; await refreshContacts();
  } catch (error) { element('friendFeedback').textContent = error.message; if (error.code === 'AUTH_ERROR') fail(error); }
  finally { button.disabled = false; }
});
