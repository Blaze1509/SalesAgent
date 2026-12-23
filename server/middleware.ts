import type { ErrorRequestHandler, RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { maxAttachmentBytes } from '../shared/contracts.js';
import { frontendPort, port } from './config.js';
import { HttpError } from './errors.js';

const hosts = new Set([port, frontendPort].flatMap((number) => [`localhost:${number}`, `127.0.0.1:${number}`]));
export function localRequest(headers: { host?: string; origin?: string; 'sec-fetch-site'?: string }) {
  return hosts.has(headers.host ?? '') && headers['sec-fetch-site'] !== 'cross-site'
    && (!headers.origin || [...hosts].some((host) => headers.origin === `http://${host}`));
}

export const localOnly: RequestHandler = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  if (!localRequest(req.headers)) return next(new HttpError(403, 'Only local clients are allowed.'));
  if (!['GET', 'HEAD'].includes(req.method) && req.get('X-Relay-Request') !== '1') {
    return next(new HttpError(403, 'Missing local request header.'));
  }
  next();
};

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxAttachmentBytes + 1, files: 1, fields: 5, fieldSize: 32_000, parts: 7 },
}).single('attachment');

function limiter(limit: number, windowMs: number) {
  return rateLimit({ limit, windowMs, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many requests. Wait a moment before trying again.' } });
}
export const sendLimit = () => limiter(6, 60_000);
export const connectionLimit = () => limiter(12, 60_000);

export const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
  if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message || 'Invalid request.' });
  if (error instanceof multer.MulterError) return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
    .json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Attachments must be 16 MB or smaller.' : 'Invalid attachment or form submission.' });
  if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: 'Invalid request body.' });
  console.error('A local API request could not be completed.');
  return res.status(500).json({ error: 'An unexpected local error occurred.' });
};
