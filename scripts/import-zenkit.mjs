// Turns a Zenkit To Do backup into a Taskmaster export file, ready for `npm run restore`.
//   node scripts/import-zenkit.mjs <backup folder> <output.json> "Folder one" "Folder two" …
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [source, output, ...wanted] = process.argv.slice(2);
if (!wanted.length) {
  console.error('Usage: node scripts/import-zenkit.mjs <backup folder> <output.json> "Folder name" …');
  process.exit(1);
}

const ms = (text) => new Date(text).getTime();
const bySortOrder = (a, b) => a.sortOrder - b.sortOrder;
const workspaces = JSON.parse(readFileSync(join(source, 'workspaces.json'), 'utf8'));
const files = readdirSync(join(source, 'lists')).filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(source, 'lists', f), 'utf8')));
const result = { format: 'taskmaster-export', version: 1, folders: [], lists: [], tasks: [] };

wanted.forEach((name, position) => {
  const matches = workspaces.filter((w) => w.name === name); // exact, including capitals
  if (matches.length !== 1) throw new Error(`Found ${matches.length} folders named "${name}"`);
  const [folder] = matches;
  result.folders.push({
    id: folder.uuid, name, position, deleted_at: null,
    created_at: ms(folder.created_at), updated_at: ms(folder.updated_at),
  });

  const lists = files.filter((f) => f.list.workspaceId === folder.id)
    .sort((a, b) => bySortOrder(a.list, b.list));
  const expected = folder.lists.filter((l) => !l.deprecated_at).length;
  if (lists.length !== expected) throw new Error(`"${name}" should have ${expected} lists, backup has ${lists.length}`);

  lists.forEach(({ list, elements, entries }, listPosition) => {
    result.lists.push({
      id: list.uuid, folder_id: folder.uuid, name: list.name, position: listPosition,
      archived_at: null, deleted_at: null, created_at: ms(list.created_at), updated_at: ms(list.updated_at),
    });
    const field = (fieldName) => elements.find((e) => e.name === fieldName).uuid;
    const [title, notes, stage] = ['Title', 'Notes', 'Stage'].map(field);
    entries.sort(bySortOrder).forEach((entry, taskPosition) => {
      const state = entry[`${stage}_categories_sort`]?.[0]?.name;
      if (state !== 'Done' && state !== 'To-Do') throw new Error(`Unknown stage "${state}"`);
      result.tasks.push({
        id: entry.uuid, list_id: list.uuid,
        title: entry[`${title}_text`] || entry.displayString || '(untitled)',
        notes: entry[`${notes}_text`] ?? '',
        position: taskPosition,
        done_at: state === 'Done' ? ms(entry.updated_at) : null, // the closest date Zenkit has
        deleted_at: null, created_at: ms(entry.created_at), updated_at: ms(entry.updated_at),
      });
    });
  });
});

writeFileSync(output, JSON.stringify(result, null, 1), { mode: 0o600 });
const done = result.tasks.filter((t) => t.done_at).length;
console.log(`${result.folders.length} folders, ${result.lists.length} lists, ${result.tasks.length - done} open tasks, ${done} done tasks -> ${output}`);
