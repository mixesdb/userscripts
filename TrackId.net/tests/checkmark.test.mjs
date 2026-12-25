import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('the shared integration checkmark stays small before userscript CSS loads', () => {
    const source = readFileSync(new URL('../../shared/global.js', import.meta.url), 'utf8');
    const icon = runInNewContext(source.match(/^const checkIcon(?:_url)? = .*;$/gm).join('\n') + '\ncheckIcon');
    assert.match(icon, /class="[^"]*\bfixedWidth\b/);
    assert.match(icon, /width="14"/);
    assert.match(icon, /height="12"/);
});
