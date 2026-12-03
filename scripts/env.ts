import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const envPath = new URL('../.env', import.meta.url);

export function readRootEnv() {
  return parseEnv(readFileSync(envPath, 'utf8'));
}

export function updateRootEnv(values: Record<string, string | undefined>) {
  const source = readFileSync(envPath, 'utf8');
  const lines = source.split(/\r?\n/).filter((line) => {
    const name = line.match(/^\s*(?:export\s+)?([\w]+)\s*=/)?.[1];
    return !name || !Object.hasOwn(values, name);
  });
  while (lines.at(-1) === '') lines.pop();
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) lines.push(`${name}=${value}`);
  }
  const temporary = new URL(`../.env.token-create-${randomUUID()}`, import.meta.url);
  writeFileSync(temporary, lines.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
  try {
    renameSync(temporary, envPath);
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}

