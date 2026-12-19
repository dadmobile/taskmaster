# Taskmaster

A small, fast personal to-do app: folders, lists and tasks you can drag into order.

Plain JavaScript in the browser, one [Cloudflare Worker](https://developers.cloudflare.com/workers/)
and a D1 (SQLite) database. The only dependency is `wrangler`, Cloudflare's development and
deploy tool.

## Run it on your computer

```bash
npm install
npm start
```

Then open http://localhost:8787.

Your data is kept in `~/.taskmaster`, outside this repo. While the app is running, a backup is
written to `~/.taskmaster/backups` every 15 minutes if anything changed.

## Keep it running (macOS)

```bash
npm run autostart
```

This installs a copy in `~/.taskmaster/app` that starts at login and restarts itself if it stops.
Run it again after changing the code. To stop it and turn this off (your data stays):

```bash
npm run autostart -- --off
```

## Daily backup to GitHub

Create a **private** repo, then clone it into the data folder. The app sends your data there once a
day while it runs, and shows a Mac notification if that keeps failing for two days.

```bash
gh repo create <repo-name> --private
git clone https://<you>@github.com/<you>/<repo-name>.git ~/.taskmaster/offsite
```

On a new computer, clone it the same way and restore `taskmaster.json` as below. Older versions are
in the repo's history.

## Restore a backup

Stop the app (`npm run autostart -- --off` if you use auto-start), then:

```bash
npm run restore -- ~/.taskmaster/backups/<file>.json --replace
```

This saves a copy of the current data first, replaces it, then reads everything back to check it.

## Import from Zenkit To Do

I used to use Zenkit To Do but then it stopped working for me (I still don't know why) and they were trying to 
migrate me to some Enterprise Organizations mode with a million features I didn't need but 10x price just 
so I could have as many lists as I need. (Enshittification sucks: I was only on Zenkit To Do because Wunderlist 
went through this 5 or 6 years ago as well).

```bash
node scripts/import-zenkit.mjs <backup folder> ~/.taskmaster/zenkit-import.json "Folder one" "Folder two"
npm run restore -- ~/.taskmaster/zenkit-import.json
```

## Test

```bash
npm test
```

## Hosting

Not set up yet. A deployed copy refuses every request until sign-in checking is added to
`src/worker.js`.
