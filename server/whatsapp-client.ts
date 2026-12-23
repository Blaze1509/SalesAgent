import whatsapp from 'whatsapp-web.js';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { browserExecutable, dataDir } from './config.js';
import { HttpError } from './errors.js';
import type { WhatsAppClient } from './whatsapp.js';

const authPath = resolve(dataDir, 'whatsapp');
export const sessionPath = resolve(authPath, 'session-relay');

export async function clearLocalSession() {
  await rm(sessionPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}

export async function createWhatsAppClient(): Promise<WhatsAppClient> {
  const executablePath = await browserExecutable();
  if (!executablePath) throw new HttpError(503, 'Install Chrome or Edge, or set RELAY_BROWSER_PATH to your browser.');
  const client = new whatsapp.Client({
    authStrategy: new whatsapp.LocalAuth({ dataPath: authPath, clientId: 'relay' }),
    // Use the browser's own user agent. The library supports false at runtime.
    // @ts-expect-error Upstream's declaration only accepts string.
    userAgent: false,
    webVersionCache: { type: 'none' },
    puppeteer: {
      executablePath, headless: true, timeout: 30_000, protocolTimeout: 45_000, pipe: true,
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      ignoreDefaultArgs: ['--disable-blink-features=AutomationControlled'],
    },
    authTimeoutMs: 60_000,
    qrMaxRetries: 8,
  });
  // whatsapp-web.js 1.34.8 still calls the browser method removed in Puppeteer 26.
  let managedBrowser: whatsapp.Client['pupBrowser'];
  Object.defineProperty(client, 'pupBrowser', {
    configurable: true,
    enumerable: true,
    get: () => managedBrowser,
    set(browser: whatsapp.Client['pupBrowser']) {
      managedBrowser = browser;
      if (browser && !('isConnected' in browser)) {
        Object.defineProperty(browser, 'isConnected', { configurable: true, value: () => browser.connected });
      }
    },
  });
  return {
    on: (event, handler) => { EventEmitter.prototype.on.call(client, event, handler); },
    removeAllListeners: () => { client.removeAllListeners(); },
    initialize: () => client.initialize(),
    destroy: async () => {
      await client.destroy();
    },
    logout: async () => {
      if (client.pupPage && !client.pupPage.isClosed() && client.info) {
        await client.logout();
      } else {
        if (client.pupBrowser?.connected) await client.destroy();
        await clearLocalSession();
      }
    },
    getState: () => client.getState(),
    getNumberId: (number) => client.getNumberId(number),
    resolveSender: async (sender) => {
      const [mapping] = await client.getContactLidAndPhone([sender]);
      return mapping?.pn;
    },
    send: async (recipient, content, attachment) => {
      const media = attachment && new whatsapp.MessageMedia(attachment.mime, attachment.buffer.toString('base64'), attachment.name, attachment.size);
      const message = media
        ? await client.sendMessage(recipient, media, { caption: content, sendMediaAsDocument: !/^(image|video)\//.test(media.mimetype), waitUntilMsgSent: false })
        : await client.sendMessage(recipient, content, { waitUntilMsgSent: false });
      if (!message?.id?._serialized) throw new Error('Missing WhatsApp message ID');
      return { id: message.id._serialized, ack: message.ack };
    },
  };
}
