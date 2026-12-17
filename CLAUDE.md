# Taskmaster

Personal to-do app, used all day, every day. Priorities, in order: never lose data, stay fast,
stay simple. Only add features when they are asked for.

**This repo is public.** Never commit real list names, task text, exports or backups. Real data
lives in `~/.taskmaster`.

## Commands

- `npm start`: run locally on :8787 with data in `~/.taskmaster` (real data!)
- `npm run autostart`: installs a copy in `~/.taskmaster/app` that runs all day on :8787 (real
  data!). Code changes only reach it when this is run again. `-- --off` stops it.
- `npm test`: API and restore tests against a throwaway database
- The `demo` configuration in `.claude/launch.json` runs on :8798 with separate data. Use it for
  trying changes; don't experiment on :8787.

## Layout

- `src/worker.js`: the whole backend. Closed by default: only `LOCAL_DEV=1` opens it for now.
- `public/store.js`: in-memory data, saving and syncing
- `public/app.js`: screens and actions
- `public/drag.js`: mouse dragging
- `migrations/`: D1 schema. Add new files; never edit one that has been applied.
- `scripts/`: run locally, start at login, daily private GitHub backup, restore, import from Zenkit

## Design rules

- Building blocks only: folders, lists, tasks, duplicate, archive. Don't hardcode a workflow
  (no built-in "today", templates or priorities).
- All live data is loaded at once. Archived lists are left out and fetched on demand.
- Every write is an op `{ table, id, at, create?, fields }`. Ops must stay safe to send twice,
  because the browser keeps each one in localStorage and resends it until it is confirmed.
- Nothing is hard-deleted. `deleted_at` is the trash; `archived_at` is the archive.
- `position` is a fractional number. Moving an item normally writes only that item.
- At most 40 ops per request (D1's free plan allows 50 queries per request).
- No framework and no build step. `wrangler` is the only dependency.
- Put user text in the page with `h()`, never with `innerHTML`.
- New columns must also be added to `COLUMNS` in `scripts/restore.mjs`.
