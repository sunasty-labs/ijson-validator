# ijson-validator (`@sunasty/ijson-validator`)

[![CI](https://github.com/sunasty-labs/ijson-validator/actions/workflows/ci.yml/badge.svg)](https://github.com/sunasty-labs/ijson-validator/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Dependencies: Zero](https://img.shields.io/badge/dependencies-zero-brightgreen.svg)

Zero-dependency pure ESM library and Node CLI (`ijson-validate`) for validating JSON documents against **RFC 7493 (The I-JSON Message Format)**.

- **Live Browser Demo**: [sunasty.com/json-formatter/](https://sunasty.com/json-formatter/) (runs locally in the browser; the library and CLI in this repository are MIT-licensed while the Sunasty web wrapper is separate)

## Why I-JSON (RFC 7493)?

Standard `JSON.parse()` silently accepts payloads that break cross-language interoperability:

- Duplicate object keys are silently overwritten instead of rejected.
- Integers outside `[-(2^53)+1, (2^53)-1]` are silently rounded to IEEE 754 binary64 floats.
- Lone UTF-16 surrogates (`\uD800`) and Unicode noncharacters (`\uFDD0`, `\uD83F\uDFFE`) pass through without error.
- UTF-8 byte order marks (BOM) and invalid byte streams are invisible once decoded to a JS string.

`ijson-validator` uses a single-pass strict RFC 8259 / RFC 7493 recursive-descent scanner with zero dependencies and separates normative `MUST` / `MUST NOT` errors from `SHOULD NOT` interoperability warnings.

## RFC 7493 Coverage: MUST vs SHOULD

| Code | Severity | RFC Reference | Rule Checked |
| :--- | :--- | :--- | :--- |
| `BOM_NOT_ALLOWED` | `error` (MUST NOT) | RFC 7493 §2.1 / RFC 7159 §8.1 | Leading UTF-8 BOM (`0xEF 0xBB 0xBF` / `U+FEFF`). |
| `INVALID_UTF8` | `error` (MUST) | RFC 7493 §2.1 | Invalid UTF-8 byte sequence (`TextDecoder('utf-8', { fatal: true })`). |
| `SYNTAX_ERROR` | `error` (MUST) | RFC 7493 §2 / RFC 8259 | Strict JSON syntax (no comments, trailing commas, single quotes, leading zeros, unescaped `U+0000..U+001F`, trailing tokens, or nesting depth > 512). |
| `LONE_SURROGATE` | `error` (MUST NOT) | RFC 7493 §2.1 | Unpaired high (`U+D800..U+DBFF`) or low (`U+DC00..U+DFFF`) surrogate, raw or `\uXXXX`-escaped. |
| `NONCHARACTER` | `error` (MUST NOT) | RFC 7493 §2.1 | Any of the 66 Unicode noncharacters (`U+FDD0..U+FDEF` and `U+xxFFFE` / `U+xxFFFF` across planes `0..16`, including surrogate pairs such as `\uD83F\uDFFE`). |
| `DUPLICATE_KEY` | `error` (MUST NOT) | RFC 7493 §2.3 | Duplicate object member names compared after unescaping (`"a"` equals `"\u0061"`), without NFC/NFD normalization (`"e\u0301"` and `"\u00e9"` remain distinct). |
| `UNSAFE_INTEGER` | `warning` (SHOULD NOT) | RFC 7493 §2.2 | Exact integer outside `[-(2^53)+1, (2^53)-1]` (`±9007199254740991`), checked with `BigInt` before float64 rounding. |
| `NUMBER_OVERFLOW` | `warning` (SHOULD NOT) | RFC 7493 §2.2 | Finite JSON number that overflows IEEE 754 binary64 (e.g. `1e400`). |
| `NUMBER_UNDERFLOW` | `warning` (SHOULD NOT) | RFC 7493 §2.2 | Non-zero JSON number that underflows to `0` in IEEE 754 binary64 (e.g. `1e-400`). |
| `TOP_LEVEL_PRIMITIVE` | `warning` (SHOULD NOT) | RFC 7493 §4.1 | Root JSON value is a string, number, boolean, or `null` instead of an object or array. |

## Installation

```bash
npm install ijson-validator
```

Or run directly from source / JSR:

```bash
npx jsr add @sunasty/ijson-validator
```

## Programmatic Usage (JS / TS)

Pass a `Uint8Array` or `ArrayBuffer` (including a Node `Buffer`) to verify UTF-8 encoding and BOM absence (`encodingVerified: true`). Passing a JS string validates everything except raw byte encoding (`encodingVerified: false`).

```ts
import { readFileSync } from 'node:fs';
import { validateIJson } from 'ijson-validator';

const bytes = readFileSync('payload.json');
const result = validateIJson(bytes, { strict: false });

console.log(result.valid);            // true if errors.length === 0
console.log(result.conformant);       // strict ? valid && warnings.length === 0 : valid
console.log(result.encodingVerified); // true for Uint8Array / ArrayBuffer, false for string
console.log(result.errors);           // IJsonIssue[]
console.log(result.warnings);         // IJsonIssue[]
```

Each issue in `errors` and `warnings` has the shape:

```ts
interface IJsonIssue {
  severity: 'error' | 'warning';
  code: IJsonIssueCode;
  section: string;
  message: string;
  line: number;
  column: number;
  path: string;
}
```

## CLI Usage

`ijson-validate` always reads raw bytes from files or stdin so UTF-8 encoding and BOM absence are verified byte-for-byte.

```bash
# Validate a file
ijson-validate payload.json

# Fail on SHOULD NOT warnings too (exit code 1)
ijson-validate payload.json --strict

# Machine-readable JSON report
ijson-validate payload.json --json

# Pipe from stdin (explicit '-' or automatic when stdin is piped)
cat payload.json | ijson-validate --strict
ijson-validate - < payload.json

# Exit code only (for CI scripts)
ijson-validate payload.json --quiet
```

Exit codes:

- `0`: valid I-JSON (and zero warnings when `--strict` is set)
- `1`: invalid I-JSON (or warnings present with `--strict`)
- `2`: usage or I/O error

## Security & License

- Zero runtime dependencies, zero network calls, and zero install scripts.
- Governed by [Sunasty Labs Contributing Guidelines](https://github.com/sunasty-labs/.github/blob/main/CONTRIBUTING.md) and [Security Policy](https://github.com/sunasty-labs/.github/blob/main/SECURITY.md).
- Licensed under the [MIT License](./LICENSE).
