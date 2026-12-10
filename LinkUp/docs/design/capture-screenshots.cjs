// Reproducible UI capture for the LinkUp design report.
// Starts an isolated server on an ephemeral loopback port with a disposable
// PGlite database, seeds realistic accounts/chats/group/voice, then captures
// desktop and mobile screenshots with the real frontend. It never reads .env
// data or connects to the configured PostgreSQL instance.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { chromium } = require('@playwright/test');
const { createNetworkServer } = require('../../network/server');
const { createTestDatabase } = require('../../tests/database-helper.cjs');
const { account, befriend, request, PASSWORD } = require('../../tests/helpers.cjs');

const OUT = path.resolve(__dirname, 'assets');
const PASSWORD_LONG = PASSWORD;

function wav() {
  const buffer = Buffer.alloc(16044);
  buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(16000, 28); buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(16000, 40);
  return buffer;
}

async function seed(app) {
  const mariam = await account(app, 'mariam.hassan');
  const omar = await account(app, 'omar.khaled');
  const salma = await account(app, 'salma.nabil');
  const youssef = await account(app, 'youssef.adel');
  const nour = await account(app, 'nour.ibrahim');
  const karim = await account(app, 'karim.mostafa');
  const layla = await account(app, 'layla.fahmy');

  await befriend(app, mariam, omar);
  await befriend(app, mariam, salma);
  await befriend(app, mariam, youssef);

  // Two incoming requests and one outgoing request for the Friend Requests view.
  for (const sender of [nour, karim]) {
    const sent = await request(app, '/api/friends/requests', { method: 'POST', session: sender, body: { username: mariam.user.username } });
    if (sent.status !== 201) throw new Error(`incoming request failed: ${sent.status} ${JSON.stringify(sent.data)}`);
  }
  const outgoing = await request(app, '/api/friends/requests', { method: 'POST', session: mariam, body: { username: layla.user.username } });
  if (outgoing.status !== 201) throw new Error(`outgoing request failed: ${outgoing.status}`);

  const sendPrivate = async (from, to, text) => {
    const result = await request(app, '/messages', { method: 'POST', session: from, body: {
      type: 'chat', messageId: randomUUID(), to: to.clientId, text,
    } });
    if (result.status !== 202) throw new Error(`private send failed: ${result.status} ${JSON.stringify(result.data)}`);
  };

  await sendPrivate(omar, mariam, 'Hey Mariam! Did you finish the network lab report?');
  await sendPrivate(mariam, omar, 'Almost. I am testing the HTTP polling client now.');
  await sendPrivate(omar, mariam, 'Nice. Reconnect replay worked on my phone after airplane mode.');
  await sendPrivate(mariam, omar, 'Same here. Both transports share the same history.');
  await sendPrivate(omar, mariam, 'I will review the transport section tonight.');
  await sendPrivate(salma, mariam, 'Can you send me the group voice test notes?');
  await sendPrivate(mariam, salma, 'Sure, I just pushed them to the repository.');
  await sendPrivate(youssef, mariam, 'The metrics panel looks great on a phone.');

  const groupId = randomUUID();
  const created = await request(app, '/api/groups', { method: 'POST', session: mariam, body: {
    groupId, name: 'CSEN 503 Study Group',
    members: [omar.user.username, salma.user.username, youssef.user.username],
  } });
  if (created.status !== 201) throw new Error(`group create failed: ${created.status} ${JSON.stringify(created.data)}`);

  const sendGroup = async (from, text) => {
    const result = await request(app, `/api/groups/${groupId}/messages`, { method: 'POST', session: from, body: { messageId: randomUUID(), text } });
    if (result.status !== 202) throw new Error(`group send failed: ${result.status} ${JSON.stringify(result.data)}`);
  };
  await sendGroup(mariam, 'Welcome to the group! Share your sections here.');
  await sendGroup(omar, 'Transport layer notes are ready for review.');
  await sendGroup(salma, 'Voice upload tests now pass on both transports.');
  await sendGroup(youssef, 'I checked the HTTP polling cursor behaviour.');
  await sendGroup(mariam, 'Great. Let us meet after the lab tomorrow.');

  const secondGroupId = randomUUID();
  const second = await request(app, '/api/groups', { method: 'POST', session: mariam, body: {
    groupId: secondGroupId, name: 'Weekend Plans',
    members: [salma.user.username, youssef.user.username],
  } });
  if (second.status !== 201) throw new Error(`second group failed: ${second.status} ${JSON.stringify(second.data)}`);
  for (const [from, text] of [[salma, 'Cinema on Friday?'], [youssef, 'Works for me after 7 PM.']]) {
    const result = await request(app, `/api/groups/${secondGroupId}/messages`, { method: 'POST', session: from, body: { messageId: randomUUID(), text } });
    if (result.status !== 202) throw new Error(`second group send failed: ${result.status}`);
  }

  // A private voice message so the UI renders real playback controls.
  const voice = await request(app, `/api/messages/voice?${new URLSearchParams({
    to: omar.clientId, messageId: randomUUID(), durationMs: '4200',
  })}`, { method: 'POST', session: mariam, raw: wav(), headers: { 'Content-Type': 'audio/wav' } });
  if (voice.status !== 202) throw new Error(`voice send failed: ${voice.status} ${JSON.stringify(voice.data)}`);

  return { mariam, omar, salma, youssef, groupId };
}

async function shot(page, name, options = {}) {
  const target = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: target, animations: 'disabled', ...options });
  console.log(`captured ${name}.png`);
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const database = await createTestDatabase();
  const app = await createNetworkServer({ database, signupLimit: { limit: 1000 }, loginLimit: { limit: 1000 } });
  const address = await app.listen(0, '127.0.0.1');
  app.base = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const errors = [];
  try {
    const seeded = await seed(app);
    const messenger = app.base + '/frontend/pages/messenger.html';

    const signInContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 });
    try {
      const page = await signInContext.newPage();
      page.on('pageerror', error => errors.push(`sign-in: ${error.message}`));
      await page.goto(app.base + '/signin');
      await page.locator('#loginForm').waitFor({ state: 'visible' });
      await shot(page, 'sign-in');
      await page.locator('.auth-card').screenshot({ path: path.join(OUT, 'sign-in-card.png') });
      console.log('captured sign-in-card.png');
    } finally { await signInContext.close(); }

    const signupContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 });
    try {
      const page = await signupContext.newPage();
      page.on('pageerror', error => errors.push(`sign-up: ${error.message}`));
      await page.goto(app.base + '/signup');
      await page.locator('#registerUsername').fill('noor.adel');
      await page.locator('#registerPassword').fill(PASSWORD_LONG);
      await page.getByRole('button', { name: 'Sign up', exact: true }).click();
      await page.locator('#registerSuccess').waitFor({ state: 'visible' });
      await shot(page, 'signup-success');
      await page.locator('.auth-card').screenshot({ path: path.join(OUT, 'signup-success-card.png') });
      console.log('captured signup-success-card.png');
    } finally { await signupContext.close(); }

    const desktop = await browser.newContext({
      viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5,
    });
    await desktop.addCookies([{ name: 'linkup_session', value: seeded.mariam.token, url: app.base, httpOnly: true, sameSite: 'Strict' }]);
    const page = await desktop.newPage();
    page.on('pageerror', error => errors.push(`desktop: ${error.message}`));
    await page.goto(messenger);
    await page.locator('#connectionStatus').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('#connectionStatus')?.textContent === 'Connected');

    // Group creation form with one valid and one invalid username.
    await page.locator('#newConversation').click();
    await page.getByRole('menuitem', { name: 'Create a group', exact: true }).click();
    await page.locator('#groupName').fill('Senior Project Sprint');
    await page.locator('#groupMembers input').first().fill(seeded.omar.user.username);
    await page.locator('#groupMembers .group-member').first().locator('.member-status.success').waitFor();
    await page.locator('#groupMembers input').nth(1).fill('no.such.user');
    await page.locator('#groupMembers .group-member').nth(1).locator('.member-status.error').waitFor();
    await shot(page, 'group-create');
    await page.locator('.nav-item[data-section="Chats"]').click();

    // Group conversation with sender names and history.
    await page.locator('.nav-item[data-section="Groups"]').click();
    await page.getByRole('button', { name: 'Open group CSEN 503 Study Group', exact: true }).click();
    await page.locator('#chatName').filter({ hasText: 'CSEN 503 Study Group' }).waitFor();
    await page.waitForTimeout(400);
    await shot(page, 'group-chat');

    // Private conversation with text and voice history.
    await page.locator('.nav-item[data-section="Chats"]').click();
    await page.getByRole('button', { name: `Chat with ${seeded.omar.user.username}`, exact: true }).click();
    await page.locator('#chatName').filter({ hasText: seeded.omar.user.username }).waitFor();
    await page.locator('.message-bubble audio').last().waitFor();
    await page.waitForTimeout(500);
    await shot(page, 'desktop-chat');

    const voiceRow = page.locator('.message-row').filter({ has: page.locator('.message-bubble audio') }).last();
    await voiceRow.locator('.message-bubble').screenshot({ path: path.join(OUT, 'voice-closeup.png') });
    console.log('captured voice-closeup.png');

    // Friend requests with incoming and sent rows.
    await page.locator('#friendRequestsNav').click();
    await page.locator('#incomingRequests').filter({ hasText: 'nour.ibrahim' }).waitFor();
    await page.locator('#outgoingRequests').filter({ hasText: 'layla.fahmy' }).waitFor();
    await page.waitForTimeout(300);
    await shot(page, 'friend-requests');

    // Mobile uses the HTTP short-polling transport so the statistics panel
    // shows both a WebSocket and an active polling session.
    const mobile = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2.5, isMobile: true, hasTouch: true,
    });
    await mobile.addCookies([{ name: 'linkup_session', value: seeded.mariam.token, url: app.base, httpOnly: true, sameSite: 'Strict' }]);
    const phone = await mobile.newPage();
    phone.on('pageerror', error => errors.push(`mobile: ${error.message}`));
    await phone.goto(messenger + '?protocol=http');
    await phone.waitForFunction(() => document.querySelector('#connectionStatus')?.textContent === 'Connected');
    await phone.waitForTimeout(500);
    await shot(phone, 'mobile-list');
    await phone.getByRole('button', { name: `Chat with ${seeded.omar.user.username}`, exact: true }).click();
    await phone.locator('#chatName').filter({ hasText: seeded.omar.user.username }).waitFor();
    await phone.locator('.message-bubble audio').last().waitFor();
    await phone.waitForTimeout(400);
    await shot(phone, 'mobile-chat');

    // Statistics dialog while both transports are connected. Wait out the 8s
    // HTTP activity lease from seeding so the panel shows exactly one polling
    // session (the phone) alongside one WebSocket connection (this desktop).
    await page.waitForTimeout(8500);
    await page.locator('#metricsToggle').click();
    await page.locator('#metricsStatus').filter({ hasText: 'Live' }).waitFor();
    await page.waitForTimeout(1200);
    await shot(page, 'server-statistics');
    await page.locator('#closeMetrics').click();

    await mobile.close();
    await desktop.close();
    if (errors.length) throw new Error(`Page errors:\n${errors.join('\n')}`);
    console.log(`SEEDED base=${app.base} users=${Object.keys(seeded).length}`);
  } finally {
    await browser.close();
    await app.close();
    await database.end();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
