import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Render Free services do not have persistent disks. A configured disk mount
// such as /var/data may therefore be missing or unwritable. Prefer the requested
// path, then fall back to a writable temporary directory so the service can boot.
export async function prepareDataDirectory(requestedPath, options = {}) {
  const requested = path.resolve(requestedPath || path.join(process.cwd(), 'data'));
  const fallbackPath = path.resolve(options.fallbackPath || path.join(os.tmpdir(), 'chessforge-data'));

  try {
    await fs.mkdir(requested, { recursive: true, mode: 0o700 });
    return { path: requested, fallback: false, requested };
  } catch (error) {
    if (!['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'ENOENT'].includes(error?.code) || fallbackPath === requested) throw error;
    await fs.mkdir(fallbackPath, { recursive: true, mode: 0o700 });
    return { path: fallbackPath, fallback: true, requested, reason: error.code };
  }
}
