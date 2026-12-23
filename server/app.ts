import express from 'express';
import { resolve } from 'node:path';
import { controllers } from './controllers.js';
import type { MessageService } from './message-service.js';
import { handleError, localOnly } from './middleware.js';
import type { MessageRepository } from './repository.js';
import { apiRouter } from './routes.js';
import type { WhatsAppManager } from './whatsapp.js';

export function createApp(whatsapp: WhatsAppManager, messages: MessageService, repo: MessageRepository, serveUI = false) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', apiRouter(controllers(whatsapp, messages, repo)));
  if (serveUI) {
    app.use(localOnly);
    app.use((_req, res, next) => {
      res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      next();
    });
    app.use(express.static(resolve('dist')));
  }
  app.use(handleError);
  return app;
}
