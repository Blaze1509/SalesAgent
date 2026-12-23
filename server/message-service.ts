import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import type { MessageRecord } from '../shared/contracts.js';
import { HttpError } from './errors.js';
import type { MessageRepository } from './repository.js';
import type { SendAttachment, WhatsAppManager } from './whatsapp.js';

export class MessageService extends EventEmitter<{ changed: [MessageRecord]; deleted: [string] }> {
  private active?: Promise<MessageRecord>;
  private earlyAcks = new Map<string, Set<number>>();

  constructor(private repo: MessageRepository, private whatsapp: WhatsAppManager) {
    super();
    whatsapp.on('ack', (id, ack) => {
      const changed = repo.acknowledge(id, ack);
      if (changed) this.emit('changed', changed);
      else if (this.active && (this.earlyAcks.has(id) || this.earlyAcks.size < 256) && [-1, 0, 1, 2, 3, 4].includes(ack)) {
        const received = this.earlyAcks.get(id) ?? new Set<number>();
        received.add(ack);
        this.earlyAcks.set(id, received);
      }
    });
    whatsapp.on('restricted', () => repo.restrict());
    whatsapp.on('optOut', (recipient) => repo.optOut(recipient));
  }

  async submit(id: string, recipient: string, content: string, attachment: SendAttachment | null) {
    const fingerprint = createHash('sha256').update(JSON.stringify([recipient, content, attachment?.name])).update(attachment?.buffer ?? '').digest('hex');
    const replay = this.repo.replay(id, fingerprint);
    if (replay) return replay;
    if (this.repo.isOptedOut(recipient)) throw new HttpError(409, 'This recipient has opted out.');
    const client = this.whatsapp.readyClient();
    if (this.active) throw new HttpError(409, 'A message is already being submitted. Wait for it to finish.');
    const claim = this.repo.claim(id, fingerprint, recipient, content, attachment && {
      name: attachment.name, mime: attachment.mime, size: attachment.size,
    });
    if (!claim.created) return claim.row;
    this.emit('changed', claim.row);
    const attempt = async () => {
      let invoked = false;
      let row: MessageRecord;
      try {
        await this.whatsapp.checkClient(client);
        const number = await client.getNumberId(recipient.slice(1));
        if (!number) throw new HttpError(422, 'This number is not registered on WhatsApp.');
        await this.whatsapp.checkClient(client);
        if (this.repo.isOptedOut(recipient)) throw new HttpError(409, 'This recipient has opted out.');
        invoked = true;
        const result = await client.send(number._serialized, content, attachment);
        row = this.repo.update(id, 'pending', null, result.id)!;
        // Keep the order of acknowledgements emitted during send before applying the returned snapshot.
        for (const ack of [...(this.earlyAcks.get(result.id) ?? []), result.ack]) {
          row = this.repo.acknowledge(result.id, ack) ?? row;
        }
      } catch (error) {
        row = this.repo.update(id, invoked ? 'unknown' : 'failed', invoked
          ? 'WhatsApp did not confirm submission. Check the chat before trying again.'
          : error instanceof HttpError ? error.message : 'Could not confirm the active session or recipient.')!;
      }
      this.emit('changed', row);
      return row;
    };
    this.active = attempt();
    try {
      return await this.active;
    } finally {
      this.active = undefined;
      this.earlyAcks.clear();
    }
  }

  delete(id: string) {
    if (!this.repo.remove(id)) throw new HttpError(404, 'Message history entry was not found.');
    this.emit('deleted', id);
  }

  async drain() { await this.active; }
}
