/* eslint-disable no-console -- CLI output */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { checkModelOwnership, type SourceFile } from './model-ownership.js';

const ROOT = join(import.meta.dirname, '..');
const SRC = join(ROOT, 'src');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : walk(full);
    return [full];
  });
}

function load(paths: string[]): SourceFile[] {
  return paths.map((p) => ({
    path: relative(ROOT, p).split(sep).join('/'),
    content: readFileSync(p, 'utf8'),
  }));
}

const files = walk(SRC);
const violations = checkModelOwnership(
  load(files.filter((f) => f.endsWith('.prisma'))),
  load(files.filter((f) => f.endsWith('.repo.ts'))),
);

if (violations.length > 0) {
  for (const v of violations) console.error(`✘ ${v.file} [${v.rule}] ${v.message}`);
  console.error(`\n${violations.length} model-ownership violation(s).`);
  process.exit(1);
}
console.log('✔ model ownership: no violations');
