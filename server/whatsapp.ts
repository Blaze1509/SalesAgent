import { EventEmitter } from 'node:events';
import QRCode from 'qrcode';
import type { AttachmentInfo, Connection } from '../shared/contracts.js';
import { HttpError } from './errors.js';

export interface SendAttachment extends AttachmentInfo { buffer: Buffer }
interface WhatsAppEvents {
  qr: [string];
  authenticated: [];
  ready: [];
  auth_failure: [unknown];
  disconnected: [string];
  change_state: [string];
  message_ack: [{ id: { _serialized: string }; fromMe: boolean }, number];
  message: [{ from: string; body: string }];
}

export interface WhatsAppClient {
  on<K extends keyof WhatsAppEvents>(event: K, handler: (...args: WhatsAppEvents[K]) => void): void;
  removeAllListeners(): void;
  initialize(): Promise<void>;
  destroy(): Promise<void>;
  logout(): Promise<void>;
  getState(): Promise<string | null>;
  getNumberId(number: string): Promise<{ _serialized: string } | null>;
  resolveSender?(sender: string): Promise<string | undefined>;
  send(recipient: string, content: string, attachment: SendAttachment | null): Promise<{ id: string; ack: number }>;
}

const restrictions = new Set(['TOS_BLOCK', 'SMB_TOS_BLOCK', 'PROXYBLOCK']);
const recoverableStates = new Set(['CONNECTED', 'OPENING', 'PAIRING', 'TIMEOUT']);

export class WhatsAppManager extends EventEmitter<{
  connection: [Connection];
  ack: [string, number];
  optOut: [string];
  restricted: [];
}> {
  private client?: WhatsAppClient;
  private initialization?: Promise<void>;
  private startupTimer?: ReturnType<typeof setTimeout>;
  private operations: Promise<unknown> = Promise.resolve();
  private state: Connection;
  private qrRevision = 0;
  private closing = false;

  constructor(private factory: () => WhatsAppClient | Promise<WhatsAppClient>, restricted = false, private clearLocalSession?: () => Promise<void>) {
    super();
    this.state = restricted ? { status: 'restricted', detail: 'WhatsApp reported a restriction. Sending is disabled.' } : { status: 'offline' };
  }

  snapshot() { return this.state; }

  private publish(status: Connection['status'], detail?: string, qr?: string) {
    clearTimeout(this.startupTimer);
    ++this.qrRevision;
    this.state = { status, ...(detail && { detail }), ...(qr && { qr }) };
    this.emit('connection', this.state);
  }

  private serialize<T>(operation: () => Promise<T>) {
    const result = this.operations.then(operation);
    this.operations = result.catch(() => undefined);
    return result;
  }

  connect(force = false) {
    return this.serialize(async () => {
      if (this.closing || this.state.status === 'restricted') return this.state;
      if (!force && ['starting', 'qr', 'authenticating', 'ready'].includes(this.state.status)) return this.state;
      this.publish('starting');
      try {
        await this.dispose();
        const client = await this.factory();
        this.client = client;
        this.bind(client);
        this.startupTimer = setTimeout(() => {
          if (this.client !== client || this.state.status !== 'starting' || this.closing) return;
          this.publish('failed', 'WhatsApp did not finish loading. Check your internet connection and reconnect.');
          void this.serialize(async () => {
            if (this.client === client && this.state.status === 'failed') await this.dispose();
          }).catch(() => undefined);
        }, 75_000).unref();
        this.initialization = Promise.resolve().then(async () => {
          await client.initialize();
          if (this.client !== client || this.closing) return;
          const state = await client.getState().catch(() => null);
          if (this.client === client && state && restrictions.has(state)) this.restrict();
        }).catch(() => {
          if (this.client === client && this.state.status !== 'restricted') {
            this.publish('failed', 'WhatsApp could not start. Check the browser and your internet connection.');
            void client.destroy().catch(() => undefined);
          }
        });
      } catch (error) {
        this.publish('failed', error instanceof HttpError ? error.message : 'Could not restart the browser.');
      }
      return this.state;
    });
  }

  logout() {
    return this.serialize(async () => {
      const restricted = this.state.status === 'restricted';
      if (!restricted) this.publish('offline');
      try {
        if (this.client) await this.dispose(true);
        else await this.clearLocalSession?.();
      } catch {
        if (!restricted) this.publish('failed', 'Logout could not complete. Try again or unlink the device from your phone.');
        throw new HttpError(503, 'Logout could not complete.');
      }
      return this.state;
    });
  }

  shutdown() {
    this.closing = true;
    return this.serialize(async () => {
      await this.dispose();
    });
  }

  private async dispose(logout = false) {
    clearTimeout(this.startupTimer);
    const client = this.client;
    const initialization = this.initialization;
    if (!client) return;
    this.client = undefined;
    this.initialization = undefined;
    client.removeAllListeners();
    try {
      if (logout) await client.logout();
    } finally {
      try {
        await client.destroy();
      } finally {
        // Initialization can still be launching a browser when the first cleanup runs.
        await initialization;
        await client.destroy();
        if (logout) await this.clearLocalSession?.();
      }
    }
  }

  private restrict() {
    if (this.state.status === 'restricted') return;
    this.publish('restricted', 'WhatsApp reported a restriction. Sending is disabled.');
    this.emit('restricted');
  }

  private bind(client: WhatsAppClient) {
    const active = () => this.client === client && !this.closing;
    const disconnect = (reason: string) => {
      if (!active() || this.state.status === 'restricted') return;
      if (restrictions.has(reason)) {
        this.restrict();
      } else {
        this.publish('offline', reason === 'Max qrcode retries reached'
          ? 'The QR code expired. Reconnect to get a new one.'
          : 'WhatsApp disconnected. Reconnect to continue.');
      }
    };
    client.on('qr', (value) => {
      if (!active() || this.state.status === 'restricted') return;
      this.publish('qr');
      const revision = this.qrRevision;
      void QRCode.toDataURL(value, { width: 320, margin: 2 }).then((qr) => {
        if (active() && revision === this.qrRevision) this.publish('qr', undefined, qr);
      }).catch(() => {
        if (active() && revision === this.qrRevision) this.publish('failed', 'Could not display the QR code. Reconnect to refresh it.');
      });
    });
    client.on('authenticated', () => {
      if (active() && this.state.status !== 'restricted') this.publish('authenticating');
    });
    client.on('ready', () => {
      if (active() && this.state.status !== 'restricted') this.publish('ready');
    });
    client.on('auth_failure', () => {
      if (active() && this.state.status !== 'restricted') this.publish('failed', 'WhatsApp authentication failed. Reconnect or unlink the device on your phone.');
    });
    client.on('change_state', (state) => {
      if (!recoverableStates.has(state)) disconnect(state);
      else if (active() && this.state.status === 'ready' && state !== 'CONNECTED') {
        this.publish('authenticating', 'Waiting for WhatsApp to reconnect.');
      } else if (active() && state === 'CONNECTED' && this.state.detail === 'Waiting for WhatsApp to reconnect.') {
        this.publish('ready');
      }
    });
    client.on('disconnected', disconnect);
    client.on('message_ack', (message, ack) => {
      if (active() && message.fromMe) this.emit('ack', message.id._serialized, ack);
    });
    client.on('message', (message) => {
      if (!active() || !/^(stop|unsubscribe)$/i.test(message.body.trim())) return;
      const sender = /^(\d+)@c\.us$/.exec(message.from);
      if (sender) this.emit('optOut', '+' + sender[1]);
      else if (/^\d+@lid$/.test(message.from)) {
        void client.resolveSender?.(message.from).then((phone) => {
          const number = /^(\d+)(?:@c\.us)?$/.exec(phone ?? '');
          if (active() && number) this.emit('optOut', '+' + number[1]);
        }).catch(() => undefined);
      }
    });
  }

  readyClient() {
    if (this.closing || !this.client || this.state.status !== 'ready') throw new HttpError(503, 'Connect WhatsApp before sending a message.');
    return this.client;
  }

  async checkClient(expected: WhatsAppClient) {
    const state = await expected.getState();
    if (this.client === expected && state && restrictions.has(state)) {
      this.restrict();
    }
    if (this.readyClient() !== expected || state !== 'CONNECTED') throw new HttpError(503, 'The WhatsApp session is unavailable.');
  }
}
