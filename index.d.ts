/**
 * Zero-dependency RFC 7493 (I-JSON) validator library.
 *
 * @module
 */

/** Severity of an RFC 7493 validation finding. */
export type IJsonIssueSeverity = 'error' | 'warning';

/** Machine-readable RFC 7493 finding code. */
export type IJsonIssueCode =
  | 'BOM_NOT_ALLOWED'
  | 'INVALID_UTF8'
  | 'SYNTAX_ERROR'
  | 'LONE_SURROGATE'
  | 'NONCHARACTER'
  | 'DUPLICATE_KEY'
  | 'UNSAFE_INTEGER'
  | 'NUMBER_OVERFLOW'
  | 'NUMBER_UNDERFLOW'
  | 'TOP_LEVEL_PRIMITIVE';

/** Single RFC 7493 error or interoperability warning. */
export interface IJsonIssue {
  severity: IJsonIssueSeverity;
  code: IJsonIssueCode;
  section: string;
  message: string;
  line: number;
  column: number;
  path: string;
}

/** Options accepted by {@link validateIJson}. */
export interface IJsonValidationOptions {
  /** When true, warnings make `conformant` false. Defaults to `false`. */
  strict?: boolean;
  /** Maximum container nesting depth before aborting. Defaults to `512`. */
  maxDepth?: number;
}

/** Result returned by {@link validateIJson}. */
export interface IJsonValidationResult {
  /** True when all RFC 7493 MUST / MUST NOT requirements pass (`errors.length === 0`). */
  valid: boolean;
  /** True when `valid` holds and, if `strict` is enabled, `warnings.length === 0`. */
  conformant: boolean;
  /** True when UTF-8 encoding and BOM absence were verified directly on raw bytes. */
  encodingVerified: boolean;
  /** Normative RFC 7493 MUST / MUST NOT violations. */
  errors: IJsonIssue[];
  /** Non-fatal RFC 7493 SHOULD NOT / interoperability warnings. */
  warnings: IJsonIssue[];
}

/**
 * Validate a JSON document against RFC 7493 (The I-JSON Message Format).
 *
 * Pass a `Uint8Array` or `ArrayBuffer` to verify UTF-8 encoding and reject a
 * leading UTF-8 BOM (`encodingVerified: true`). Passing a JS string validates
 * JSON syntax, Unicode scalars, duplicate keys, number bounds, and top-level
 * structure (`encodingVerified: false`).
 */
export declare function validateIJson(
  input: string | Uint8Array | ArrayBuffer,
  options?: IJsonValidationOptions,
): IJsonValidationResult;
