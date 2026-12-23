import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import puppeteer from 'puppeteer';
import { createApp } from './app.js';
import { browserExecutable, host, port } from './config.js';
import { MessageRepository } from './repository.js';
import { MessageService } from './message-service.js';
import { attachSocket } from './socket.js';
import { MockClient } from './test-fixtures.js';
import { WhatsAppManager } from './whatsapp.js';

test('dashboard links, confirms and submits a message, then renders live delivery and history changes', { timeout: 50_000 }, async (t) => {
  const executablePath = await browserExecutable();
  assert.ok(executablePath, 'Install Chrome or Edge or set RELAY_BROWSER_PATH.');
  const browser = await puppeteer.launch({ executablePath, headless: true, pipe: true });
  t.after(() => browser.close());
  const client = new MockClient();
  client.initializeHook = async () => { client.emit('qr', 'dashboard-mock-link'); };
  const repo = new MessageRepository(':memory:');
  const whatsapp = new WhatsAppManager(() => client);
  const service = new MessageService(repo, whatsapp);
  const server = createServer(createApp(whatsapp, service, repo, true));
  const sockets = attachSocket(server, whatsapp, service);
  t.after(async () => {
    await sockets.close();
    await whatsapp.shutdown();
    await service.drain();
    repo.close();
  });
  server.listen(port, host);
  await once(server, 'listening');

  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await page.setViewport({ width: 1280, height: 900 });
  const errors: unknown[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.goto(`http://${host}:${port}`, { waitUntil: 'networkidle0' });
  assert.equal(await page.$eval('select[aria-label="Country calling code"]', (el) => (el as HTMLSelectElement).value), 'IN');
  assert.equal(await page.$eval('button[type="submit"]', (el) => (el as HTMLButtonElement).disabled), true);
  assert.match(await page.$eval('.app-layout', (el) => getComputedStyle(el).display), /grid/);

  await page.locator('::-p-aria(Connect WhatsApp)').click();
  await page.waitForSelector('dialog img[alt="WhatsApp device linking QR code"]', { visible: true });
  client.emit('authenticated');
  client.emit('ready');
  await page.waitForSelector('dialog', { hidden: true });
  await page.waitForSelector('.connection-badge.ready');

  const content = 'Hello from the dashboard 👋\nhttps://example.com';
  await page.locator('#phone').fill('9876543210');
  await page.locator('#message').fill(content);
  await page.locator('input[type="checkbox"]').click();
  await page.locator('::-p-aria(Send message)').click();
  assert.equal(client.sent.length, 0);
  assert.match(await page.$eval('dialog p', (el) => el.textContent ?? ''), /\+919876543210/);
  await page.locator('::-p-aria(Confirm and send)').click();
  await page.waitForSelector('dialog', { hidden: true });
  await page.waitForSelector('tbody tr .badge.pending');
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0].content, content);

  client.emitAck(client.sent[0].id, 2);
  await page.waitForSelector('tbody tr .badge.delivered');
  t.diagnostic('WhatsApp delivery acknowledgement reached the dashboard');
  await page.locator('.history-link button').click();
  await page.waitForSelector('tbody tr .badge.delivered');
  t.diagnostic('Full history loaded');
  await page.locator('button[aria-label="Delete entry for +919876543210"]').click();
  await page.locator('dialog .button.danger').click();
  await page.waitForFunction(() => document.querySelector('.empty-history strong')?.textContent === 'No messages yet');
  t.diagnostic('Local history deletion reached the dashboard');
  await page.locator('.sidebar-footer button').click();
  await page.waitForSelector('html[data-theme="dark"]');
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.deepEqual(errors, []);
});

