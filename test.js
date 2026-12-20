import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { validateIJson } from './index.js';

const CLI_PATH = new URL('./bin/cli.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function runCli(args, input) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    input,
    encoding: 'utf8',
  });
}

test('accepts valid I-JSON object and array documents', () => {
  const doc = JSON.stringify({
    name: 'Sunasty',
    active: true,
    empty: null,
    count: 42,
    ratio: 3.14159,
    zero: 0,
    negZero: -0,
    nested: [{ ok: false }, []],
    escapes: '\"\\\/\b\f\n\r\t\u0000',
    emoji: '\uD83D\uDE00',
  });

  const strRes = validateIJson(doc);
  assert.equal(strRes.valid, true);
  assert.equal(strRes.conformant, true);
  assert.equal(strRes.encodingVerified, false);
  assert.deepEqual(strRes.errors, []);
  assert.deepEqual(strRes.warnings, []);

  const bytes = new TextEncoder().encode(doc);
  const byteRes = validateIJson(bytes);
  assert.equal(byteRes.valid, true);
  assert.equal(byteRes.conformant, true);
  assert.equal(byteRes.encodingVerified, true);
  assert.deepEqual(byteRes.errors, []);
  assert.deepEqual(byteRes.warnings, []);

  const abRes = validateIJson(bytes.buffer);
  assert.equal(abRes.valid, true);
  assert.equal(abRes.encodingVerified, true);
});

test('accepts valid top-level array', () => {
  const res = validateIJson('[1, "two", {"three": 3}]');
  assert.equal(res.valid, true);
  assert.equal(res.conformant, true);
  assert.deepEqual(res.warnings, []);
});

test('throws TypeError on unsupported input types', () => {
  assert.throws(() => validateIJson(123), TypeError);
  assert.throws(() => validateIJson(null), TypeError);
  assert.throws(() => validateIJson({}), TypeError);
});

test('rejects UTF-8 BOM on Uint8Array, ArrayBuffer, and string inputs', () => {
  const payload = new TextEncoder().encode('{"ok":true}');
  const withBom = new Uint8Array(3 + payload.length);
  withBom.set([0xef, 0xbb, 0xbf], 0);
  withBom.set(payload, 3);

  const resBytes = validateIJson(withBom);
  assert.equal(resBytes.valid, false);
  assert.equal(resBytes.conformant, false);
  assert.equal(resBytes.encodingVerified, true);
  assert.equal(resBytes.errors.length, 1);
  assert.equal(resBytes.errors[0].code, 'BOM_NOT_ALLOWED');
  assert.equal(resBytes.errors[0].section, 'RFC 7493 §2.1 / RFC 7159 §8.1');
  assert.equal(resBytes.errors[0].line, 1);
  assert.equal(resBytes.errors[0].column, 1);
  assert.equal(resBytes.errors[0].path, '$');

  const resAb = validateIJson(withBom.buffer);
  assert.equal(resAb.valid, false);
  assert.equal(resAb.errors[0].code, 'BOM_NOT_ALLOWED');

  const resStr = validateIJson('\uFEFF{"ok":true}');
  assert.equal(resStr.valid, false);
  assert.equal(resStr.encodingVerified, false);
  assert.equal(resStr.errors[0].code, 'BOM_NOT_ALLOWED');
});

test('rejects invalid UTF-8 byte sequences cleanly at 1:1', () => {
  const invalidUtf8 = new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x3a, 0x31, 0x7d]);
  const res = validateIJson(invalidUtf8);
  assert.equal(res.valid, false);
  assert.equal(res.conformant, false);
  assert.equal(res.encodingVerified, true);
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].code, 'INVALID_UTF8');
  assert.equal(res.errors[0].section, 'RFC 7493 §2.1');
  assert.equal(res.errors[0].line, 1);
  assert.equal(res.errors[0].column, 1);
  assert.equal(res.errors[0].path, '$');
});

test('detects duplicate object member names after unescaping without NFC/NFD normalization', () => {
  const plainDup = validateIJson('{\n  "a": 1,\n  "a": 2\n}');
  assert.equal(plainDup.valid, false);
  assert.equal(plainDup.errors.length, 1);
  assert.equal(plainDup.errors[0].code, 'DUPLICATE_KEY');
  assert.equal(plainDup.errors[0].section, 'RFC 7493 §2.3');
  assert.equal(plainDup.errors[0].line, 3);
  assert.equal(plainDup.errors[0].column, 3);
  assert.equal(plainDup.errors[0].path, '$.a');

  const escapedDup = validateIJson('{"a": 1, "\\u0061": 2}');
  assert.equal(escapedDup.valid, false);
  assert.equal(escapedDup.errors.length, 1);
  assert.equal(escapedDup.errors[0].code, 'DUPLICATE_KEY');
  assert.equal(escapedDup.errors[0].path, '$.a');

  const accentDup = validateIJson('{"é": 1, "\\u00e9": 2}');
  assert.equal(accentDup.valid, false);
  assert.equal(accentDup.errors[0].code, 'DUPLICATE_KEY');

  // RFC 7493 §2.3 / RFC 8259 §8.3: NFC and NFD are distinct code point sequences
  const nfcVsNfd = validateIJson('{"e\\u0301": 1, "\\u00e9": 2}');
  assert.equal(nfcVsNfd.valid, true);
  assert.deepEqual(nfcVsNfd.errors, []);

  // Nested non-identifier key path formatting
  const nestedDup = validateIJson('{"a b": 1, "a b": 2}');
  assert.equal(nestedDup.valid, false);
  assert.equal(nestedDup.errors[0].path, '$["a b"]');
});

test('rejects lone high and low surrogates (raw and escaped) while accepting valid surrogate pairs', () => {
  const escapedHigh = validateIJson('{"x": "\\uD800"}');
  assert.equal(escapedHigh.valid, false);
  assert.equal(escapedHigh.errors[0].code, 'LONE_SURROGATE');
  assert.equal(escapedHigh.errors[0].section, 'RFC 7493 §2.1');
  assert.equal(escapedHigh.errors[0].path, '$.x');

  const escapedLow = validateIJson('{"x": "\\uDC00"}');
  assert.equal(escapedLow.valid, false);
  assert.equal(escapedLow.errors[0].code, 'LONE_SURROGATE');

  const reversedPair = validateIJson('{"x": "\\uDC00\\uD800"}');
  assert.equal(reversedPair.valid, false);
  assert.equal(reversedPair.errors.length, 2);
  assert.equal(reversedPair.errors[0].code, 'LONE_SURROGATE');
  assert.equal(reversedPair.errors[1].code, 'LONE_SURROGATE');

  const rawHigh = validateIJson(`{"x": "\uD800"}`);
  assert.equal(rawHigh.valid, false);
  assert.equal(rawHigh.errors[0].code, 'LONE_SURROGATE');

  const rawLow = validateIJson(`{"x": "\uDC00"}`);
  assert.equal(rawLow.valid, false);
  assert.equal(rawLow.errors[0].code, 'LONE_SURROGATE');

  const validEscapedEmoji = validateIJson('{"emoji": "\\uD83D\\uDE00"}');
  assert.equal(validEscapedEmoji.valid, true);
  assert.deepEqual(validEscapedEmoji.errors, []);

  const validRawEmoji = validateIJson('{"emoji": "😀"}');
  assert.equal(validRawEmoji.valid, true);
  assert.deepEqual(validRawEmoji.errors, []);
});

test('rejects all Unicode noncharacters in BMP and supplementary planes', () => {
  for (const esc of ['\\uFDD0', '\\uFDEF', '\\uFFFE', '\\uFFFF']) {
    const res = validateIJson(`{"nc": "${esc}"}`);
    assert.equal(res.valid, false, `expected ${esc} to fail`);
    assert.equal(res.errors[0].code, 'NONCHARACTER');
    assert.equal(res.errors[0].section, 'RFC 7493 §2.1');
  }

  // Raw BMP noncharacter
  const rawBmp = validateIJson('{"nc": "\uFDD0"}');
  assert.equal(rawBmp.valid, false);
  assert.equal(rawBmp.errors[0].code, 'NONCHARACTER');

  // Escaped supplementary noncharacter: U+1FFFE = \uD83F\uDFFE, U+10FFFF = \uDBFF\uDFFF
  const suppEscaped1 = validateIJson('{"nc": "\\uD83F\\uDFFE"}');
  assert.equal(suppEscaped1.valid, false);
  assert.equal(suppEscaped1.errors[0].code, 'NONCHARACTER');
  assert.match(suppEscaped1.errors[0].message, /U\+1FFFE/);

  const suppEscaped2 = validateIJson('{"nc": "\\uDBFF\\uDFFF"}');
  assert.equal(suppEscaped2.valid, false);
  assert.equal(suppEscaped2.errors[0].code, 'NONCHARACTER');
  assert.match(suppEscaped2.errors[0].message, /U\+10FFFF/);

  // Raw supplementary noncharacter U+1FFFE
  const suppRaw = validateIJson(`{"nc": "${String.fromCodePoint(0x1fffe)}"}`);
  assert.equal(suppRaw.valid, false);
  assert.equal(suppRaw.errors[0].code, 'NONCHARACTER');
  assert.match(suppRaw.errors[0].message, /U\+1FFFE/);

  // Boundary scalar values adjacent to noncharacter ranges are valid
  const validAdjacent = validateIJson('{"ok": "\\uFDCF\\uFDF0\\uFFFD"}');
  assert.equal(validAdjacent.valid, true);
});

test('enforces strict RFC 8259 JSON syntax and depth guard', () => {
  const invalidCases = [
    '',
    '   ',
    '{a: 1}',
    "{'a': 1}",
    '{"a": 1,}',
    '[1,]',
    '/* comment */ {}',
    '// comment\n{}',
    '{"n": 01}',
    '{"n": -01}',
    '{"n": .5}',
    '{"n": 1.}',
    '{"n": 1e}',
    '{"n": 1e+}',
    '{"n": +1}',
    '{"n": -}',
    '{"s": "line1\nline2"}',
    '{"s": "tab\there"}',
    '{"s": "nul\u0000here"}',
    '{"s": "\\a"}',
    '{"s": "\\u123G"}',
    '{"s": "\\u12"}',
    '{"s": "unterminated',
    '{"s": "\\',
    '{"a": 1} trailing',
    '{"a" 1}',
    '{"a": 1 "b": 2}',
    '[1 2]',
    '{"a": tru}',
    '{"a": fals}',
    '{"a": nul}',
    '{"a": undefined}',
    '[1',
    '{"a": 1',
  ];

  for (const sample of invalidCases) {
    const res = validateIJson(sample);
    assert.equal(res.valid, false, `expected syntax error for: ${JSON.stringify(sample)}`);
    assert.equal(res.errors[0].code, 'SYNTAX_ERROR', `wrong code for: ${JSON.stringify(sample)}`);
  }

  // Depth limit guard
  const deep = '['.repeat(513) + ']'.repeat(513);
  const deepRes = validateIJson(deep);
  assert.equal(deepRes.valid, false);
  assert.equal(deepRes.errors[0].code, 'SYNTAX_ERROR');
  assert.match(deepRes.errors[0].message, /nesting depth/i);

  const customDepthRes = validateIJson('[[[]]]', { maxDepth: 2 });
  assert.equal(customDepthRes.valid, false);
  assert.equal(customDepthRes.errors[0].code, 'SYNTAX_ERROR');
});

test('warns on IEEE 754 binary64 unsafe integers, overflow, and underflow without marking invalid', () => {
  const safeMax = validateIJson('{"max": 9007199254740991, "min": -9007199254740991, "zero": 0e-400}');
  assert.equal(safeMax.valid, true);
  assert.equal(safeMax.conformant, true);
  assert.deepEqual(safeMax.warnings, []);

  const unsafePos = validateIJson('{"id": 9007199254740992}');
  assert.equal(unsafePos.valid, true);
  assert.equal(unsafePos.conformant, true);
  assert.equal(unsafePos.warnings.length, 1);
  assert.equal(unsafePos.warnings[0].code, 'UNSAFE_INTEGER');
  assert.equal(unsafePos.warnings[0].section, 'RFC 7493 §2.2');
  assert.equal(unsafePos.warnings[0].path, '$.id');

  const unsafePosStrict = validateIJson('{"id": 9007199254740992}', { strict: true });
  assert.equal(unsafePosStrict.valid, true);
  assert.equal(unsafePosStrict.conformant, false);

  const unsafeNeg = validateIJson('{"id": -9007199254740992}');
  assert.equal(unsafeNeg.valid, true);
  assert.equal(unsafeNeg.warnings[0].code, 'UNSAFE_INTEGER');

  // Exponent-expanded exact integers
  const unsafeExp = validateIJson('{"a": 1e16, "b": 9.007199254740992e15, "c": 9007199254740992.0}');
  assert.equal(unsafeExp.valid, true);
  assert.equal(unsafeExp.warnings.length, 3);
  assert.ok(unsafeExp.warnings.every((w) => w.code === 'UNSAFE_INTEGER'));

  const safeExp = validateIJson('{"a": 1e15, "b": 9.007199254740991e15, "c": 9007199254740991.0, "d": 9007199254740992.5}');
  assert.equal(safeExp.valid, true);
  assert.deepEqual(safeExp.warnings, []);

  const overflow = validateIJson('{"huge": 1e400}');
  assert.equal(overflow.valid, true);
  assert.equal(overflow.warnings.length, 1);
  assert.equal(overflow.warnings[0].code, 'NUMBER_OVERFLOW');
  assert.equal(overflow.warnings[0].section, 'RFC 7493 §2.2');

  const underflow = validateIJson('{"tiny": 1e-400}');
  assert.equal(underflow.valid, true);
  assert.equal(underflow.warnings.length, 1);
  assert.equal(underflow.warnings[0].code, 'NUMBER_UNDERFLOW');
  assert.equal(underflow.warnings[0].section, 'RFC 7493 §2.2');
});

test('warns on top-level primitive values per RFC 7493 §4.1', () => {
  for (const sample of ['"hello"', '42', 'true', 'false', 'null']) {
    const res = validateIJson(sample);
    assert.equal(res.valid, true);
    assert.equal(res.conformant, true);
    assert.equal(res.warnings.length, 1);
    assert.equal(res.warnings[0].code, 'TOP_LEVEL_PRIMITIVE');
    assert.equal(res.warnings[0].section, 'RFC 7493 §4.1');

    const strictRes = validateIJson(sample, { strict: true });
    assert.equal(strictRes.valid, true);
    assert.equal(strictRes.conformant, false);
  }
});

test('tracks line and column accurately across CRLF and LF newlines', () => {
  const res = validateIJson('{\r\n  "a": 1,\r\n  "a": 2\r\n}');
  assert.equal(res.valid, false);
  assert.equal(res.errors[0].line, 3);
  assert.equal(res.errors[0].column, 3);
});

test('CLI validates files, stdin, --strict, --json, --quiet, and error exit codes', () => {
  const validFile = join(tmpdir(), `ijson-valid-${Date.now()}.json`);
  const dupFile = join(tmpdir(), `ijson-dup-${Date.now()}.json`);
  const warnFile = join(tmpdir(), `ijson-warn-${Date.now()}.json`);
  const bomFile = join(tmpdir(), `ijson-bom-${Date.now()}.json`);

  writeFileSync(validFile, '{"ok": true}\n', 'utf8');
  writeFileSync(dupFile, '{"a": 1, "a": 2}\n', 'utf8');
  writeFileSync(warnFile, '{"big": 9007199254740992}\n', 'utf8');
  writeFileSync(bomFile, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"ok":true}')]));

  try {
    // --help and --version via execFileSync
    const helpOut = execFileSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
    assert.match(helpOut, /ijson-validate/);
    const verOut = execFileSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' });
    assert.equal(verOut.trim(), '1.0.0');

    // Valid file -> exit 0
    const ok = runCli([validFile]);
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /Valid I-JSON/);

    // Duplicate key file -> exit 1
    const dup = runCli([dupFile]);
    assert.equal(dup.status, 1);
    assert.match(dup.stderr, /DUPLICATE_KEY/);

    // BOM file -> exit 1 + encodingVerified true in --json
    const bom = runCli([bomFile, '--json']);
    assert.equal(bom.status, 1);
    const bomReport = JSON.parse(bom.stdout);
    assert.equal(bomReport.valid, false);
    assert.equal(bomReport.encodingVerified, true);
    assert.equal(bomReport.errors[0].code, 'BOM_NOT_ALLOWED');

    // Warning file without --strict -> exit 0; with --strict -> exit 1
    const warnNormal = runCli([warnFile]);
    assert.equal(warnNormal.status, 0);
    const warnStrict = runCli([warnFile, '--strict']);
    assert.equal(warnStrict.status, 1);

    // --quiet suppresses output
    const quietFail = runCli([dupFile, '--quiet']);
    assert.equal(quietFail.status, 1);
    assert.equal(quietFail.stdout, '');
    assert.equal(quietFail.stderr, '');

    // Stdin pipe (explicit '-' and implicit piped stdin)
    const pipeDash = runCli(['-', '--json'], '{"stdin": true}');
    assert.equal(pipeDash.status, 0);
    assert.equal(JSON.parse(pipeDash.stdout).encodingVerified, true);

    const pipeImplicit = runCli(['--strict', '--json'], '"top-level-string"');
    assert.equal(pipeImplicit.status, 1);
    const pipeReport = JSON.parse(pipeImplicit.stdout);
    assert.equal(pipeReport.valid, true);
    assert.equal(pipeReport.conformant, false);
    assert.equal(pipeReport.warnings[0].code, 'TOP_LEVEL_PRIMITIVE');

    // Exit code 2 for unknown option and missing file
    const badOpt = runCli(['--does-not-exist']);
    assert.equal(badOpt.status, 2);

    const missingFile = runCli([join(tmpdir(), `no-such-ijson-${Date.now()}.json`)]);
    assert.equal(missingFile.status, 2);
  } finally {
    for (const f of [validFile, dupFile, warnFile, bomFile]) {
      try {
        unlinkSync(f);
      } catch {
        // ignore cleanup errors
      }
    }
  }
});
