// Runs every tests/*.test.ts on its own database in a throwaway local PostgreSQL cluster.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const bin = process.env.PG_BIN || 'D:/Tools/pgsql/bin';
const dir = mkdtempSync(path.join(tmpdir(), 'wa-sales-test-'));
const run = (cmd, args, env) => new Promise((ok, no) => {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => out += d); p.stderr.on('data', (d) => out += d);
  p.on('exit', (code) => code === 0 ? ok(out) : no(Object.assign(new Error(out), { out })));
});
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
let db;
let failed = false;
try {
  await run(path.join(bin, 'initdb'), ['-D', dir, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync']);
  db = spawn(path.join(bin, 'postgres'), ['-D', dir, '-p', String(port), '-h', '127.0.0.1', '-F'], { stdio: 'ignore' });
  const host = ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres'];
  for (let i = 0; spawnSync(path.join(bin, 'createdb'), [...host, 'ready']).status !== 0; i++) {
    if (i > 60) throw new Error('PostgreSQL did not start');
    await new Promise((ok) => setTimeout(ok, 200));
  }
  await Promise.all(readdirSync('tests').filter((f) => f.endsWith('.test.ts')).map(async (file) => {
    const name = file.replace('.test.ts', '');
    const env = { DATABASE_URL: `postgresql://postgres@127.0.0.1:${port}/${name}`, DEFAULT_COUNTRY_CODE: '91' };
    try {
      await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], env);
      console.log(await run(process.execPath, ['--import', 'tsx', '--test', `tests/${file}`], env));
    } catch (error) { failed = true; console.error(`FAILED ${file}\n${error.message}`); }
  }));
} finally {
  if (db) { const gone = new Promise((ok) => db.on('exit', ok)); spawnSync(path.join(bin, 'pg_ctl'), ['stop', '-D', dir, '-m', 'immediate']); await gone; }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
