import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import type { MessageService } from './message-service.js';
import { localRequest } from './middleware.js';
import type { WhatsAppManager } from './whatsapp.js';

export function attachSocket(server: HttpServer, whatsapp: WhatsAppManager, messages: MessageService) {
  const io = new Server(server, { allowRequest: (req, done) => done(null, localRequest(req.headers)) });
  io.use((socket, next) => {
    if (localRequest(socket.request.headers)) next();
    else next(new Error('Only local clients are allowed.'));
  });
  io.on('connection', (socket) => socket.emit('connection:status', whatsapp.snapshot()));
  whatsapp.on('connection', (state) => io.emit('connection:status', state));
  messages.on('changed', (row) => io.emit('history:changed', row));
  messages.on('deleted', (id) => io.emit('history:deleted', id));
  return io;
}
