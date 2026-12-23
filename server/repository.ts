import { DatabaseSync } from 'node:sqlite';
import type { AttachmentInfo, MessageRecord, MessageStatus } from '../shared/contracts.js';
import { HttpError } from './errors.js';

interface Row extends Omit<MessageRecord, 'attachment'> { attachment: string | null }
const selection = `id, recipient, content, attachment, submitted_at AS submittedAt,
  message_id AS messageId, status, failure_reason AS failureReason`;
const priority: Partial<Record<MessageStatus, number>> = { pending: 0, sent: 1, delivered: 2, read: 3 };

function record(row: Row): MessageRecord {
  return { ...row, attachment: row.attachment ? JSON.parse(row.attachment) : null };
}

export class MessageRepository {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, recipient TEXT NOT NULL, content TEXT NOT NULL, attachment TEXT,
        submitted_at TEXT NOT NULL, message_id TEXT UNIQUE, status TEXT NOT NULL, failure_reason TEXT
      );
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS requests_recent ON requests(fingerprint, created);
      CREATE INDEX IF NOT EXISTS messages_recent ON messages(submitted_at);
      CREATE TABLE IF NOT EXISTS opt_outs (recipient TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      UPDATE messages SET status = 'unknown', failure_reason = 'The app stopped before WhatsApp confirmed submission.'
        WHERE status = 'submitting';
    `);
  }

  get(id: string): MessageRecord | undefined {
    const row = this.db.prepare(`SELECT ${selection} FROM messages WHERE id = ?`).get(id) as unknown as Row | undefined;
    return row && record(row);
  }

  list(search: string, status: MessageStatus | undefined, limit: number, offset: number) {
    const query = `FROM messages WHERE (? IS NULL OR status = ?) AND (
      instr(lower(recipient), lower(?)) > 0 OR instr(lower(content), lower(?)) > 0 OR
      instr(lower(coalesce(attachment, '')), lower(?)) > 0 OR ? = '')`;
    const params = [status ?? null, status ?? null, search, search, search, search];
    const rows = this.db.prepare(`SELECT ${selection} ${query} ORDER BY submitted_at DESC, rowid DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as Row[];
    const { total } = this.db.prepare(`SELECT COUNT(*) AS total ${query}`).get(...params) as { total: number };
    return { rows: rows.map(record), total };
  }

  replay(id: string, fingerprint: string) {
    const request = this.db.prepare('SELECT fingerprint FROM requests WHERE id = ?').get(id);
    if (!request) return undefined;
    if (request.fingerprint !== fingerprint) throw new HttpError(409, 'This submission ID was already used for a different message.');
    const existing = this.get(id);
    if (!existing) throw new HttpError(409, 'This submission was already recorded and its history has been deleted.');
    return existing;
  }

  claim(id: string, fingerprint: string, recipient: string, content: string, attachment: AttachmentInfo | null) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const replay = this.replay(id, fingerprint);
      if (replay) {
        this.db.exec('COMMIT');
        return { row: replay, created: false };
      }
      const now = Date.now();
      const duplicate = this.db.prepare('SELECT 1 FROM requests WHERE fingerprint = ? AND created >= ?')
        .get(fingerprint, now - 30_000);
      if (duplicate) throw new HttpError(409, 'An identical message was submitted recently. Check history before trying again.');
      this.db.prepare('INSERT INTO requests VALUES (?, ?, ?)').run(id, fingerprint, now);
      this.db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)')
        .run(id, recipient, content, attachment && JSON.stringify(attachment), new Date(now).toISOString(), 'submitting');
      const row = this.get(id)!;
      this.db.exec('COMMIT');
      return { row, created: true };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  update(id: string, status: MessageStatus, failureReason: string | null = null, messageId: string | null = null) {
    this.db.prepare('UPDATE messages SET status = ?, failure_reason = ?, message_id = coalesce(?, message_id) WHERE id = ?')
      .run(status, failureReason, messageId, id);
    return this.get(id);
  }

  acknowledge(messageId: string, ack: number) {
    const statuses: Record<number, MessageStatus> = { [-1]: 'failed', 0: 'pending', 1: 'sent', 2: 'delivered', 3: 'read', 4: 'read' };
    const status = statuses[ack];
    if (!status) return;
    const row = this.db.prepare(`SELECT ${selection} FROM messages WHERE message_id = ?`).get(messageId) as unknown as Row | undefined;
    if (!row) return;
    const current = priority[row.status] ?? -1;
    const advance = status === 'failed' ? current >= 0 && current < 2
      : priority[status]! > current && !(row.status === 'failed' && status === 'pending');
    if (advance) return this.update(row.id, status, status === 'failed' ? 'WhatsApp reported a send error.' : null);
  }

  remove(id: string) {
    if (this.get(id)?.status === 'submitting') throw new HttpError(409, 'Wait for submission to finish before deleting it.');
    return this.db.prepare('DELETE FROM messages WHERE id = ?').run(id).changes > 0;
  }

  isOptedOut(recipient: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM opt_outs WHERE recipient = ?').get(recipient));
  }

  optOut(recipient: string) {
    this.db.prepare('INSERT OR IGNORE INTO opt_outs VALUES (?)').run(recipient);
  }

  isRestricted() {
    return Boolean(this.db.prepare("SELECT 1 FROM settings WHERE key = 'restricted'").get());
  }

  restrict() {
    this.db.prepare("INSERT OR IGNORE INTO settings VALUES ('restricted', 'true')").run();
  }

  close() {
    this.db.close();
  }
}
