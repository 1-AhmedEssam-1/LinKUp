import { connectToServer } from '/client-connection.js';
import { connectThroughHttp } from '/http-client-connection.js';
import { requestJson } from '/browser-common.js';
import { createChatState } from './messenger-state.js';
import { createVoiceRecorder, prepareAudioFile, sendVoice, newVoiceId } from './voice-recorder.js';
import { createGroupCreator, fetchGroups, fetchGroupDetail, fetchGroupHistory, sendGroupVoice, groupAudioUrl } from './groups.js';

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
let sidebarCollapsed = false;
let previousOutgoing = [];
const voiceDrafts = new Map(), voiceUploads = new Set(), voiceHints = new Map(), voicePanels = new Set();
let recordingKey, recordingStarted = 0, recordingTimer, renderedKey;

const conversationKey = (type, id) => `${type === 'group' ? 'g' : 'p'}:${id}`;
function active() {
  const kind = state?.activeKind, id = state?.activeId;
  return kind && id ? { type: kind, id, key: conversationKey(kind, id) } : null;
}
function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

const voiceRecorder = createVoiceRecorder({
  onState(value) {
    clearInterval(recordingTimer);
    if (value === 'recording') { recordingStarted = Date.now(); recordingTimer = setInterval(updateVoiceUI, 1000); }
    updateComposer();
  },
  onReady(blob, durationMs) {
    const key = recordingKey; recordingKey = null;
    if (!key || closed) return;
    setVoiceDraft(key, { blob, durationMs });
  },
  onError(problem) {
    if (recordingKey) { voiceHints.set(recordingKey, problem.message); voicePanels.add(recordingKey); }
    recordingKey = null; updateComposer();
  },
});
const preferenceKey = () => `linkup.chat-preferences.${me.clientId}`;
const sidebarPreferenceKey = 'linkup.sidebar-collapsed';
const initials = name => Array.from(name).slice(0, 2).join('').toUpperCase();

const groupCreator = createGroupCreator({
  form: element('groupForm'), nameInput: element('groupName'), membersContainer: element('groupMembers'),
  feedback: element('groupFeedback'), submitButton: element('createGroupButton'),
  cancelButton: element('cancelGroupButton'), me: () => me?.user?.username,
  onCreate(group) {
    if (!group) return;
    state.addGroup(group);
    showConversations('groups');
    selectGroup(group.id);
    refreshContacts();
  },
});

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
function applySidebarState(collapsed, save = true) {
  sidebarCollapsed = Boolean(collapsed);
  document.querySelector('.dashboard-columns').classList.toggle('profile-collapsed', sidebarCollapsed);
  const toggle = element('profileAvatar');
  toggle.setAttribute('aria-expanded', String(!sidebarCollapsed));
  const label = sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
  if (save) try { localStorage.setItem(sidebarPreferenceKey, sidebarCollapsed ? '1' : '0'); } catch {}
}
const canCollapseSidebar = () => window.matchMedia('(min-width: 901px)').matches;
try { applySidebarState(localStorage.getItem(sidebarPreferenceKey) === '1', false); }
catch { applySidebarState(false, false); }
element('profileAvatar').addEventListener('click', () => {
  if (canCollapseSidebar()) applySidebarState(!sidebarCollapsed);
});
function viewing() {
  return Boolean(active()) && document.visibilityState === 'visible' &&
    (!window.matchMedia('(max-width: 700px)').matches || dashboard.classList.contains('chat-open'));
}
function markVisibleRead() {
  const current = active();
  if (!current || !viewing()) return;
  if (current.type === 'group') state.markGroupRead(current.id); else state.markRead(current.id);
  persistPreferences();
}
function fail(error) {
  if (error.code === 'AUTH_ERROR') { stop(); location.replace('/signin'); return; }
  element('sidebarStatus').textContent = error.message || 'Could not reach the server. Use + to retry.';
}
function stop() {
  closed = true; clearInterval(refreshTimer); clearInterval(recordingTimer); voiceRecorder.cancel();
  for (const draft of voiceDrafts.values()) URL.revokeObjectURL(draft.url);
  voiceDrafts.clear(); connection?.disconnect();
}
function dateTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function updateComposer() {
  const current = active(), key = current?.key;
  const recording = recordingKey === key && voiceRecorder.state !== 'idle';
  input.disabled = !current || pending.has(key) || voiceUploads.has(key) || recording;
  element('emojiButton').disabled = input.disabled;
  element('sendMessage').disabled = input.disabled || !connection?.isConnected() || !input.value.trim();
  element('composerStatus').textContent = key ? statuses.get(key) || '' : '';
  updateChatMenu();
  updateVoiceUI();
}
function updateChatMenu() {
  const trigger = element('chatMenuButton');
  const archive = element('archiveConversation');
  const info = element('groupInfoAction');
  const current = active();
  trigger.disabled = !current;
  if (!current) {
    info.hidden = true;
    archive.disabled = true;
    archive.textContent = 'Archive conversation';
    archive.setAttribute('aria-label', 'Archive conversation');
    closeChatMenu();
    return;
  }
  const group = current.type === 'group';
  info.hidden = !group;
  const archived = group ? state.isGroupArchived(current.id) : state.isArchived(current.id);
  archive.disabled = false;
  archive.textContent = archived ? (group ? 'Unarchive group' : 'Unarchive conversation')
    : (group ? 'Archive group' : 'Archive conversation');
  archive.setAttribute('aria-label', archive.textContent);
}
function closeChatMenu() {
  element('chatMenuPop').hidden = true;
  element('chatMenuButton').setAttribute('aria-expanded', 'false');
}
function toggleActiveArchive(type, id) {
  const wasArchived = type === 'group' ? state.isGroupArchived(id) : state.isArchived(id);
  if (type === 'group') state.toggleGroupArchive(id); else state.toggleArchive(id);
  persistPreferences();
  closeChatMenu();
  if (!wasArchived) {
    const current = active();
    if (current && current.type === type && current.id === id) {
      state.select(null);
      input.value = '';
      dashboard.classList.remove('chat-open');
      const dialog = element('groupInfoDialog');
      if (type === 'group' && dialog.open) dialog.close();
      renderThread(false);
    }
  }
  updateChatMenu(); renderSidebar(); updateComposer();
}
function setVoiceDraft(key, draft) {
  const old = voiceDrafts.get(key); if (old) URL.revokeObjectURL(old.url);
  voiceDrafts.set(key, { ...draft, url: URL.createObjectURL(draft.blob), messageId: newVoiceId() });
  voicePanels.add(key); voiceHints.delete(key); updateComposer();
}
function updateVoiceUI() {
  const current = active(), key = current?.key, draft = voiceDrafts.get(key);
  const recording = recordingKey === key && voiceRecorder.state !== 'idle';
  const busy = voiceUploads.has(key);
  element('recordVoice').disabled = !current || busy || pending.has(key);
  element('recordVoice').setAttribute('aria-pressed', String(recording));
  element('voicePanel').hidden = !current || !(recording || draft || voicePanels.has(key));
  const preview = element('voicePreview'); preview.hidden = !draft;
  if (draft && preview.getAttribute('src') !== draft.url) preview.src = draft.url;
  if (!draft && preview.hasAttribute('src')) { preview.removeAttribute('src'); preview.load(); }
  element('voiceStatus').textContent = busy ? 'Sending voice message…' : recording
    ? voiceRecorder.state === 'recording' ? `Recording: ${Math.floor((Date.now() - recordingStarted) / 1000)} seconds (maximum 120).` : 'Preparing microphone…'
    : voiceHints.get(key) || (draft ? 'Preview your recording, then send.' : 'Record or choose an audio file (up to 5 MiB).');
  element('stopVoice').hidden = !recording;
  element('sendVoice').disabled = !draft || busy || recording || !connection?.isConnected();
  element('chooseVoice').disabled = busy || recording;
  element('discardVoice').disabled = busy;
}
element('recordVoice').addEventListener('click', async () => {
  const current = active(); if (!current) return;
  if (recordingKey) { voiceRecorder.stop(); return; }
  recordingKey = current.key; voicePanels.add(current.key); voiceHints.delete(current.key);
  try { await voiceRecorder.start(); }
  catch (error) { voiceHints.set(current.key, error.message); recordingKey = null; updateComposer(); }
});
element('stopVoice').addEventListener('click', () => voiceRecorder.stop());
element('chooseVoice').addEventListener('click', () => element('voiceFile').click());
element('voiceFile').addEventListener('change', async event => {
  const current = active(), file = event.target.files[0]; event.target.value = '';
  if (!current || !file) return;
  try { const draft = await prepareAudioFile(file); if (!closed) setVoiceDraft(current.key, draft); }
  catch (error) { voiceHints.set(current.key, error.message); updateComposer(); }
});
element('discardVoice').addEventListener('click', () => {
  const current = active(), key = current?.key;
  if (recordingKey === key) { voiceRecorder.cancel(); recordingKey = null; }
  const draft = voiceDrafts.get(key); if (draft) URL.revokeObjectURL(draft.url);
  voiceDrafts.delete(key); voicePanels.delete(key); voiceHints.delete(key); updateComposer();
});
element('sendVoice').addEventListener('click', async () => {
  const current = active(), key = current?.key, draft = voiceDrafts.get(key);
  if (!current || !draft || voiceUploads.has(key)) return;
  voiceUploads.add(key); updateComposer();
  try {
    const ack = current.type === 'group'
      ? await sendGroupVoice(current.id, draft.blob, draft.durationMs, draft.messageId)
      : await sendVoice(current.id, draft.blob, draft.durationMs, draft.messageId);
    if (ack.message) state.add(ack.message);
    voiceDrafts.delete(key); URL.revokeObjectURL(draft.url); voicePanels.delete(key); voiceHints.delete(key);
    renderSidebar(); if (active()?.key === key) renderThread();
  } catch (error) { voiceHints.set(key, `Not confirmed: ${error.message}. Retry to send the same recording.`); fail(error); }
  finally { voiceUploads.delete(key); updateComposer(); }
});
function updateConnection(label) {
  connectionLabel = label; element('connectionStatus').textContent = label;
  const current = active();
  element('chatStatus').textContent = current
    ? current.type === 'group' ? groupStatus(current.id) : `Direct message · ${label}`
    : label;
  updateComposer();
}
function groupStatus(id) {
  const group = state?.group(id);
  return group?.memberCount ? `${group.memberCount} members · ${connectionLabel}` : `Group chat · ${connectionLabel}`;
}
function renderSidebar() {
  if (!state) return;
  const list = element('conversationList'); list.replaceChildren();
  const visible = state.visible(filter, element('conversationSearch').value.trim());
  const current = active();
  for (const entry of visible) {
    const group = Boolean(entry.isGroup);
    const id = entry.id, key = conversationKey(group ? 'group' : 'private', id);
    const name = group ? entry.name : entry.username;
    const card = document.createElement('button'); card.type = 'button';
    card.className = `conversation-card${current?.key === key ? ' active' : ''}`;
    if (group) { card.dataset.groupId = id; card.setAttribute('aria-label', `Open group ${name}`); }
    else { card.dataset.userId = id; card.setAttribute('aria-label', `Chat with ${name}`); }
    const avatar = document.createElement('span'); avatar.className = `avatar${group ? ' group-avatar' : ''}`;
    avatar.textContent = initials(name);
    const copy = document.createElement('span'); copy.className = 'conversation-copy';
    const heading = document.createElement('span'); heading.className = 'conversation-name';
    const label = document.createElement('span'); label.textContent = name; heading.append(label);
    const latest = group ? state.latestGroup(id) : state.latest(id);
    const time = document.createElement('time'); time.textContent = latest ? dateTime(latest.createdAt) : ''; heading.append(time);
    const preview = document.createElement('span'); preview.className = 'conversation-preview';
    if (group) preview.textContent = latest
      ? `${latest.from === me.clientId ? 'You' : latest.fromUsername || 'Member'}: ${latest.kind === 'voice' ? 'Voice message' : latest.text}`
      : 'Group created';
    else preview.textContent = latest ? `${latest.from === me.clientId ? 'You: ' : ''}${latest.text}` : 'Start a conversation';
    copy.append(heading, preview); card.append(avatar, copy);
    const unread = group ? state.groupUnread(id) : state.unread(id);
    if (unread) {
      const badge = document.createElement('span'); badge.className = 'unread-badge'; badge.textContent = String(unread);
      badge.setAttribute('aria-label', `${unread} unread messages`); card.append(badge);
    }
    card.addEventListener('click', () => group ? selectGroup(id) : selectPeer(id));
    list.append(card);
  }
  if (!visible.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state'; empty.id = 'emptySearchState';
    if (filter === 'unread') empty.textContent = 'No unread conversations.';
    else if (filter === 'archive') empty.textContent = 'No archived conversations.';
    else if (filter === 'groups') empty.textContent = state.groups.size === 0
      ? 'No groups yet. Use + to create one.' : 'No groups match your search.';
    else empty.textContent = state.users.size === 0
      ? 'No friends yet. Use + to send a friend request. Chat starts after they accept.' : 'No people match your search.';
    list.append(empty);
  }
  const unread = [...state.users.keys()].reduce((total, id) =>
    state.isArchived(id) ? total : total + state.unread(id), 0);
  const badge = element('chatUnreadCount'); badge.textContent = String(unread); badge.hidden = unread === 0;
  badge.setAttribute('aria-label', `${unread} unread messages`);
  const groupUnread = [...state.groups.keys()].reduce((total, id) =>
    state.isGroupArchived(id) ? total : total + state.groupUnread(id), 0);
  const groupBadge = element('groupUnreadCount'); groupBadge.textContent = String(groupUnread);
  groupBadge.hidden = groupUnread === 0; groupBadge.setAttribute('aria-label', `${groupUnread} unread group messages`);
  const archiveUnread = state.archiveUnreadTotal();
  const archiveBadge = element('archiveUnreadCount');
  archiveBadge.textContent = String(archiveUnread); archiveBadge.hidden = archiveUnread === 0;
  archiveBadge.setAttribute('aria-label', `${archiveUnread} unread archived messages`);
}
function renderThread(scrollToBottom = true) {
  const current = active(), key = current?.key, list = element('messageList');
  if (renderedKey !== key) {
    for (const audio of list.querySelectorAll('audio')) audio.pause();
    list.replaceChildren(); renderedKey = key;
  }
  const existing = new Map([...list.children].map(node => [node.dataset.key, node]));
  const desired = [];
  const messages = !current ? [] : current.type === 'group' ? state.groupMessages(current.id) : state.messages(current.id);
  if (current?.type === 'group') {
    const group = state.group(current.id);
    element('chatName').textContent = group?.name || 'Group';
    element('chatAvatar').textContent = initials(group?.name || 'Group');
    element('chatStatus').textContent = groupStatus(current.id);
    input.placeholder = 'Message the group...';
  } else {
    const user = current ? state.users.get(current.id) : null;
    element('chatName').textContent = user?.username || 'Choose a conversation';
    element('chatAvatar').textContent = user ? initials(user.username) : '…';
    element('chatStatus').textContent = current ? `Direct message · ${connectionLabel}` : connectionLabel;
    input.placeholder = 'Write a message...';
  }
  const meta = history.get(key);
  const empty = element('chatEmptyState');
  empty.hidden = messages.length > 0 && !meta?.error;
  empty.textContent = !current ? 'Choose someone from the list to start chatting.'
    : meta?.error || (meta?.loading ? 'Loading messages…' : 'No messages yet. Say hello!');
  const older = element('olderMessages');
  older.hidden = !current || (!meta?.hasOlder && !meta?.error);
  older.disabled = Boolean(meta?.loading); older.textContent = meta?.error ? 'Retry loading messages' : 'Load earlier messages';
  let previousDate;
  for (const message of messages) {
    const day = new Date(message.createdAt).toLocaleDateString();
    if (day !== previousDate) {
      const dayKey = `day:${day}`;
      const separator = existing.get(dayKey) || document.createElement('div');
      separator.className = 'date-separator'; separator.dataset.key = dayKey;
      if (!separator.firstChild) { const label = document.createElement('span'); label.textContent = day; separator.append(label); }
      desired.push(separator); previousDate = day;
    }
    const outgoing = message.from === me.clientId;
    const messageKey = `message:${message.id}`;
    let row = existing.get(messageKey);
    if (!row) {
      row = document.createElement('article');
      row.className = `message-row ${outgoing ? 'outgoing' : 'incoming'}${current?.type === 'group' ? ' group-message' : ''}`;
      row.dataset.messageId = String(message.id); row.dataset.key = messageKey;
      const content = document.createElement('div'); content.className = 'message-content';
      if (current?.type === 'group') {
        const author = document.createElement('span'); author.className = 'message-sender';
        content.append(author);
      }
      const bubble = document.createElement('div'); bubble.className = 'message-bubble'; bubble.dir = 'auto';
      if (message.kind === 'voice') {
        const label = document.createElement('span'); label.className = 'voice-label'; label.textContent = 'Voice message';
        const audio = document.createElement('audio'); audio.controls = true; audio.preload = 'metadata';
        audio.setAttribute('aria-label', 'Play voice message');
        audio.src = message.audio?.url || (current?.type === 'group' ? groupAudioUrl(message.id) : `/api/messages/${message.id}/audio`);
        const problem = document.createElement('span'); problem.className = 'voice-playback-error'; problem.hidden = true;
        audio.addEventListener('error', () => { problem.textContent = 'This recording could not be played. Try refreshing or another browser.'; problem.hidden = false; });
        bubble.append(label, audio, problem);
      } else bubble.textContent = message.text;
      const time = document.createElement('time'); content.append(bubble, time); row.append(content);
    }
    if (current?.type === 'group') {
      const author = row.querySelector('.message-sender');
      if (author) author.textContent = outgoing ? 'You' : message.fromUsername || 'Member';
    }
    row.querySelector('time').textContent = `${dateTime(message.createdAt)}${outgoing ? ' · Sent' : ''}`;
    desired.push(row);
  }
  // Preserve existing audio DOM nodes so history refreshes/new messages do not stop playback.
  const keep = new Set(desired);
  for (const node of [...list.children]) if (!keep.has(node)) node.remove();
  desired.forEach((node, index) => { if (list.children[index] !== node) list.insertBefore(node, list.children[index] || null); });
  if (scrollToBottom) area.scrollTop = area.scrollHeight;
  updateComposer();
}
async function loadHistory(current, older = false) {
  if (!state || !current) return;
  const { type, id, key } = current;
  let meta = history.get(key);
  if (!meta) { meta = { loading: false, loaded: false, hasOlder: false, oldest: Number.MAX_SAFE_INTEGER }; history.set(key, meta); }
  if (meta.loading) return;
  meta.loading = true; meta.error = null;
  if (active()?.key === key) renderThread(false);
  try {
    let messages;
    if (type === 'group') {
      messages = await fetchGroupHistory(id, older ? meta.oldest : undefined);
    } else {
      const before = older ? `&before=${meta.oldest}` : '';
      messages = (await requestJson(`/api/messages?peer=${encodeURIComponent(id)}${before}`)).messages;
    }
    if (closed) return;
    for (const message of messages) state.add(message);
    if (!meta.loaded || older) meta.hasOlder = messages.length === 200;
    if (messages.length) meta.oldest = Math.min(meta.oldest, messages[0].id);
    meta.loaded = true;
  } catch (error) { meta.error = 'Could not load messages. Please retry.'; fail(error); }
  finally {
    meta.loading = false;
    if (!closed && active()?.key === key) {
      const top = area.scrollTop, height = area.scrollHeight;
      markVisibleRead(); renderThread(!older);
      if (older) area.scrollTop = area.scrollHeight - height + top;
    }
    if (!closed) renderSidebar();
  }
}
function selectConversation(type, id, showChat = true) {
  if (type === 'group' ? !state.groups.has(id) : !state.users.has(id)) return;
  closeChatMenu();
  const key = conversationKey(type, id);
  if (recordingKey && recordingKey !== key && voiceRecorder.state !== 'idle') {
    voiceRecorder.cancel(); recordingKey = null;
  }
  const previous = active();
  if (previous) drafts.set(previous.key, input.value);
  if (type === 'group') state.selectGroup(id); else state.select(id);
  input.value = drafts.get(key) || '';
  if (showChat) dashboard.classList.add('chat-open');
  markVisibleRead(); renderSidebar(); renderThread(); loadHistory({ type, id, key });
  updateComposer();
}
const selectPeer = (id, showChat = true) => selectConversation('private', id, showChat);
const selectGroup = (id, showChat = true) => selectConversation('group', id, showChat);
async function refreshContacts() {
  if (!state || closed) return;
  const version = ++contactsVersion;
  try {
    const [relationships, summaries, groups] = await Promise.allSettled([
      requestJson('/api/friends'), requestJson('/api/conversations'), fetchGroups()]);
    if (closed || version !== contactsVersion) return;
    if (relationships.status === 'rejected') throw relationships.reason;
    state.replaceUsers(relationships.value.friends);
    renderFriendRequests(relationships.value);
    if (summaries.status === 'fulfilled') {
      for (const summary of summaries.value.conversations) if (state.users.has(summary.peer.id)) {
        state.addUser(summary.peer); state.add(summary.lastMessage);
      }
    }
    if (groups.status === 'fulfilled') {
      state.replaceGroups(groups.value);
      for (const group of groups.value) if (group.lastMessage) state.add(group.lastMessage);
    }
    element('sidebarStatus').textContent = summaries.status === 'fulfilled' ? '' : 'Could not load recent conversations. Please retry.';
    markVisibleRead(); renderSidebar(); renderThread(false);
    if (!active()) { const first = state.visible('chats')[0]; if (first) selectPeer(first.id, false); }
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
      groupRead: preferences?.groupRead && typeof preferences.groupRead === 'object' ? preferences.groupRead : {},
      groupArchived: Array.isArray(preferences?.groupArchived) ? preferences.groupArchived : [],
    });
    element('profileName').textContent = me.user.username;
    element('profileAvatar').textContent = initials(me.user.username);
    await refreshContacts();
    if (closed) return;
    const connect = protocol === 'http' ? connectThroughHttp : connectToServer;
    connection = connect({
      onOpen() {
        updateConnection('Connected'); refreshContacts();
        const current = active(); if (current) loadHistory(current);
      },
      onClose() { if (!closed) updateConnection('Reconnecting…'); },
      onError: fail,
      onPacket(packet) {
        if (packet.type === 'friends_changed' || packet.type === 'groups_changed') { refreshContacts(); return; }
        if (packet.type !== 'chat' && packet.type !== 'group_chat') return;
        const added = state.add(packet);
        markVisibleRead(); renderSidebar();
        if (!added) return;
        const current = active();
        const related = current && (packet.type === 'group_chat'
          ? current.type === 'group' && packet.groupId === current.id
          : current.type === 'private' && (packet.from === current.id || packet.to === current.id));
        if (related) {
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

function applySection(value) {
  if (value !== 'chats' && value !== 'groups') return;
  section = value;
  document.querySelector('.nav-item[data-section="Chats"]').classList.toggle('active', value === 'chats');
  document.querySelector('.nav-item[data-section="Groups"]').classList.toggle('active', value === 'groups');
  element('friendRequestsNav').classList.remove('active');
  element('sectionTitle').textContent = value === 'groups' ? 'Groups' : 'Chats';
}
function setFilter(value, render = true) {
  filter = value;
  document.querySelectorAll('.filter-tab').forEach(tab => {
    const on = tab.dataset.filter === value;
    tab.classList.toggle('active', on); tab.setAttribute('aria-selected', String(on));
  });
  applySection(value);
  if (render) renderSidebar();
}
function showConversations(which) {
  section = which;
  element('friendPanel').hidden = true;
  element('groupPanel').hidden = true;
  document.querySelector('.search-box').hidden = false;
  document.querySelector('.filter-tabs').hidden = false;
  element('conversationList').hidden = false;
  element('sidebarStatus').hidden = false;
  element('friendRequestsNav').classList.remove('active');
  setFilter(which);
  dashboard.classList.remove('chat-open');
}
function showSection(name) {
  section = name;
  const isFriends = name === 'friends';
  element('sectionTitle').textContent = isFriends ? 'Friend Requests' : 'Create Group';
  element('friendPanel').hidden = !isFriends;
  element('groupPanel').hidden = isFriends;
  document.querySelector('.search-box').hidden = true;
  document.querySelector('.filter-tabs').hidden = true;
  element('conversationList').hidden = true;
  element('sidebarStatus').hidden = true;
  document.querySelector('.nav-item[data-section="Chats"]').classList.remove('active');
  document.querySelector('.nav-item[data-section="Groups"]').classList.remove('active');
  element('friendRequestsNav').classList.toggle('active', isFriends);
  dashboard.classList.remove('chat-open');
}
function openGroupInfo(id) {
  const group = state.group(id);
  if (!group) return;
  const dialog = element('groupInfoDialog');
  element('groupInfoName').textContent = group.name;
  element('groupInfoMeta').textContent = group.memberCount ? `${group.memberCount} members` : 'Group chat';
  element('groupInfoMembers').replaceChildren();
  const archive = element('archiveGroup');
  archive.textContent = state.isGroupArchived(id) ? 'Unarchive group' : 'Archive group';
  archive.onclick = () => {
    toggleActiveArchive('group', id);
    archive.textContent = state.isGroupArchived(id) ? 'Unarchive group' : 'Archive group';
  };
  if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); } else dialog.setAttribute('open', '');
  fetchGroupDetail(id).then(detail => {
    if (closed) return;
    state.addGroup(detail);
    element('groupInfoName').textContent = detail.name;
    element('groupInfoMeta').textContent = `${detail.memberCount} members · Owner ${detail.ownerUsername}`;
    const list = element('groupInfoMembers'); list.replaceChildren();
    for (const member of detail.members) {
      const item = document.createElement('li');
      const name = document.createElement('span'); name.textContent = `${member.username}${member.id === me.clientId ? ' (you)' : ''}`;
      const role = document.createElement('span'); role.className = 'group-member-role';
      role.textContent = member.role === 'owner' ? 'Owner' : '';
      item.append(name, role); list.append(item);
    }
    renderSidebar(); renderThread(false);
  }).catch(error => { element('groupInfoMeta').textContent = error.message || 'Could not load member information.'; });
}

element('themeToggle').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
element('conversationSearch').addEventListener('input', renderSidebar);
document.querySelectorAll('.filter-tab').forEach(tab => tab.addEventListener('click', () => setFilter(tab.dataset.filter)));
const newMenu = element('newMenu'), newButton = element('newConversation');
function closeNewMenu() { newMenu.hidden = true; newButton.setAttribute('aria-expanded', 'false'); }
newButton.addEventListener('click', event => {
  event.stopPropagation();
  const open = newMenu.hidden;
  newMenu.hidden = !open; newButton.setAttribute('aria-expanded', String(open));
});
newMenu.querySelector('[data-action="friend"]').addEventListener('click', async () => {
  closeNewMenu(); showSection('friends');
  if (!connection) await initialize(); else await refreshContacts();
  element('friendUsername').focus();
});
newMenu.querySelector('[data-action="group"]').addEventListener('click', async () => {
  closeNewMenu();
  if (!connection) await initialize();
  showSection('group-create'); groupCreator.focus();
});
document.addEventListener('click', event => {
  if (!newMenu.hidden && !newMenu.contains(event.target) && event.target !== newButton) closeNewMenu();
  const chatPop = element('chatMenuPop');
  if (!chatPop.hidden && !chatPop.contains(event.target) && event.target !== element('chatMenuButton')) closeChatMenu();
});
element('cancelGroupButton').addEventListener('click', () => showConversations('chats'));
element('friendRequestsNav').addEventListener('click', () => { showSection('friends'); refreshContacts(); });
document.querySelector('.nav-item[data-section="Chats"]').addEventListener('click', () => showConversations('chats'));
document.querySelector('.nav-item[data-section="Groups"]').addEventListener('click', () => showConversations('groups'));
element('backButton').addEventListener('click', () => dashboard.classList.remove('chat-open'));
element('olderMessages').addEventListener('click', () => {
  const current = active(); if (!current) return;
  loadHistory(current, history.get(current.key)?.loaded);
});
element('archiveConversation').addEventListener('click', () => {
  const current = active(); if (!current) return;
  toggleActiveArchive(current.type, current.id);
});
element('chatMenuButton').addEventListener('click', event => {
  event.stopPropagation();
  if (!active()) return;
  const popup = element('chatMenuPop');
  const open = popup.hidden;
  popup.hidden = !open;
  element('chatMenuButton').setAttribute('aria-expanded', String(open));
  if (open) element('archiveConversation').focus();
});
element('groupInfoAction').addEventListener('click', () => {
  const current = active();
  closeChatMenu();
  if (current?.type === 'group') openGroupInfo(current.id);
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeChatMenu(); });
element('closeGroupInfo').addEventListener('click', () => element('groupInfoDialog').close());
element('emojiButton').addEventListener('click', () => {
  const current = active(); if (!current) return;
  input.setRangeText('🙂', input.selectionStart, input.selectionEnd, 'end');
  drafts.set(current.key, input.value); updateComposer(); input.focus();
});
input.addEventListener('input', () => { const current = active(); if (current) drafts.set(current.key, input.value); updateComposer(); });
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); element('composer').requestSubmit(); }
});
element('composer').addEventListener('submit', async event => {
  event.preventDefault(); const current = active(); const text = input.value;
  if (!current || !text.trim() || pending.has(current.key) || !connection?.isConnected()) return;
  if (text.length > 4000) { statuses.set(current.key, 'Messages must be at most 4000 characters.'); updateComposer(); return; }
  const key = current.key;
  drafts.set(key, text); pending.add(key); statuses.set(key, 'Sending…'); updateComposer();
  try {
    let attempt = unconfirmed.get(key);
    if (!attempt || attempt.text !== text) {
      attempt = { text, messageId: randomId() };
      unconfirmed.set(key, attempt);
    }
    const ack = current.type === 'group'
      ? await connection.sendGroup(current.id, text, attempt.messageId)
      : await connection.sendChat(current.id, text, attempt.messageId);
    unconfirmed.delete(key);
    state.add(current.type === 'group' ? {
      type: 'group_chat', id: ack.id, messageId: ack.messageId, groupId: current.id,
      groupName: state.group(current.id)?.name, from: me.clientId, fromUsername: me.user.username,
      text, kind: 'text', createdAt: new Date().toISOString(),
    } : {
      type: 'chat', id: ack.id, messageId: ack.messageId, from: me.clientId, to: current.id,
      fromUsername: me.user.username, text, kind: 'text', createdAt: new Date().toISOString(),
    });
    if (drafts.get(key) === text) drafts.delete(key);
    if (active()?.key === key && input.value === text) input.value = '';
    statuses.set(key, 'Sent'); renderSidebar();
    if (active()?.key === key) renderThread();
  } catch (error) { statuses.set(key, `Not confirmed: ${error.message}. Your message is kept so you can retry.`); if (error.code === 'AUTH_ERROR') fail(error); }
  finally { pending.delete(key); updateComposer(); }
});
element('logoutButton').addEventListener('click', async () => {
  const button = element('logoutButton'); button.disabled = true;
  try { await requestJson('/api/auth/logout', { method: 'POST' }); stop(); location.assign('/signin'); }
  catch (error) { button.disabled = false; fail(error); }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    markVisibleRead(); renderSidebar(); refreshContacts();
    const current = active(); if (current) loadHistory(current);
  }
});
window.addEventListener('pagehide', stop);
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
initialize();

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
              state.addUser(result.request.peer); showConversations('chats'); selectPeer(result.request.peer.id);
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
