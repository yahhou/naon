// Unit test: flexible text decoding handles UTF-8/16/BOM/Shift-JIS variants.
// Run with: npx tsx scripts/test-text-encoding.ts
import assert from 'node:assert/strict';
import test from 'node:test';
import { readTextFlexible } from '../src/services/textEncoding';

const SAMPLE = 'Hello world. Second line here!\n(00:03) Timed cue works.';

function fileFrom(bytes: Uint8Array, name = 'script.txt'): File {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new File([copy.buffer as ArrayBuffer], name, { type: 'text/plain' });
}

const utf8Bytes = new TextEncoder().encode(SAMPLE);
function utf16LeBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  [...text].forEach((ch, i) => {
    const code = ch.charCodeAt(0);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = code >> 8;
  });
  return out;
}

test('plain UTF-8 / with BOM decodes correctly', async () => {
  assert.equal(await readTextFlexible(fileFrom(utf8Bytes)), SAMPLE);
  assert.equal(
    await readTextFlexible(fileFrom(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8Bytes]))),
    SAMPLE
  );
});

test('UTF-16LE with BOM (Windows "Unicode" save) decodes correctly', async () => {
  const bytes = new Uint8Array([0xff, 0xfe, ...utf16LeBytes(SAMPLE)]);
  assert.equal(await readTextFlexible(fileFrom(bytes)), SAMPLE);
});

test('UTF-16LE WITHOUT BOM (invisible NULs case) still decodes', async () => {
  const out = await readTextFlexible(fileFrom(utf16LeBytes(SAMPLE)));
  assert.equal(out, SAMPLE);
});

test('Shift-JIS text decodes instead of mojibake', async () => {
  // "こんにちは" in Shift-JIS: 82 b1 82 f1 82 c9 82 bf 82 cd
  const bytes = new Uint8Array([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]);
  const out = await readTextFlexible(fileFrom(bytes));
  assert.equal(out, 'こんにちは');
  assert.ok(!out.includes('\uFFFD'), 'no replacement chars');
});

test('empty file yields empty string', async () => {
  assert.equal(await readTextFlexible(fileFrom(new Uint8Array([]))), '');
});
