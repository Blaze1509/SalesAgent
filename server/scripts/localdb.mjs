// Local development database on 127.0.0.1:5440. Start: npm run db:local   Stop: Ctrl+C
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = process.env.PG_BIN || 'D:/Tools/pgsql/bin';
const data = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.localdb');
const run = (name, args) => {
  const r = spawnSync(path.join(bin, name), args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(name + ' failed');
};
const running = await new Promise((ok) => {
  const socket = connect(5440, '127.0.0.1', () => { socket.destroy(); ok(true); }).on('error', () => ok(false));
});
if (running) { console.log('The database is already running on 127.0.0.1:5440. Nothing to do.'); process.exit(0); }
const fresh = !existsSync(path.join(data, 'PG_VERSION'));
if (fresh) run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C']);
const db = spawn(path.join(bin, 'postgres'), ['-D', data, '-p', '5440', '-h', '127.0.0.1'], { stdio: 'inherit' });
db.on('exit', (code) => process.exit(code ?? 0));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => db.kill('SIGINT'));
if (fresh) {
  for (let i = 0; ; i++) {
    const r = spawnSync(path.join(bin, 'createdb'), ['-h', '127.0.0.1', '-p', '5440', '-U', 'postgres', 'whatsapp_sales']);
    if (r.status === 0) break;
    if (i > 40) throw new Error('createdb failed: ' + r.stderr);
    await new Promise((ok) => setTimeout(ok, 250));
  }
}
console.log('PostgreSQL ready on 127.0.0.1:5440');
