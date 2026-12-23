import express from 'express';
import { controllers } from './controllers.js';
import { HttpError } from './errors.js';
import { connectionLimit, localOnly, sendLimit, upload } from './middleware.js';

export function apiRouter(handlers: ReturnType<typeof controllers>) {
  const router = express.Router();
  const connectionRate = connectionLimit();
  router.use(localOnly);
  router.get('/health', (_req, res) => res.json({ status: 'ok' }));
  router.get('/connection', handlers.status);
  router.post('/connection/connect', connectionRate, handlers.connect);
  router.post('/connection/reconnect', connectionRate, handlers.reconnect);
  router.post('/connection/logout', connectionRate, handlers.logout);
  router.get('/messages', handlers.history);
  router.post('/messages', sendLimit(), upload, handlers.submit);
  router.delete('/messages/:id', handlers.remove);
  router.post('/opt-outs', express.json({ limit: '2kb' }), handlers.optOut);
  router.use((_req, _res, next) => next(new HttpError(404, 'API endpoint was not found.')));
  return router;
}
