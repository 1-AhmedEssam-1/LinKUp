const { test, expect, chromium } = require('@playwright/test');
const { createTestDatabase } = require('./database-helper.cjs');
const { createNetworkServer } = require('../network/server');
const { account, befriend, PASSWORD } = require('./helpers.cjs');
let app, database;
test.beforeAll(async () => {
  database = await createTestDatabase();
  app = await createNetworkServer({ database, signupLimit: { limit: 100 }, loginLimit: { limit: 100 } });
  const address = await app.listen(0, '127.0.0.1'); app.base = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { await app?.close(); await database?.end(); });
test('voice attachment crosses HTTP and WebSocket and audio stays private', async ({ browser }) => {
  const alice = await account(app, 'VoiceAlice'), bob = await account(app, 'VoiceBob');
  await befriend(app, alice, bob);
  const ac = await signedContext(browser, alice), bc = await signedContext(browser, bob);
  try {
    const a = await ac.newPage(), b = await bc.newPage();
    const errors = []; a.on('pageerror', e => errors.push(e.message)); b.on('pageerror', e => errors.push(e.message));
    await a.goto(messenger() + '?protocol=http'); await b.goto(messenger());
    await openChat(a, bob.user.username); await openChat(b, alice.user.username);
    const wav = Buffer.alloc(16044); wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
    await a.locator('#voiceFile').setInputFiles({ name: 'voice.wav', mimeType: 'audio/wav', buffer: wav });
    await expect(a.locator('#voicePreview')).toBeVisible();
    await a.getByRole('button', { name: 'Send voice message', exact: true }).click();
    await expect(b.locator('.message-bubble audio')).toHaveCount(1);
    const path = await b.locator('.message-bubble audio').getAttribute('src');
    const audio = await bc.request.get(app.base + path, { headers: { Range: 'bytes=0-43' } });
    expect(audio.status()).toBe(206); expect(await audio.body()).toEqual(wav.subarray(0, 44));
    const anonymous = await browser.newContext();
    try { expect((await anonymous.request.get(app.base + path)).status()).toBe(401); } finally { await anonymous.close(); }
    await a.reload(); await openChat(a, bob.user.username); await expect(a.locator('.message-bubble audio')).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await ac.close(); await bc.close(); }
});
test('statistics panel shows live server data on mobile, closes and restores focus', async ({ browser }) => {
  const user = await account(app, 'MetricsUser');
  const context = await signedContext(browser, user, { viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto(messenger() + '?protocol=http');
    await expect(page.locator('#profileName')).toHaveText(user.user.username);
    await page.getByRole('button', { name: 'Server statistics', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Server statistics' })).toBeVisible();
    await expect(page.locator('#metricsStatus')).toContainText('Live');
    await expect(page.locator('[data-metric="httpPollingClients"]')).not.toHaveText('0');
    await expect(page.locator('[data-metric="acceptedMessages"]')).toHaveText(String(app.service.metrics().acceptedMessages));
    const fits = await page.locator('#metricsDialog').evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth);
    expect(fits).toBe(true);
    await page.keyboard.press('Escape'); await expect(page.locator('#metricsDialog')).not.toBeVisible();
    await expect(page.locator('#metricsToggle')).toBeFocused();
    await page.getByRole('button', { name: 'Server statistics', exact: true }).click();
    await expect(page.locator('#metricsStatus')).toContainText('Live');
    await page.getByRole('button', { name: 'Close statistics' }).click();
  } finally { await context.close(); }
});
const messenger = () => app.base + '/frontend/pages/messenger.html';
async function signedContext(browser, session, options = {}) {
  const context = await browser.newContext(options);
  await context.addCookies([{ name: 'linkup_session', value: session.token, url: app.base, httpOnly: true, sameSite: 'Strict' }]);
  return context;
}
async function openChat(page, username) {
  await page.getByRole('button', { name: `Chat with ${username}`, exact: true }).click();
  await expect(page.locator('#chatName')).toHaveText(username);
}
async function send(page, text) {
  await page.locator('#messageInput').fill(text);
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.locator('#composerStatus')).toHaveText('Sent');
}
async function openCreateGroup(page) {
  await page.locator('#newConversation').click();
  await page.getByRole('menuitem', { name: 'Create a group', exact: true }).click();
  await expect(page.locator('#groupPanel')).toBeVisible();
}
async function createGroup(page, name, members) {
  await openCreateGroup(page);
  await page.locator('#groupName').fill(name);
  for (let index = 0; index < members.length; index++) {
    await page.locator('#groupMembers input').nth(index).fill(members[index]);
    await expect(page.locator('#groupMembers .group-member').nth(index).locator('.member-status')).toHaveClass(/success/);
  }
  await expect(page.locator('#createGroupButton')).toBeEnabled();
  await page.locator('#createGroupButton').click();
  await expect(page.locator('#groupPanel')).toBeHidden();
  await expect(page.locator('#chatName')).toHaveText(name);
}
async function openGroup(page, name) {
  await page.getByRole('button', { name: `Open group ${name}`, exact: true }).click();
  await expect(page.locator('#chatName')).toHaveText(name);
}
function wavBuffer() {
  const wav = Buffer.alloc(16044); wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
  return wav;
}

test('real login, private two-way chat, account profile, reload history and logout', async ({ browser }) => {
  const alice = await account(app, 'FrontendAlice'), bob = await account(app, 'FrontendBob'), charlie = await account(app, 'FrontendCharlie');
  await befriend(app, alice, bob);
  await befriend(app, alice, charlie);
  const aContext = await browser.newContext();
  const bContext = await signedContext(browser, bob), cContext = await signedContext(browser, charlie);
  try {
    const a = await aContext.newPage(), b = await bContext.newPage(), c = await cContext.newPage();
    const errors = []; for (const page of [a, b, c]) page.on('pageerror', error => errors.push(error.message));
    await a.goto(app.base + '/signin');
    await a.locator('#loginUsername').fill(alice.user.username); await a.locator('#loginPassword').fill(PASSWORD);
    await a.locator('#loginForm button[type="submit"]').click();
    await expect(a).toHaveURL(messenger()); await expect(a.locator('#profileName')).toHaveText(alice.user.username);
    await b.goto(messenger()); await c.goto(messenger());
    await openChat(a, bob.user.username); await openChat(b, alice.user.username);
    const text = 'مرحبا "quotes" | {braces} \\ literal \\n\nSecond line';
    await send(a, text);
    await expect(b.locator('.message-bubble').filter({ hasText: 'Second line' })).toHaveText(text);
    await send(b, 'Reply from Bob'); await expect(a.locator('.message-bubble').filter({ hasText: 'Reply from Bob' })).toHaveCount(1);
    await openChat(c, alice.user.username); await expect(c.locator('.message-bubble')).toHaveCount(0);
    await a.reload(); await openChat(a, bob.user.username);
    await expect(a.locator('.message-bubble')).toHaveCount(2);
    await expect(a.locator('.message-bubble').filter({ hasText: 'Second line' })).toHaveCount(1);
    await a.screenshot({ path: 'test-results/messenger-desktop.png' });
    await a.locator('#themeToggle').click();
    await expect(a.locator('html')).toHaveAttribute('data-theme', 'dark');
    await a.screenshot({ path: 'test-results/messenger-dark.png' });
    await a.getByRole('button', { name: 'Log out', exact: true }).click();
    await expect(a.locator('#loginForm')).toBeVisible();
    expect((await aContext.request.get(app.base + '/api/auth/me')).status()).toBe(401);
    expect(errors).toEqual([]);
  } finally { await aContext.close(); await bContext.close(); await cContext.close(); }
});

test('HTTP phone layout, automatic offline recovery, unread markers and exact text', async ({ browser }) => {
  const alice = await account(app, 'MobileAlice'), bob = await account(app, 'MobileBob');
  await befriend(app, alice, bob);
  const aContext = await signedContext(browser, alice);
  const bContext = await signedContext(browser, bob, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const a = await aContext.newPage(), b = await bContext.newPage();
    await a.goto(messenger()); await b.goto(messenger() + '?protocol=http');
    await expect(b.locator('#connectionStatus')).toHaveText('Connected');
    expect(await b.evaluate(() => innerWidth)).toBe(390);
    expect(await b.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await openChat(a, bob.user.username); await openChat(b, alice.user.username);
    await expect(b.locator('.messenger-dashboard')).toHaveClass(/chat-open/);
    await b.getByRole('button', { name: 'Back to conversations' }).click();
    await bContext.setOffline(true); await expect(b.locator('#connectionStatus')).toHaveText('Reconnecting…');
    await send(a, 'Offline numbered message 1'); await send(a, 'Offline numbered message 2');
    await bContext.setOffline(false); await expect(b.locator('#connectionStatus')).toHaveText('Connected');
    const card = b.getByRole('button', { name: `Chat with ${alice.user.username}`, exact: true });
    await expect(card.locator('.unread-badge')).toHaveText('2');
    await card.click(); await expect(b.locator('.message-bubble')).toHaveCount(2);
    await expect(card.locator('.unread-badge')).toHaveCount(0);
    await b.waitForTimeout(600); await expect(b.locator('.message-bubble')).toHaveCount(2);
    await send(b, 'Reply from phone');
    await b.screenshot({ path: 'test-results/messenger-mobile.png' });
    await expect(a.locator('.message-bubble').filter({ hasText: 'Reply from phone' })).toHaveCount(1);
    await b.getByRole('button', { name: 'Conversation actions', exact: true }).click();
    await b.locator('#archiveConversation').click();
    await b.getByRole('tab', { name: 'Archive', exact: true }).click();
    await expect(b.getByRole('button', { name: `Chat with ${alice.user.username}`, exact: true })).toBeVisible();
    await send(a, 'Archived unread message');
    await expect(b.locator('#archiveUnreadCount')).toHaveText('1');
    await expect(b.locator('#chatUnreadCount')).toBeHidden();
    await b.getByRole('button', { name: `Chat with ${alice.user.username}`, exact: true }).click();
    await expect(b.locator('#archiveUnreadCount')).toBeHidden();
  } finally { await aContext.close(); await bContext.close(); }
});

test('failed confirmation preserves draft and manual retry does not duplicate a committed message', async ({ browser }) => {
  const alice = await account(app, 'RetryAlice'), bob = await account(app, 'RetryBob');
  await befriend(app, alice, bob);
  const context = await signedContext(browser, alice);
  try {
    const page = await context.newPage(); await page.goto(messenger() + '?protocol=http'); await openChat(page, bob.user.username);
    await page.route('**/messages', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      // Commit for real, then simulate a lost/unusable acknowledgement.
      await route.fetch();
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SERVER_ERROR', error: 'Confirmation unavailable' }) });
    });
    await page.locator('#messageInput').fill('Keep this uncertain message');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.locator('#composerStatus')).toContainText('Not confirmed');
    await expect(page.locator('#messageInput')).toHaveValue('Keep this uncertain message');
    await page.unroute('**/messages'); await send(page, 'Keep this uncertain message');
    expect((await database.query('SELECT count(*) AS n FROM messages WHERE sender_id = $1 AND recipient_id = $2', [alice.clientId, bob.clientId])).rows[0].n).toBe('1');
    await expect(page.locator('.message-bubble')).toHaveCount(1);
    await expect(page.locator('#messageInput')).toHaveValue('');
  } finally { await context.close(); }
});

test('unauthenticated direct messenger access redirects to sign-in', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage(); await page.goto(messenger());
    await expect(page.locator('#loginForm')).toBeVisible();
    await expect(page).toHaveURL(/homepage\.html\?tab=login/);
  } finally { await context.close(); }
});

test('phone friend request must be accepted before chat, and live names never show UUIDs', async ({ browser }) => {
  const alice = await account(app, 'RequestAlice'), bob = await account(app, 'RequestBob');
  const aContext = await signedContext(browser, alice);
  const bContext = await signedContext(browser, bob, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const a = await aContext.newPage(), b = await bContext.newPage();
    await a.goto(messenger()); await b.goto(messenger());
    await expect(a.locator('#connectionStatus')).toHaveText('Connected');
    await expect(a.locator('.conversation-card')).toHaveCount(0);
    await expect(a.locator('#sendMessage')).toBeDisabled();
    await a.locator('#newConversation').click();
    await a.getByRole('menuitem', { name: 'Add a friend', exact: true }).click();
    await a.locator('#friendUsername').fill(bob.user.username);
    await a.getByRole('button', { name: 'Send friend request', exact: true }).click();
    await expect(a.locator('#friendFeedback')).toContainText('You can chat after they accept');
    await expect(a.locator('#outgoingRequests')).toContainText(bob.user.username);
    const denied = await aContext.request.post(app.base + '/messages', { data: {
      type: 'chat', messageId: 'before-acceptance', to: bob.clientId, text: 'Must be blocked',
    } });
    expect(denied.status()).toBe(403);
    await expect(b.locator('#friendRequestCount')).toHaveText('1');
    await b.locator('#friendRequestsNav').click();
    await expect(b.locator('#incomingRequests')).toContainText(alice.user.username);
    await b.screenshot({ path: 'test-results/friend-requests-mobile.png' });
    await b.getByRole('button', { name: `Accept request from ${alice.user.username}`, exact: true }).click();
    await expect(b.locator('#chatName')).toHaveText(alice.user.username);
    await a.getByRole('button', { name: 'Chats', exact: true }).click();
    await openChat(a, bob.user.username);
    await send(a, 'We are friends now');
    await expect(b.locator('.message-bubble')).toHaveText('We are friends now');
    await expect(b.locator('#chatName')).not.toHaveText(alice.clientId);
    await expect(b.locator('.conversation-card')).not.toContainText(alice.clientId);
    expect(await b.evaluate(() => innerWidth)).toBe(390);
    await b.reload(); await openChat(b, alice.user.username);
    await expect(b.locator('#chatName')).toHaveText(alice.user.username);
    await expect(b.locator('.message-bubble')).toHaveCount(1);
  } finally { await aContext.close(); await bContext.close(); }
});

test('group creation validates usernames inline, shows sender names, history, info and voice', async ({ browser }) => {
  const alice = await account(app, 'GroupAlice'), bob = await account(app, 'GroupBob');
  const ac = await signedContext(browser, alice), bc = await signedContext(browser, bob);
  try {
    const a = await ac.newPage(), b = await bc.newPage();
    const errors = []; a.on('pageerror', error => errors.push(error.message)); b.on('pageerror', error => errors.push(error.message));
    await a.goto(messenger()); await b.goto(messenger());
    await expect(a.locator('#connectionStatus')).toHaveText('Connected');
    await expect(b.locator('#connectionStatus')).toHaveText('Connected');

    // An invalid username keeps its inline message and leaves creation disabled.
    await openCreateGroup(a);
    await a.locator('#groupName').fill('Study Group');
    await a.locator('#groupMembers input').first().fill('NoSuchUser');
    await expect(a.locator('#groupMembers .group-member').first().locator('.member-status')).toContainText('No account has that username');
    await expect(a.locator('#createGroupButton')).toBeDisabled();
    await expect(a.locator('#groupName')).toHaveValue('Study Group');

    // A valid username enables creation and opens another always-available slot.
    await a.locator('#groupMembers input').first().fill(bob.user.username);
    await expect(a.locator('#groupMembers .group-member').first().locator('.member-status')).toHaveClass(/success/);
    await expect(a.locator('#groupMembers input')).toHaveCount(2);
    await expect(a.locator('#createGroupButton')).toBeEnabled();
    await a.locator('#createGroupButton').click();
    await expect(a.locator('#groupPanel')).toBeHidden();
    await expect(a.locator('#chatName')).toHaveText('Study Group');
    await expect(a.locator('#chatStatus')).toContainText('2 members');
    await expect(a.getByRole('button', { name: 'Open group Study Group', exact: true })).toBeVisible();

    await send(a, 'Hello group from Alice');
    await b.locator('.nav-item[data-section="Groups"]').click();
    await openGroup(b, 'Study Group');
    await expect(b.locator('.message-bubble').filter({ hasText: 'Hello group from Alice' })).toHaveCount(1);
    await expect(b.locator('.message-row').filter({ hasText: 'Hello group from Alice' }).locator('.message-sender')).toHaveText('GroupAlice');
    await send(b, 'Reply from Bob');
    await expect(a.locator('.message-bubble').filter({ hasText: 'Reply from Bob' })).toHaveCount(1);
    await expect(a.locator('.message-row').filter({ hasText: 'Reply from Bob' }).locator('.message-sender')).toHaveText('GroupBob');

    await a.getByRole('button', { name: 'Conversation actions', exact: true }).click();
    await a.locator('#groupInfoAction').click();
    await expect(a.locator('#groupInfoDialog')).toBeVisible();
    await expect(a.locator('#groupInfoMeta')).toContainText('Owner GroupAlice');
    await expect(a.locator('#groupInfoMembers')).toContainText('GroupBob');
    await a.locator('#closeGroupInfo').click();

    const wav = wavBuffer();
    await a.locator('#voiceFile').setInputFiles({ name: 'group-voice.wav', mimeType: 'audio/wav', buffer: wav });
    await expect(a.locator('#voicePreview')).toBeVisible();
    await a.getByRole('button', { name: 'Send voice message', exact: true }).click();
    await expect(b.locator('.message-bubble audio')).toHaveCount(1);
    const source = await b.locator('.message-bubble audio').getAttribute('src');
    expect(source).toMatch(/^\/api\/groups\/messages\/\d+\/audio$/);
    expect((await bc.request.get(app.base + source)).status()).toBe(200);

    await a.reload(); await a.locator('.nav-item[data-section="Groups"]').click();
    await openGroup(a, 'Study Group');
    await expect(a.locator('.message-bubble').filter({ hasText: 'Reply from Bob' })).toHaveCount(1);
    await expect(a.locator('.message-bubble audio')).toHaveCount(1);

    await a.getByRole('button', { name: 'Conversation actions', exact: true }).click();
    await a.locator('#groupInfoAction').click();
    await expect(a.locator('#groupInfoDialog')).toBeVisible();
    await a.locator('#archiveGroup').click();
    await a.getByRole('tab', { name: 'Archive', exact: true }).click();
    await expect(a.getByRole('button', { name: 'Open group Study Group', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ac.close(); await bc.close(); }
});

test('group text crosses HTTP polling and WebSocket without duplicates', async ({ browser }) => {
  const alice = await account(app, 'GroupHttpAlice'), bob = await account(app, 'GroupHttpBob');
  const ac = await signedContext(browser, alice), bc = await signedContext(browser, bob);
  try {
    const a = await ac.newPage(), b = await bc.newPage();
    await a.goto(messenger() + '?protocol=http'); await b.goto(messenger());
    await expect(a.locator('#connectionStatus')).toHaveText('Connected');
    await expect(b.locator('#connectionStatus')).toHaveText('Connected');
    await createGroup(a, 'HTTP Group', [bob.user.username]);
    await b.locator('.nav-item[data-section="Groups"]').click();
    await openGroup(b, 'HTTP Group');
    await send(a, 'HTTP group text');
    await expect(b.locator('.message-bubble').filter({ hasText: 'HTTP group text' })).toHaveCount(1);
    await send(b, 'WS group reply');
    await expect(a.locator('.message-bubble').filter({ hasText: 'WS group reply' })).toHaveCount(1);
    await a.waitForTimeout(900);
    await expect(a.locator('.message-bubble').filter({ hasText: 'WS group reply' })).toHaveCount(1);
    await expect(a.locator('.message-bubble').filter({ hasText: 'HTTP group text' })).toHaveCount(1);
  } finally { await ac.close(); await bc.close(); }
});

test('desktop dashboard expands, collapses the profile rail and scrolls the middle column', async ({ browser }) => {
  const alice = await account(app, 'LayoutAlice');
  const context = await signedContext(browser, alice, { viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(messenger() + '?protocol=http');
    await expect(page.locator('#connectionStatus')).toHaveText('Connected');

    const layout = await page.evaluate(() => ({
      viewport: innerWidth,
      width: document.querySelector('.messenger-dashboard').getBoundingClientRect().width,
      rail: document.querySelector('#profileSidebar').getBoundingClientRect().width,
      middle: document.querySelector('.conversation-sidebar').getBoundingClientRect().width,
      chat: document.querySelector('.active-chat').getBoundingClientRect().width,
    }));
    expect(layout.width).toBeGreaterThanOrEqual(layout.viewport - 40);
    expect(layout.width).toBeLessThanOrEqual(1800);
    expect(layout.rail).toBeGreaterThan(150);

    await page.locator('#profileAvatar').click();
    await expect(page.locator('.dashboard-columns')).toHaveClass(/profile-collapsed/);
    await expect(page.locator('#profileAvatar')).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(() => page.locator('#profileSidebar').evaluate(element => element.getBoundingClientRect().width))
      .toBeLessThan(100);
    const collapsed = await page.evaluate(() => ({
      middle: document.querySelector('.conversation-sidebar').getBoundingClientRect().width,
      chat: document.querySelector('.active-chat').getBoundingClientRect().width,
    }));
    expect(Math.abs(collapsed.middle - layout.middle)).toBeLessThan(5);
    expect(collapsed.chat).toBeGreaterThan(layout.chat + 100);
    await expect(page.locator('#profileName')).toBeHidden();
    await expect(page.locator('.nav-item[data-section="Chats"] .nav-icon')).toBeVisible();

    await page.reload();
    await expect(page.locator('#connectionStatus')).toHaveText('Connected');
    await expect(page.locator('.dashboard-columns')).toHaveClass(/profile-collapsed/);
    await expect(page.locator('#profileAvatar')).toHaveAttribute('aria-expanded', 'false');

    await page.locator('#profileAvatar').click();
    await expect(page.locator('.dashboard-columns')).not.toHaveClass(/profile-collapsed/);
    await expect(page.locator('#profileAvatar')).toHaveAttribute('aria-expanded', 'true');

    await page.locator('.filter-tab[data-filter="groups"]').click();
    await expect(page.locator('.nav-item[data-section="Groups"]')).toHaveClass(/active/);
    await expect(page.locator('.nav-item[data-section="Chats"]')).not.toHaveClass(/active/);
    await expect(page.locator('.nav-item[data-section="Friend Requests"]')).not.toHaveClass(/active/);
    await expect(page.locator('#sectionTitle')).toHaveText('Groups');
    await page.locator('.filter-tab[data-filter="chats"]').click();
    await expect(page.locator('.nav-item[data-section="Chats"]')).toHaveClass(/active/);
    await expect(page.locator('.nav-item[data-section="Groups"]')).not.toHaveClass(/active/);
    await expect(page.locator('#sectionTitle')).toHaveText('Chats');

    const listScroll = await page.evaluate(() => {
      const list = document.querySelector('#conversationList');
      for (let index = 0; index < 40; index++) {
        const card = document.createElement('button');
        card.type = 'button'; card.className = 'conversation-card';
        card.innerHTML = `<span class="avatar">P${index}</span><span class="conversation-copy"><span class="conversation-name">Person ${index}</span></span>`;
        list.append(card);
      }
      const before = list.scrollTop; list.scrollTop = list.scrollHeight;
      return { scrollable: list.scrollHeight > list.clientHeight, moved: list.scrollTop > before };
    });
    expect(listScroll).toEqual({ scrollable: true, moved: true });

    await openCreateGroup(page);
    const groupScroll = await page.evaluate(() => {
      const panel = document.querySelector('#groupPanel'), members = document.querySelector('#groupMembers');
      for (let index = 0; index < 40; index++) {
        const member = document.createElement('div'); member.className = 'group-member';
        member.innerHTML = `<input type="text" placeholder="Member ${index}"><p class="member-status">Potential member ${index}</p>`;
        members.append(member);
      }
      const before = panel.scrollTop; panel.scrollTop = panel.scrollHeight;
      return { scrollable: panel.scrollHeight > panel.clientHeight, moved: panel.scrollTop > before };
    });
    expect(groupScroll).toEqual({ scrollable: true, moved: true });
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

test('signup replaces the card with a success state and login link', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(app.base + '/signup');
    await expect(page.locator('#registerForm')).toBeVisible();
    await page.locator('#registerUsername').fill('SignupSuccess');
    await page.locator('#registerPassword').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign up', exact: true }).click();
    await expect(page.locator('#registerSuccess')).toBeVisible();
    await expect(page.locator('#registerSuccess h1')).toHaveText('Account Created Successfully!');
    await expect(page.locator('#registerForm')).toBeHidden();
    await page.getByRole('link', { name: 'Go to login', exact: true }).click();
    await expect(page).toHaveURL(/homepage\.html\?tab=login/);
    await expect(page.locator('#loginForm')).toBeVisible();
  } finally { await context.close(); }
});
