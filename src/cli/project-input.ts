import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Only fixed diagnostic strings cross the CLI boundary. Do not echo file contents,
// host paths, URLs or arbitrary values supplied by a target application.
export class InputError extends Error {}
export function requireInput(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new InputError(reason);
}

export function projectRoot(path: string): string {
  const root = realpathSync(path);
  requireInput(statSync(root).isDirectory(), 'Expected a project directory.');
  return root;
}

// Only internal relative paths, or an explicitly named JSON file inside the project.
export function readProject(root: string, name: string, max = 2 * 1024 * 1024): string | undefined {
  let path = root;
  for (const part of name.split('/')) {
    requireInput(/^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..', 'Unsafe project path.');
    path = join(path, part);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) return;
    requireInput(!info.isSymbolicLink(), 'Symlinked project inputs are unsupported.');
  }
  requireInput(realpathSync(path) === path, 'Unexpected input path.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    requireInput(info.isFile() && info.size <= max, 'Expected a bounded regular file.');
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}
