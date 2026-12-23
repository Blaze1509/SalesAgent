import type { Request, Response } from 'express';
import { z } from 'zod';
import { HttpError } from './errors.js';
import type { MessageService } from './message-service.js';
import type { MessageRepository } from './repository.js';
import { historySchema, normalizePhone, submissionSchema, validateAttachment } from './validators.js';
import type { WhatsAppManager } from './whatsapp.js';

export function controllers(whatsapp: WhatsAppManager, messages: MessageService, repo: MessageRepository) {
  return {
    status: (_req: Request, res: Response) => res.json(whatsapp.snapshot()),
    connect: async (_req: Request, res: Response) => res.json(await whatsapp.connect()),
    reconnect: async (_req: Request, res: Response) => res.json(await whatsapp.connect(true)),
    logout: async (_req: Request, res: Response) => res.json(await whatsapp.logout()),
    submit: async (req: Request, res: Response) => {
      const body = submissionSchema.parse(req.body);
      const recipient = normalizePhone(body.recipient);
      const attachment = await validateAttachment(req.file);
      if (!body.message.trim() && !attachment) throw new HttpError(400, 'Enter a message or attach a file.');
      const row = await messages.submit(body.id, recipient, body.message, attachment && { ...attachment, buffer: req.file!.buffer });
      return res.json(row);
    },
    history: (req: Request, res: Response) => {
      const { q, status, limit, offset } = historySchema.parse(req.query);
      return res.json(repo.list(q.trim(), status, limit, offset));
    },
    remove: (req: Request, res: Response) => {
      messages.delete(z.uuid().parse(req.params.id));
      return res.sendStatus(204);
    },
    optOut: (req: Request, res: Response) => {
      const { recipient } = z.object({ recipient: z.string().max(40) }).strict().parse(req.body);
      repo.optOut(normalizePhone(recipient));
      return res.sendStatus(204);
    },
  };
}
