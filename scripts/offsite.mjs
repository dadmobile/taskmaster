// Once a day, sends the data to a private git repo cloned at ~/.taskmaster/offsite.
// Does nothing if that folder isn't there. Setup is in the README.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { dataDir, stamp } from './lib.mjs';

const run = promisify(execFile);
const dir = join(dataDir, 'offsite');
const marker = join(dataDir, 'offsite-last-upload');
const WARN_AFTER = 2 * 24 * 60 * 60_000;
let warned = 0;

const git = (...args) => run('git', ['-C', dir, ...args], {
  timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
});
const lastUpload = () => (existsSync(marker) ? new Date(readFileSync(marker, 'utf8')) : new Date(0));

async function warn() {
  if (Date.now() - lastUpload() < WARN_AFTER || Date.now() - warned < 24 * 60 * 60_000) return;
  warned = Date.now();
  await run('osascript', ['-e',
    'display notification "Daily backups to GitHub are failing. See ~/.taskmaster/server.log" with title "Taskmaster"',
  ]).catch((error) => console.error(`Could not show a warning: ${error.message}`));
}

export async function offsite(text) {
  if (!existsSync(join(dir, '.git')) || lastUpload().toDateString() === new Date().toDateString()) return;
  try {
    writeFileSync(join(dir, 'taskmaster.json'), text, { mode: 0o600 });
    await git('add', 'taskmaster.json');
    if ((await git('status', '--porcelain')).stdout) {
      await git('-c', 'user.name=Taskmaster', '-c', 'user.email=taskmaster@localhost', '-c', 'commit.gpgsign=false',
        'commit', '-m', `Backup ${stamp()}`);
    }
    await git('push', 'origin', 'HEAD:main');
    writeFileSync(marker, new Date().toISOString());
    console.log(`${stamp()} Backed up to GitHub`);
  } catch (error) {
    console.error(`${stamp()} OFFSITE BACKUP FAILED: ${error.stderr || error.message}`);
    await warn();
  }
}
