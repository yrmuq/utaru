import test from 'node:test';
import assert from 'node:assert/strict';
import { fixedIn } from './npm-fixes.mjs';

test('a fix in an earlier npm major does not excuse a vulnerable later major', () => {
  const fixes = '14.0.6, 13.0.7';
  assert.equal(fixedIn('13.0.7', fixes), true);
  assert.equal(fixedIn('14.0.4', fixes), false);
  assert.equal(fixedIn('14.0.6', fixes), true);
  assert.equal(fixedIn('15.0.0', fixes), true);
  assert.equal(fixedIn('14.0.0-rc.1', fixes), false);
});
