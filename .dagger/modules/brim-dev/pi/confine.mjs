import {realpathSync} from 'node:fs';
import {isAbsolute, relative, resolve} from 'node:path';

// The real path of `path` from `cwd` when it lies inside one of `roots`; throws otherwise. Following symlinks keeps a
// PR's link to /proc/self/environ out. pi's tools rewrite a leading @ or ~, file: URLs and Unicode spaces, so those are
// refused rather than checked as one path and opened as another.
export function confine(path, cwd, roots) {
  if (/^[@~]|^file:|[\u00A0\u2000-\u200A\u202F\u205F\u3000]/.test(path)) {
    throw new Error(`${path}: use a plain path`);
  }
  const real = realpathSync(resolve(cwd, path));
  const inside = (root) => {
    const rel = relative(realpathSync(root), real);
    return rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel);
  };
  if (!roots.some(inside)) {
    throw new Error(`${path} is outside ${roots.join(' and ')}`);
  }
  return real;
}
