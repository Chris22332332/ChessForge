import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareDataDirectory } from './data-directory.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'chessforge-storage-test-'));
const fallbackPath = path.join(tempRoot, 'fallback');
const unwritablePath = path.join('/proc', `chessforge-storage-test-${process.pid}`);

try {
  const resolved = await prepareDataDirectory(unwritablePath, { fallbackPath });
  assert.equal(resolved.fallback, true, 'unwritable configured storage uses a fallback');
  assert.equal(resolved.path, fallbackPath, 'fallback path is the configured writable test directory');
  await fs.access(path.join(fallbackPath));
  const preferred = await prepareDataDirectory(path.join(tempRoot, 'preferred'), { fallbackPath });
  assert.equal(preferred.fallback, false, 'writable configured storage remains the primary directory');
  assert.equal(preferred.path, path.join(tempRoot, 'preferred'));
  console.log('Storage tests passed: writable primary path and automatic fallback when the configured path is unavailable.');
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
