import { readFileSync } from "node:fs";
import { compile, evaluate, evaluateMany, JqtError, type Mode, type PackName } from "@jqt/core";

export interface CliIo {
  readonly readFile: (path: string) => string;
  readonly readStdin: () => Promise<string>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

interface ParsedArgs {
  query?: string;
  queryFile?: string;
  inputFile?: string;
  mode: Mode;
  packs: PackName[];
  batch: boolean;
  ndjson: boolean;
  validateOnly: boolean;
  pretty: boolean;
  help: boolean;
  version: boolean;
}

const HELP_TEXT = `JQT — JSON Query Transformer (v0.1.0)

Usage:
  jqt --query '<json>' [--input file.json] [options]
  jqt --query-file query.jqt.json [--input file.json] [options]

Options:
  -q, --query <json>       Inline JQT query JSON
  -f, --query-file <path>  Path to JQT query JSON file
  -i, --input <path>       Path to input JSON file (defaults to stdin)
  -m, --mode <mode>        strict (default) or lenient
      --packs <list>       Comma-separated opt-in domain packs (e.g. stats)
      --batch              Treat input JSON array as batch of documents
      --ndjson             Stream newline-delimited JSON input/output
      --validate-only      Validate query without evaluating input
      --pretty             Pretty-print JSON output
  -v, --version            Show CLI version
  -h, --help               Show this help text
`;

function parseArgs(argv: readonly string[]): ParsedArgs {
  const args: ParsedArgs = {
    mode: "strict",
    packs: [],
    batch: false,
    ndjson: false,
    validateOnly: false,
    pretty: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] as string;
    const next = () => {
      i += 1;
      const val = argv[i];
      if (val === undefined) {
        throw new JqtError("PARSE_ERROR", "parse", "$cli", `Missing value for flag "${token}"`);
      }
      return val;
    };

    switch (token) {
      case "-q":
      case "--query":
        args.query = next();
        break;
      case "-f":
      case "--query-file":
        args.queryFile = next();
        break;
      case "-i":
      case "--input":
        args.inputFile = next();
        break;
      case "-m":
      case "--mode": {
        const m = next();
        if (m !== "strict" && m !== "lenient") {
          throw new JqtError(
            "PARSE_ERROR",
            "parse",
            "$cli",
            `Invalid mode "${m}"; expected "strict" or "lenient"`,
          );
        }
        args.mode = m;
        break;
      }
      case "--packs": {
        const raw = next();
        for (const item of raw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)) {
          if (item !== "stats") {
            throw new JqtError(
              "PARSE_ERROR",
              "parse",
              "$cli",
              `Unknown pack "${item}"; available packs: stats`,
            );
          }
          if (!args.packs.includes(item)) args.packs.push(item);
        }
        break;
      }
      case "--batch":
        args.batch = true;
        break;
      case "--ndjson":
        args.ndjson = true;
        break;
      case "--validate-only":
        args.validateOnly = true;
        break;
      case "--pretty":
        args.pretty = true;
        break;
      case "-h":
      case "--help":
        args.help = true;
        break;
      case "-v":
      case "--version":
        args.version = true;
        break;
      default:
        throw new JqtError("PARSE_ERROR", "parse", "$cli", `Unknown argument "${token}"`);
    }
  }
  return args;
}

function parseJsonStrict(raw: string, errPath: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new JqtError("PARSE_ERROR", "parse", errPath, `Invalid JSON: ${detail}`);
  }
}

function formatJson(value: unknown, pretty: boolean): string {
  return pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
}

export function defaultCliIo(): CliIo {
  return {
    readFile: (p) => readFileSync(p, "utf8"),
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString("utf8");
    },
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
  };
}

export async function runCli(argv: readonly string[], io: CliIo = defaultCliIo()): Promise<number> {
  try {
    const args = parseArgs(argv);
    if (args.help) {
      io.stdout(HELP_TEXT.trimEnd());
      return 0;
    }
    if (args.version) {
      io.stdout("0.1.0");
      return 0;
    }
    if (!args.query && !args.queryFile) {
      throw new JqtError("PARSE_ERROR", "parse", "$cli", "Provide --query or --query-file");
    }
    const rawQuery = args.query ?? io.readFile(args.queryFile as string);
    const parsedQuery = parseJsonStrict(rawQuery, "$query");
    const compiled = compile(parsedQuery, { mode: args.mode, packs: args.packs });

    if (args.validateOnly) {
      io.stdout(formatJson({ valid: true, version: compiled.version }, args.pretty));
      return 0;
    }

    const rawInput = args.inputFile ? io.readFile(args.inputFile) : await io.readStdin();
    if (args.ndjson) {
      const lines = rawInput.split(/\r?\n/).filter((line) => line.trim().length > 0);
      for (let i = 0; i < lines.length; i++) {
        const doc = parseJsonStrict(lines[i] as string, `$input[${i}]`);
        const res = evaluate(compiled, doc);
        if (res.kind === "match") {
          io.stdout(formatJson(res.output, args.pretty));
        }
      }
      return 0;
    }

    const parsedInput = parseJsonStrict(rawInput, "$input");
    if (args.batch) {
      if (!Array.isArray(parsedInput)) {
        throw new JqtError("TYPE_ERROR", "eval", "$input", "--batch requires a JSON array input");
      }
      const outputs = evaluateMany(compiled, parsedInput);
      io.stdout(formatJson(outputs, args.pretty));
      return 0;
    }

    const result = evaluate(compiled, parsedInput);
    if (result.kind === "noMatch") {
      return 1;
    }
    io.stdout(formatJson(result.output, args.pretty));
    return 0;
  } catch (err) {
    if (err instanceof JqtError) {
      io.stderr(JSON.stringify(err.toJSON()));
      return 2;
    }
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(JSON.stringify({ code: "PARSE_ERROR", phase: "parse", path: "$cli", message }));
    return 2;
  }
}
