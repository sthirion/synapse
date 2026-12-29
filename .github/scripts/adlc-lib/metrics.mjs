// The gate metrics log: one append-only JSON-lines file per story, committed with the story so it
// reaches main with the PR. gate-log.mjs and progress.mjs write through this; nothing else does.
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export const metricsDir = (cwd) => path.join(cwd, '.github', 'memorybank', 'metrics', 'gates');
export const metricsFile = (cwd, story) => path.join(metricsDir(cwd), `${story}.jsonl`);

export async function appendRecord(cwd, story, record) {
  await mkdir(metricsDir(cwd), { recursive: true });
  await appendFile(metricsFile(cwd, story), `${JSON.stringify({ v: 1, ...record })}\n`, 'utf8');
}

async function parseFile(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      console.error(`Skipped an unreadable line in ${path.basename(file)}.`);
    }
  }
  return records;
}

/** The records of one story, or of every story when `story` is omitted. */
export async function readRecords(cwd, story) {
  if (story !== undefined) return parseFile(metricsFile(cwd, story));
  let names;
  try {
    names = await readdir(metricsDir(cwd));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const all = await Promise.all(names.filter((n) => n.endsWith('.jsonl')).sort().map((n) => parseFile(path.join(metricsDir(cwd), n))));
  return all.flat();
}
