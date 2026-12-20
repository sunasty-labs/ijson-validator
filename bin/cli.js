#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { validateIJson } from '../index.js';

const { version: CLI_VERSION } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

function printHelp() {
  console.log(`ijson-validate v${CLI_VERSION}

Usage:
  ijson-validate <file | -> [options]
  cat file.json | ijson-validate [options]

Options:
  --strict         Fail (exit code 1) when RFC 7493 SHOULD NOT warnings are present
  --json           Print the validation report as JSON
  -q, --quiet      Suppress output and communicate status via exit code only
  -h, --help       Show this help message
  -v, --version    Print version

Exit codes:
  0  Valid I-JSON (and zero warnings when --strict is set)
  1  Invalid I-JSON (or warnings present with --strict)
  2  Usage or I/O error`);
}

const FLAG_MAP = Object.freeze({
  '-h': 'help',
  '--help': 'help',
  '-v': 'version',
  '--version': 'version',
  '--strict': 'strict',
  '--json': 'json',
  '-q': 'quiet',
  '--quiet': 'quiet',
});

function parseCliArgs(argv) {
  const opts = {
    input: '',
    strict: false,
    json: false,
    quiet: false,
    help: false,
    version: false,
  };

  for (const arg of argv) {
    const flagKey = FLAG_MAP[arg];
    if (flagKey) {
      opts[flagKey] = true;
    } else if (arg !== '-' && arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!opts.input) {
      opts.input = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }
  return opts;
}

async function readStdinBytes() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

function formatIssueLine(issue) {
  const tag = issue.severity === 'error' ? 'ERROR' : 'WARN ';
  return `${tag} [${issue.code}] (${issue.section}) ${issue.line}:${issue.column} ${issue.path} - ${issue.message}`;
}

function printHumanReport(result, strict) {
  for (const err of result.errors) {
    console.error(formatIssueLine(err));
  }
  for (const warn of result.warnings) {
    console.error(formatIssueLine(warn));
  }
  if (result.conformant) {
    const warnSuffix =
      result.warnings.length > 0 ? ` (${result.warnings.length} warning(s))` : '';
    console.log(`Valid I-JSON${warnSuffix}`);
    return;
  }
  if (result.valid && strict) {
    console.error(
      `Non-conformant in --strict mode: ${result.warnings.length} warning(s) found.`,
    );
    return;
  }
  console.error(
    `Invalid I-JSON: ${result.errors.length} error(s), ${result.warnings.length} warning(s).`,
  );
}

function formatError(err) {
  return err instanceof Error ? err.message : String(err);
}

async function loadInputBytes(opts) {
  const useStdin = opts.input === '-' || (!opts.input && !process.stdin.isTTY);
  if (!opts.input && !useStdin) {
    printHelp();
    process.exit(2);
  }
  try {
    return useStdin ? await readStdinBytes() : readFileSync(opts.input);
  } catch (err) {
    console.error(`I/O Error: ${formatError(err)}`);
    process.exit(2);
  }
}

function emitResult(result, opts) {
  if (opts.quiet) return;
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  printHumanReport(result, opts.strict);
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${formatError(err)}`);
    process.exit(2);
  }

  if (opts.version) {
    console.log(CLI_VERSION);
    return;
  }
  if (opts.help) {
    printHelp();
    return;
  }

  const bytes = await loadInputBytes(opts);
  const result = validateIJson(bytes, { strict: opts.strict });
  emitResult(result, opts);
  process.exit(result.conformant ? 0 : 1);
}

main().catch((err) => {
  console.error(`Error: ${formatError(err)}`);
  process.exit(2);
});
