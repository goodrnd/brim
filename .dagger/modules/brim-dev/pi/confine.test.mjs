import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {confine} from './confine.mjs';

test('confine allows paths inside the roots and refuses the rest', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'confine-')));
  const src = join(dir, 'src');
  mkdirSync(src);
  writeFileSync(join(src, 'a.ts'), '');
  writeFileSync(join(dir, 'secret'), '');
  symlinkSync('/proc/self/environ', join(src, 'env'));
  symlinkSync(join(dir, 'secret'), join(src, 'link'));
  assert.equal(confine('a.ts', src, [src]), join(src, 'a.ts'));
  assert.equal(confine('.', src, [src]), src);
  assert.equal(confine(join(src, 'a.ts'), dir, [src]), join(src, 'a.ts'));
  assert.throws(() => confine('../secret', src, [src]), /outside/);
  assert.throws(() => confine('link', src, [src]), /outside/);
  assert.throws(() => confine('env', src, [src]));
  assert.throws(() => confine('/etc/passwd', src, [src]), /outside/);
  assert.throws(() => confine('~/a.ts', src, [src]), /plain path/);
  assert.throws(() => confine('@a.ts', src, [src]), /plain path/);
  assert.throws(() => confine('a\u00A0b', src, [src]), /plain path/);
  assert.throws(() => confine('missing', src, [src]), {code: 'ENOENT'});
});
