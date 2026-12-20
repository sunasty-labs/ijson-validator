/**
 * Zero-dependency RFC 7493 (I-JSON) validator.
 *
 * Enforces normative MUST / MUST NOT rules (UTF-8 without BOM, strict RFC 8259
 * JSON grammar, no lone surrogates, no Unicode noncharacters, unique object
 * member names after unescaping without NFC/NFD normalization) separately from
 * SHOULD NOT interoperability warnings (IEEE 754 binary64 safe integer range,
 * overflow, underflow, and top-level primitives).
 *
 * @module
 */

const DEFAULT_MAX_DEPTH = 512;
const MAX_SAFE_BIGINT = 9007199254740991n;
const MAX_SAFE_DIGITS = 16;
const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const NONZERO_DIGIT_RE = /[1-9]/;

const LITERAL_BY_CODE = Object.freeze({
  0x74: 'true',
  0x66: 'false',
  0x6e: 'null',
});

const SIMPLE_ESCAPES = Object.freeze({
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
});

class ParseAbort extends Error {}

function isNoncharacter(cp) {
  if (cp >= 0xfdd0 && cp <= 0xfdef) return true;
  const low16 = cp & 0xffff;
  return (low16 === 0xfffe || low16 === 0xffff) && cp <= 0x10ffff;
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isJsonWhitespace(code) {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isDigit(code) {
  return code >= 0x30 && code <= 0x39;
}

function hexValue(code) {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x37;
  if (code >= 0x61 && code <= 0x66) return code - 0x57;
  return -1;
}

function parseHex4(text, offset) {
  if (offset + 4 > text.length) return -1;
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    const nibble = hexValue(text.charCodeAt(offset + i));
    if (nibble < 0) return -1;
    value = (value << 4) | nibble;
  }
  return value;
}

function formatCodePoint(cp) {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

function formatKeyPath(parent, key) {
  return IDENTIFIER_RE.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
}

function hasUtf8Bom(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function makeIssue(severity, code, section, message, loc, path) {
  return {
    severity,
    code,
    section,
    message,
    line: loc.line,
    column: loc.column,
    path,
  };
}

function decodeInput(input, errors) {
  const startLoc = { line: 1, column: 1 };
  if (typeof input === 'string') {
    if (input.length > 0 && input.charCodeAt(0) === 0xfeff) {
      errors.push(
        makeIssue(
          'error',
          'BOM_NOT_ALLOWED',
          'RFC 7493 §2.1 / RFC 7159 §8.1',
          'UTF-8 byte order mark (BOM) is not allowed in I-JSON.',
          startLoc,
          '$',
        ),
      );
      return { text: input.slice(1), encodingVerified: false, fatal: false };
    }
    return { text: input, encodingVerified: false, fatal: false };
  }

  if (!(input instanceof Uint8Array) && !(input instanceof ArrayBuffer)) {
    throw new TypeError('validateIJson expects a string, Uint8Array, or ArrayBuffer.');
  }

  let bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  if (hasUtf8Bom(bytes)) {
    errors.push(
      makeIssue(
        'error',
        'BOM_NOT_ALLOWED',
        'RFC 7493 §2.1 / RFC 7159 §8.1',
        'UTF-8 byte order mark (BOM) is not allowed in I-JSON.',
        startLoc,
        '$',
      ),
    );
    bytes = bytes.subarray(3);
  }

  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return { text: decoder.decode(bytes), encodingVerified: true, fatal: false };
  } catch {
    errors.push(
      makeIssue(
        'error',
        'INVALID_UTF8',
        'RFC 7493 §2.1',
        'Input is not valid UTF-8.',
        startLoc,
        '$',
      ),
    );
    return { text: '', encodingVerified: true, fatal: true };
  }
}

function isUnsafeExactInteger(intDigits, fracDigits, expValue) {
  const combined = intDigits + fracDigits;
  let start = 0;
  while (start < combined.length && combined.charCodeAt(start) === 0x30) {
    start += 1;
  }
  if (start === combined.length) return false;

  let end = combined.length;
  while (end > start && combined.charCodeAt(end - 1) === 0x30) {
    end -= 1;
  }

  const trailingZeros = combined.length - end;
  const sig = combined.slice(start, end);
  const shift = expValue - fracDigits.length + trailingZeros;

  if (shift < 0) return false;
  const totalDigits = sig.length + shift;
  if (totalDigits > MAX_SAFE_DIGITS) return true;
  if (totalDigits < MAX_SAFE_DIGITS) return false;

  return BigInt(sig + '0'.repeat(shift)) > MAX_SAFE_BIGINT;
}

function checkNumberBounds(raw, intDigits, fracDigits, expValue, loc, path, warnings) {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    warnings.push(
      makeIssue(
        'warning',
        'NUMBER_OVERFLOW',
        'RFC 7493 §2.2',
        `Number ${raw} overflows IEEE 754 binary64 range.`,
        loc,
        path,
      ),
    );
    return;
  }

  if (num === 0 && NONZERO_DIGIT_RE.test(intDigits + fracDigits)) {
    warnings.push(
      makeIssue(
        'warning',
        'NUMBER_UNDERFLOW',
        'RFC 7493 §2.2',
        `Number ${raw} underflows to 0 in IEEE 754 binary64.`,
        loc,
        path,
      ),
    );
    return;
  }

  if (isUnsafeExactInteger(intDigits, fracDigits, expValue)) {
    warnings.push(
      makeIssue(
        'warning',
        'UNSAFE_INTEGER',
        'RFC 7493 §2.2',
        `Integer ${raw} is outside the interoperable range [-(2^53)+1, (2^53)-1].`,
        loc,
        path,
      ),
    );
  }
}

class IJsonScanner {
  constructor(text, maxDepth, errors, warnings) {
    this.text = text;
    this.len = text.length;
    this.pos = 0;
    this.line = 1;
    this.col = 1;
    this.maxDepth = maxDepth;
    this.errors = errors;
    this.warnings = warnings;
  }

  loc() {
    return { line: this.line, column: this.col };
  }

  addError(code, section, message, loc, path) {
    this.errors.push(makeIssue('error', code, section, message, loc, path));
  }

  addWarning(code, section, message, loc, path) {
    this.warnings.push(makeIssue('warning', code, section, message, loc, path));
  }

  fail(message, loc, path) {
    this.addError('SYNTAX_ERROR', 'RFC 7493 §2', message, loc, path);
    throw new ParseAbort();
  }

  advance() {
    const ch = this.text.charCodeAt(this.pos);
    this.pos += 1;
    if (ch === 0x0a) {
      this.line += 1;
      this.col = 1;
    } else if (ch === 0x0d) {
      if (this.pos < this.len && this.text.charCodeAt(this.pos) === 0x0a) {
        this.pos += 1;
      }
      this.line += 1;
      this.col = 1;
    } else {
      this.col += 1;
    }
  }

  skipWhitespace() {
    while (this.pos < this.len && isJsonWhitespace(this.text.charCodeAt(this.pos))) {
      this.advance();
    }
  }

  consumeDigits() {
    while (this.pos < this.len && isDigit(this.text.charCodeAt(this.pos))) {
      this.pos += 1;
      this.col += 1;
    }
  }

  parseRoot() {
    this.skipWhitespace();
    if (this.pos >= this.len) {
      this.fail('Unexpected end of JSON input.', this.loc(), '$');
    }
    const rootLoc = this.loc();
    const rootKind = this.parseValue('$', 0);
    this.skipWhitespace();
    if (this.pos < this.len) {
      this.fail(
        `Unexpected trailing token '${this.text[this.pos]}' after root value.`,
        this.loc(),
        '$',
      );
    }
    if (rootKind === 'primitive') {
      this.addWarning(
        'TOP_LEVEL_PRIMITIVE',
        'RFC 7493 §4.1',
        'Top-level value should be a JSON object or array, not a primitive.',
        rootLoc,
        '$',
      );
    }
  }

  parseValue(path, depth) {
    if (this.pos >= this.len) {
      this.fail('Unexpected end of JSON input while expecting a value.', this.loc(), path);
    }
    const code = this.text.charCodeAt(this.pos);
    if (code === 0x7b) {
      this.parseObject(path, depth + 1);
      return 'container';
    }
    if (code === 0x5b) {
      this.parseArray(path, depth + 1);
      return 'container';
    }
    if (code === 0x22) {
      this.parseString(path);
      return 'primitive';
    }
    const literal = LITERAL_BY_CODE[code];
    if (literal) return this.parseLiteral(literal, path);
    if (code === 0x2d || isDigit(code)) {
      this.parseNumber(path);
      return 'primitive';
    }
    this.fail(`Unexpected token '${this.text[this.pos]}'.`, this.loc(), path);
  }

  parseLiteral(expected, path) {
    const startLoc = this.loc();
    if (!this.text.startsWith(expected, this.pos)) {
      this.fail(`Unexpected token while expecting '${expected}'.`, startLoc, path);
    }
    this.pos += expected.length;
    this.col += expected.length;
    return 'primitive';
  }

  checkDepth(depth, loc, path) {
    if (depth > this.maxDepth) {
      this.fail(`Maximum nesting depth (${this.maxDepth}) exceeded.`, loc, path);
    }
  }

  parseObject(path, depth) {
    const startLoc = this.loc();
    this.checkDepth(depth, startLoc, path);
    this.advance();
    this.skipWhitespace();
    if (this.pos < this.len && this.text.charCodeAt(this.pos) === 0x7d) {
      this.advance();
      return;
    }

    const seenKeys = new Set();
    while (true) {
      this.parseObjectMember(path, depth, seenKeys);
      this.skipWhitespace();
      if (this.pos >= this.len) {
        this.fail('Unterminated object; expected "," or "}".', this.loc(), path);
      }
      const sep = this.text.charCodeAt(this.pos);
      if (sep === 0x7d) {
        this.advance();
        return;
      }
      if (sep !== 0x2c) {
        this.fail(`Expected "," or "}" in object, found '${this.text[this.pos]}'.`, this.loc(), path);
      }
      this.advance();
      this.skipWhitespace();
    }
  }

  parseObjectMember(path, depth, seenKeys) {
    const keyLoc = this.loc();
    if (this.pos >= this.len || this.text.charCodeAt(this.pos) !== 0x22) {
      this.fail('Expected string property name in object.', keyLoc, path);
    }
    const key = this.parseString(path);
    const memberPath = formatKeyPath(path, key);
    if (seenKeys.has(key)) {
      this.addError(
        'DUPLICATE_KEY',
        'RFC 7493 §2.3',
        `Duplicate object member name ${JSON.stringify(key)} is not allowed in I-JSON.`,
        keyLoc,
        memberPath,
      );
    } else {
      seenKeys.add(key);
    }

    this.skipWhitespace();
    if (this.pos >= this.len || this.text.charCodeAt(this.pos) !== 0x3a) {
      this.fail('Expected ":" after object member name.', this.loc(), memberPath);
    }
    this.advance();
    this.skipWhitespace();
    this.parseValue(memberPath, depth);
  }

  parseArray(path, depth) {
    const startLoc = this.loc();
    this.checkDepth(depth, startLoc, path);
    this.advance();
    this.skipWhitespace();
    if (this.pos < this.len && this.text.charCodeAt(this.pos) === 0x5d) {
      this.advance();
      return;
    }

    let index = 0;
    while (true) {
      this.parseValue(`${path}[${index}]`, depth);
      index += 1;
      this.skipWhitespace();
      if (this.pos >= this.len) {
        this.fail('Unterminated array; expected "," or "]".', this.loc(), path);
      }
      const sep = this.text.charCodeAt(this.pos);
      if (sep === 0x5d) {
        this.advance();
        return;
      }
      if (sep !== 0x2c) {
        this.fail(`Expected "," or "]" in array, found '${this.text[this.pos]}'.`, this.loc(), path);
      }
      this.advance();
      this.skipWhitespace();
    }
  }

  parseString(path) {
    const startLoc = this.loc();
    this.advance();
    let result = '';
    while (this.pos < this.len) {
      const code = this.text.charCodeAt(this.pos);
      if (code === 0x22) {
        this.advance();
        return result;
      }
      result += code === 0x5c ? this.parseEscape(path) : this.parseRawChar(path);
    }
    this.fail('Unterminated string literal.', startLoc, path);
  }

  parseEscape(path) {
    const escLoc = this.loc();
    this.advance();
    if (this.pos >= this.len) {
      this.fail('Unterminated escape sequence in string.', escLoc, path);
    }
    const ch = this.text[this.pos];
    if (ch === 'u') {
      this.advance();
      return this.parseUnicodeEscape(escLoc, path);
    }
    if (Object.hasOwn(SIMPLE_ESCAPES, ch)) {
      this.advance();
      return SIMPLE_ESCAPES[ch];
    }
    this.fail(`Invalid escape sequence '\\${ch}' in string.`, escLoc, path);
  }

  parseUnicodeEscape(escLoc, path) {
    const unit = parseHex4(this.text, this.pos);
    if (unit < 0) {
      this.fail('Invalid Unicode escape sequence; expected 4 hexadecimal digits.', escLoc, path);
    }
    this.pos += 4;
    this.col += 4;

    if (isHighSurrogate(unit)) {
      return this.parseEscapedHighSurrogate(unit, escLoc, path);
    }
    if (isLowSurrogate(unit)) {
      this.addError(
        'LONE_SURROGATE',
        'RFC 7493 §2.1',
        `Lone low surrogate ${formatCodePoint(unit)} is not allowed in I-JSON.`,
        escLoc,
        path,
      );
      return String.fromCharCode(unit);
    }
    if (isNoncharacter(unit)) {
      this.addError(
        'NONCHARACTER',
        'RFC 7493 §2.1',
        `Unicode noncharacter ${formatCodePoint(unit)} is not allowed in I-JSON.`,
        escLoc,
        path,
      );
    }
    return String.fromCharCode(unit);
  }

  parseEscapedHighSurrogate(high, escLoc, path) {
    if (
      this.pos + 5 < this.len &&
      this.text.charCodeAt(this.pos) === 0x5c &&
      this.text.charCodeAt(this.pos + 1) === 0x75
    ) {
      const low = parseHex4(this.text, this.pos + 2);
      if (low >= 0 && isLowSurrogate(low)) {
        this.pos += 6;
        this.col += 6;
        const cp = 0x10000 + ((high - 0xd800) << 10) + (low - 0xdc00);
        if (isNoncharacter(cp)) {
          this.addError(
            'NONCHARACTER',
            'RFC 7493 §2.1',
            `Unicode noncharacter ${formatCodePoint(cp)} is not allowed in I-JSON.`,
            escLoc,
            path,
          );
        }
        return String.fromCodePoint(cp);
      }
    }
    this.addError(
      'LONE_SURROGATE',
      'RFC 7493 §2.1',
      `Lone high surrogate ${formatCodePoint(high)} is not allowed in I-JSON.`,
      escLoc,
      path,
    );
    return String.fromCharCode(high);
  }

  parseRawChar(path) {
    const loc = this.loc();
    const code = this.text.charCodeAt(this.pos);
    if (code < 0x20) {
      this.fail(`Unescaped control character ${formatCodePoint(code)} in string.`, loc, path);
    }
    if (isHighSurrogate(code)) {
      return this.parseRawHighSurrogate(code, loc, path);
    }
    this.pos += 1;
    this.col += 1;
    if (isLowSurrogate(code)) {
      this.addError(
        'LONE_SURROGATE',
        'RFC 7493 §2.1',
        `Lone low surrogate ${formatCodePoint(code)} is not allowed in I-JSON.`,
        loc,
        path,
      );
    } else if (isNoncharacter(code)) {
      this.addError(
        'NONCHARACTER',
        'RFC 7493 §2.1',
        `Unicode noncharacter ${formatCodePoint(code)} is not allowed in I-JSON.`,
        loc,
        path,
      );
    }
    return String.fromCharCode(code);
  }

  parseRawHighSurrogate(high, loc, path) {
    const next = this.pos + 1 < this.len ? this.text.charCodeAt(this.pos + 1) : -1;
    if (isLowSurrogate(next)) {
      this.pos += 2;
      this.col += 1;
      const cp = 0x10000 + ((high - 0xd800) << 10) + (next - 0xdc00);
      if (isNoncharacter(cp)) {
        this.addError(
          'NONCHARACTER',
          'RFC 7493 §2.1',
          `Unicode noncharacter ${formatCodePoint(cp)} is not allowed in I-JSON.`,
          loc,
          path,
        );
      }
      return String.fromCodePoint(cp);
    }
    this.pos += 1;
    this.col += 1;
    this.addError(
      'LONE_SURROGATE',
      'RFC 7493 §2.1',
      `Lone high surrogate ${formatCodePoint(high)} is not allowed in I-JSON.`,
      loc,
      path,
    );
    return String.fromCharCode(high);
  }

  parseNumber(path) {
    const startPos = this.pos;
    const startLoc = this.loc();
    if (this.text.charCodeAt(this.pos) === 0x2d) {
      this.advance();
    }
    const intDigits = this.parseNumberInteger(startLoc, path);
    const fracDigits = this.parseNumberFraction(path);
    const expValue = this.parseNumberExponent(path);
    const raw = this.text.slice(startPos, this.pos);
    checkNumberBounds(raw, intDigits, fracDigits, expValue, startLoc, path, this.warnings);
  }

  parseNumberInteger(startLoc, path) {
    const intStart = this.pos;
    if (this.pos >= this.len) {
      this.fail('Invalid number literal.', startLoc, path);
    }
    const first = this.text.charCodeAt(this.pos);
    if (first === 0x30) {
      this.pos += 1;
      this.col += 1;
      if (this.pos < this.len && isDigit(this.text.charCodeAt(this.pos))) {
        this.fail('Leading zeros are not allowed in JSON numbers.', startLoc, path);
      }
    } else if (first >= 0x31 && first <= 0x39) {
      this.consumeDigits();
    } else {
      this.fail('Invalid number literal.', startLoc, path);
    }
    return this.text.slice(intStart, this.pos);
  }

  parseNumberFraction(path) {
    if (this.pos >= this.len || this.text.charCodeAt(this.pos) !== 0x2e) {
      return '';
    }
    this.pos += 1;
    this.col += 1;
    const fracStart = this.pos;
    this.consumeDigits();
    if (this.pos === fracStart) {
      this.fail('Expected digit after decimal point in number.', this.loc(), path);
    }
    return this.text.slice(fracStart, this.pos);
  }

  parseNumberExponent(path) {
    if (this.pos >= this.len) return 0;
    const ch = this.text.charCodeAt(this.pos);
    if (ch !== 0x65 && ch !== 0x45) return 0;
    this.pos += 1;
    this.col += 1;
    let sign = 1;
    if (this.pos < this.len) {
      const signCh = this.text.charCodeAt(this.pos);
      if (signCh === 0x2d) {
        sign = -1;
        this.pos += 1;
        this.col += 1;
      } else if (signCh === 0x2b) {
        this.pos += 1;
        this.col += 1;
      }
    }
    const expStart = this.pos;
    this.consumeDigits();
    if (this.pos === expStart) {
      this.fail('Expected digit in number exponent.', this.loc(), path);
    }
    return sign * Number(this.text.slice(expStart, this.pos));
  }
}

function resolveMaxDepth(options) {
  const depth = options?.maxDepth;
  return typeof depth === 'number' && Number.isInteger(depth) && depth > 0
    ? depth
    : DEFAULT_MAX_DEPTH;
}

/**
 * Validate a JSON document against RFC 7493 (The I-JSON Message Format).
 *
 * @param {string | Uint8Array | ArrayBuffer} input - Raw UTF-8 bytes or JS string.
 * @param {{ strict?: boolean, maxDepth?: number }} [options] - Validation options.
 * @returns {{
 *   valid: boolean,
 *   conformant: boolean,
 *   encodingVerified: boolean,
 *   errors: Array<{ severity: 'error', code: string, section: string, message: string, line: number, column: number, path: string }>,
 *   warnings: Array<{ severity: 'warning', code: string, section: string, message: string, line: number, column: number, path: string }>
 * }}
 */
export function validateIJson(input, options = {}) {
  const strict = Boolean(options?.strict);
  const maxDepth = resolveMaxDepth(options);

  const errors = [];
  const warnings = [];
  const decoded = decodeInput(input, errors);

  if (!decoded.fatal) {
    const scanner = new IJsonScanner(decoded.text, maxDepth, errors, warnings);
    try {
      scanner.parseRoot();
    } catch (err) {
      if (!(err instanceof ParseAbort)) throw err;
    }
  }

  const valid = errors.length === 0;
  const conformant = strict ? valid && warnings.length === 0 : valid;

  return {
    valid,
    conformant,
    encodingVerified: decoded.encodingVerified,
    errors,
    warnings,
  };
}
