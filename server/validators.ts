import { fileTypeFromBuffer } from 'file-type';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { z } from 'zod';
import { maxAttachmentBytes, maxMessageLength, messageStatuses } from '../shared/contracts.js';
import { HttpError } from './errors.js';

export const submissionSchema = z.object({
  id: z.uuid(),
  recipient: z.string().max(40),
  message: z.string().default('').transform((value) => value.replace(/\r\n?/g, '\n'))
    .pipe(z.string().max(maxMessageLength).refine((value) => !value.includes('\0'), 'Invalid text.')),
  consent: z.literal('true', { error: 'Recipient consent is required.' }),
  confirmed: z.literal('true', { error: 'Explicit send confirmation is required.' }),
}).strict();

export const historySchema = z.object({
  q: z.string().max(200).default(''),
  status: z.enum(messageStatuses).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(8),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}).strict();

export function normalizePhone(input: string) {
  const phone = /^\+[\d ()-]+$/.test(input) && parsePhoneNumberFromString(input, { extract: false });
  if (!phone || !phone.isValid()) throw new HttpError(400, 'Enter a valid international phone number.');
  return phone.number;
}

const allowed = new Map([
  ['jpg', ['jpg', 'jpeg']], ['png', ['png']], ['webp', ['webp']], ['gif', ['gif']],
  ['mp4', ['mp4']], ['pdf', ['pdf']], ['docx', ['docx']], ['xlsx', ['xlsx']], ['pptx', ['pptx']],
  ['mp3', ['mp3']], ['ogg', ['ogg']], ['opus', ['ogg']], ['wav', ['wav']], ['m4a', ['m4a']],
]);

export async function validateAttachment(file: Express.Multer.File | undefined) {
  if (!file) return null;
  if (file.size > maxAttachmentBytes) throw new HttpError(413, 'Attachments must be 16 MB or smaller.');
  // Strip control characters from filenames before storing or sending them.
  // eslint-disable-next-line no-control-regex
  const name = file.originalname.split(/[\\/]/).pop()!.replace(/[\x00-\x1f\x7f]/g, '').slice(-150);
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  let mime: string | undefined;
  if (file.size > 0) {
    if (extension === 'txt') {
      try {
        const content = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
        // Allow conventional whitespace in UTF-8 text attachments.
        // eslint-disable-next-line no-control-regex
        if (!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content)) mime = 'text/plain';
      } catch { /* Reject non-UTF-8 files. */ }
    } else {
      const detected = await fileTypeFromBuffer(file.buffer).catch(() => undefined);
      if (detected && allowed.get(detected.ext)?.includes(extension)) mime = detected.mime;
    }
  }
  if (!mime) throw new HttpError(415, 'The attachment is empty, unsupported, or its contents do not match its extension.');
  return { name, mime, size: file.size };
}
