import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { SendAttachment, WhatsAppClient } from './whatsapp.js';

export class MockClient extends EventEmitter implements WhatsAppClient {
  state = 'CONNECTED';
  registered = true;
  ack = 0;
  earlyAck?: number;
  errorOnSend = false;
  initializeHook?: () => Promise<void>;
  sent: { id: string; recipient: string; content: string; attachment: SendAttachment | null }[] = [];
  destroyed = 0;
  loggedOut = 0;

  async initialize() { await this.initializeHook?.(); }
  async destroy() { this.destroyed++; }
  async logout() { this.loggedOut++; }
  async getState() { return this.state; }
  async getNumberId(number: string) { return this.registered ? { _serialized: number + '@c.us' } : null; }
  async resolveSender() { return '919876543210@c.us'; }

  async send(recipient: string, content: string, attachment: SendAttachment | null) {
    const id = randomUUID();
    this.sent.push({ id, recipient, content, attachment });
    if (this.earlyAck !== undefined) this.emitAck(id, this.earlyAck);
    if (this.errorOnSend) throw new Error('Mock browser interrupted');
    return { id, ack: this.ack };
  }

  emitAck(id: string, ack: number, fromMe = true) {
    this.emit('message_ack', { id: { _serialized: id }, fromMe }, ack);
  }
}
