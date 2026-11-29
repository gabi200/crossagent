import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './fsutil.mjs';

const DEFAULT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'routing.json');

export function loadRouting(file = DEFAULT_FILE) {
  const r = readJson(file, null);
  if (!r || typeof r.models !== 'object' || typeof r.types !== 'object') {
    throw new Error(`invalid or missing routing table: ${file}`);
  }
  return r;
}
