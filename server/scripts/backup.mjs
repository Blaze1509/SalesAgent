// Saves the whole database to one file: npm run backup [folder]   Check a file: npm run backup -- --check <file>
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = process.env.PG_BIN || 'D:/Tools/pgsql/bin', KEEP = 30;
const address = process.env.BACKUP_DATABASE_URL || process.env.DATABASE_URL;
const check = (file) => {
  const list = spawnSync(path.join(bin, 'pg_restore'), ['--list', file], { encoding: 'utf8' });
  return list.status === 0 && ['Contact', 'Message', 'Firm'].every((t) => list.stdout.includes(`TABLE DATA public ${t} `));
};
if (process.argv[2] === '--check') {
  const ok = check(process.argv[3] ?? '');
  console.log(ok ? 'The backup can be read.' : 'This is not a complete backup.');
  process.exit(ok ? 0 : 1);
}
if (!address) { console.error('Set BACKUP_DATABASE_URL in server/.env first.'); process.exit(1); }
const online = !/@(localhost|127\.0\.0\.1)[:/]/.test(address);
const folder = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.localdb-backups'));
mkdirSync(folder, { recursive: true });
const prefix = online ? 'online' : 'local', name = `${prefix}-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.dump`, file = path.join(folder, name);
// The address goes through the environment, so the password is not visible in the list of running programs.
const url = new URL(address);
const run = spawnSync(path.join(bin, 'pg_dump'), ['-Fc', '--no-owner', '--no-privileges', '-f', file], { encoding: 'utf8', env: { ...process.env, PGHOST: url.hostname, PGPORT: url.port || '5432',
  PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1), ...(online && { PGSSLMODE: 'require' }) } });
if (run.status !== 0 || !check(file)) {
  rmSync(file, { force: true });
  console.error('The backup failed.', run.error?.code === 'ENOENT' ? 'PostgreSQL program files were not found. Set PG_BIN.' : (run.stderr ?? '').split('\n')[0]);
  process.exit(1);
}
console.log(`Saved ${file} (${Math.ceil(statSync(file).size / 1024)} KB). It holds client data, so keep it private.`);
// Only files this script made are ever removed.
const old = readdirSync(folder).filter((f) => new RegExp(`^${prefix}-\\d{4}(-\\d{2}){5}\\.dump$`).test(f)).sort().slice(0, -KEEP);
for (const f of old) rmSync(path.join(folder, f));
