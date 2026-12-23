import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createApp } from './app.js';
import { dataDir, host, port, prepareDataDirectory } from './config.js';
import { MessageService } from './message-service.js';
import { MessageRepository } from './repository.js';
import { attachSocket } from './socket.js';
import { WhatsAppManager } from './whatsapp.js';
import { clearLocalSession, createWhatsAppClient, sessionPath } from './whatsapp-client.js';

const serveUI = process.argv.includes('--serve-ui');
if (serveUI && !existsSync('dist/index.html')) {
  console.error('Build the dashboard with npm run build before starting.');
  process.exit(1);
}

const server = createServer();
server.once('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? 'Relay is already running or port 3001 is in use.' : 'Could not start the local server.');
  process.exitCode = 1;
});

server.listen(port, host, () => {
  try {
    prepareDataDirectory();
    const repo = new MessageRepository(join(dataDir, 'history.sqlite'));
    const whatsapp = new WhatsAppManager(createWhatsAppClient, repo.isRestricted(), clearLocalSession);
    const messages = new MessageService(repo, whatsapp);
    server.on('request', createApp(whatsapp, messages, repo, serveUI));
    const io = attachSocket(server, whatsapp, messages);

    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      const result = await Promise.allSettled([io.close(), whatsapp.shutdown(), messages.drain()]);
      if (result.some((operation) => operation.status === 'rejected')) {
        console.error('A resource could not be cleanly closed.');
        process.exitCode = 1;
      }
      repo.close();
    };
    process.once('SIGINT', () => { void shutdown(); });
    process.once('SIGTERM', () => { void shutdown(); });
    console.log(`Relay listening at http://${host}:${port}`);
    if (existsSync(sessionPath)) void whatsapp.connect();
  } catch {
    console.error('Could not initialize local storage.');
    server.close();
    process.exitCode = 1;
  }
});
