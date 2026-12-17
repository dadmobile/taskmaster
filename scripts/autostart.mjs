// macOS only. Keeps Taskmaster running: starts it at login and restarts it if it stops.
//   npm run autostart            install, or update after changing the code
//   npm run autostart -- --off   stop it and turn this off (data is not touched)
// It runs from its own copy in the data folder, because checkouts get moved and deleted.
import { spawnSync } from 'node:child_process';
import { constants, cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { dataDir, root } from './lib.mjs';

const label = 'local.taskmaster';
const domain = `gui/${process.getuid()}`;
const plist = join(homedir(), 'Library/LaunchAgents', `${label}.plist`);
const app = join(dataDir, 'app');
const log = join(dataDir, 'server.log');
const url = 'http://localhost:8787';

const launchctl = (...args) => spawnSync('launchctl', args, { encoding: 'utf8' });
const answers = () => fetch(`${url}/api/state`).then((r) => r.ok, () => false);

async function stop() {
  launchctl('bootout', `${domain}/${label}`);
  for (let i = 0; launchctl('print', `${domain}/${label}`).status === 0; i++) {
    if (i > 60) throw new Error('Taskmaster did not stop');
    await sleep(500);
  }
}

if (process.argv.includes('--off')) {
  await stop();
  rmSync(plist, { force: true });
  console.log('Taskmaster is stopped and will not start at login.');
  process.exit();
}

// Copy first, so the running app is only down for the switch.
const fresh = `${app}.new`;
rmSync(fresh, { recursive: true, force: true });
mkdirSync(fresh, { mode: 0o700 });
const copy = (from, to) =>
  cpSync(from, join(fresh, to), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
for (const item of ['src', 'public', 'migrations', 'scripts', 'node_modules', 'package.json', 'wrangler.jsonc']) {
  copy(join(root, item), item);
}
copy(process.execPath, 'node'); // so upgrading Node can't break it

await stop();
if (await answers()) throw new Error(`Another copy is running at ${url}. Stop it, then try again.`);
rmSync(app, { recursive: true, force: true });
renameSync(fresh, app);

const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
mkdirSync(join(homedir(), 'Library/LaunchAgents'), { recursive: true });
writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(join(app, 'node'))}</string>
    <string>${xml(join(app, 'scripts/start.mjs'))}</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>TASKMASTER_DATA</key><string>${xml(dataDir)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`);
const started = launchctl('bootstrap', domain, plist);
if (started.status !== 0) throw new Error(`launchctl: ${started.stderr}`);
for (let i = 0; !(await answers()); i++) {
  if (i > 60) throw new Error(`Taskmaster did not start. See ${log}`);
  await sleep(500);
}
console.log(`Taskmaster is running at ${url} and will start at login.`);
