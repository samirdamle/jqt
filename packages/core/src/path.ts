import type { BudgetTracker } from "./budget.js";
import { type ErrorPhase, jqtError } from "./errors.js";
import {
  assertSafeKey,
  hasOwn,
  isPlainObject,
  type JsonObject,
  type JsonValue,
  MISSING,
  type Mode,
  type RuntimeValue,
} from "./values.js";

export type PathSegment =
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "index"; readonly index: number }
  | { readonly kind: "wildcard" };

export interface ParsedPath {
  readonly raw: string;
  readonly root: "current" | "root";
  readonly segments: readonly PathSegment[];
  /**
   * True for a path written without `@` (a predicate field key or projection path). A bare path
   * always reads the current item and never resolves an `as` binding (ADR-0011 §3).
   */
  readonly bare?: boolean;
}

const NAME_START = /^[A-Za-z_]$/;
const NAME_CHAR = /^[A-Za-z0-9_-]$/;
const DIGIT = /^[0-9]$/;

export function parsePath(
  raw: string,
  options: {
    readonly requireAt: boolean;
    readonly destinationOnly?: boolean;
    readonly phase?: ErrorPhase;
    readonly errorPath?: string;
  },
): ParsedPath {
  const phase = options.phase ?? "parse";
  const errPath = options.errorPath ?? raw;

  if (raw.length === 0) {
    throw jqtError("INVALID_PATH", phase, errPath, "Path must not be empty");
  }

  let pos = 0;
  let root: "current" | "root" = "current";

  if (options.requireAt) {
    if (raw[0] !== "@") {
      throw jqtError("INVALID_PATH", phase, errPath, `Reference must start with "@": "${raw}"`);
    }
    pos = 1;
    if (raw[pos] === "@") {
      root = "root";
      pos = 2;
      if (pos === raw.length) {
        return { raw, root, segments: [] };
      }
      if (raw[pos] !== "." && raw[pos] !== "[") {
        throw jqtError("INVALID_PATH", phase, errPath, `Invalid root reference: "${raw}"`);
      }
    } else if (pos === raw.length) {
      return { raw, root, segments: [] };
    }
  } else if (raw[0] === "@") {
    throw jqtError("INVALID_PATH", phase, errPath, `Unexpected "@" in path: "${raw}"`);
  }

  const segments: PathSegment[] = [];
  let isFirst = root === "current";

  while (pos < raw.length) {
    const ch = raw[pos] as string;
    if (ch === ".") {
      if (isFirst) {
        throw jqtError("INVALID_PATH", phase, errPath, `Unexpected leading dot in path: "${raw}"`);
      }
      pos += 1;
      if (pos >= raw.length) {
        throw jqtError("INVALID_PATH", phase, errPath, `Trailing dot in path: "${raw}"`);
      }
      const { name, nextPos } = readUnquotedName(raw, pos, phase, errPath);
      assertSafeKey(name, "validate", errPath);
      segments.push({ kind: "key", key: name });
      pos = nextPos;
      isFirst = false;
      continue;
    }

    if (ch === "[") {
      pos += 1;
      if (pos >= raw.length) {
        throw jqtError("INVALID_PATH", phase, errPath, `Unclosed "[" in path: "${raw}"`);
      }
      const next = raw[pos] as string;
      if (next === '"') {
        const { key, nextPos } = readQuotedKey(raw, pos, phase, errPath);
        if (raw[nextPos] !== "]") {
          throw jqtError("INVALID_PATH", phase, errPath, `Expected "]" in path: "${raw}"`);
        }
        assertSafeKey(key, "validate", errPath);
        segments.push({ kind: "key", key });
        pos = nextPos + 1;
      } else if (next === "*") {
        if (raw[pos + 1] !== "]") {
          throw jqtError("INVALID_PATH", phase, errPath, `Invalid wildcard in path: "${raw}"`);
        }
        if (options.destinationOnly) {
          throw jqtError(
            "INVALID_PATH",
            phase,
            errPath,
            `Wildcards are not allowed in destination path: "${raw}"`,
          );
        }
        segments.push({ kind: "wildcard" });
        pos += 2;
      } else if (DIGIT.test(next)) {
        let end = pos;
        while (end < raw.length && DIGIT.test(raw[end] as string)) {
          end += 1;
        }
        if (raw[end] !== "]") {
          throw jqtError("INVALID_PATH", phase, errPath, `Invalid array index in path: "${raw}"`);
        }
        const digits = raw.slice(pos, end);
        if (digits.length > 1 && digits[0] === "0") {
          throw jqtError(
            "INVALID_PATH",
            phase,
            errPath,
            `Leading zero in array index is forbidden: "${raw}"`,
          );
        }
        if (options.destinationOnly) {
          throw jqtError(
            "INVALID_PATH",
            phase,
            errPath,
            `Array indexes are not allowed in destination path: "${raw}"`,
          );
        }
        const index = Number.parseInt(digits, 10);
        if (!Number.isSafeInteger(index)) {
          throw jqtError("INVALID_PATH", phase, errPath, `Unsafe array index in path: "${raw}"`);
        }
        segments.push({ kind: "index", index });
        pos = end + 1;
      } else {
        throw jqtError("INVALID_PATH", phase, errPath, `Invalid bracket segment in path: "${raw}"`);
      }
      isFirst = false;
      continue;
    }

    if (isFirst) {
      const { name, nextPos } = readUnquotedName(raw, pos, phase, errPath);
      assertSafeKey(name, "validate", errPath);
      segments.push({ kind: "key", key: name });
      pos = nextPos;
      isFirst = false;
      continue;
    }

    throw jqtError(
      "INVALID_PATH",
      phase,
      errPath,
      `Unexpected character "${ch}" at position ${pos} in path: "${raw}"`,
    );
  }

  return options.requireAt ? { raw, root, segments } : { raw, root, segments, bare: true };
}

function readUnquotedName(
  raw: string,
  start: number,
  phase: ErrorPhase,
  errPath: string,
): { name: string; nextPos: number } {
  const first = raw[start];
  if (first === undefined || !NAME_START.test(first)) {
    throw jqtError("INVALID_PATH", phase, errPath, `Invalid path segment in: "${raw}"`);
  }
  let end = start + 1;
  while (end < raw.length && NAME_CHAR.test(raw[end] as string)) {
    end += 1;
  }
  return { name: raw.slice(start, end), nextPos: end };
}

function readQuotedKey(
  raw: string,
  start: number,
  phase: ErrorPhase,
  errPath: string,
): { key: string; nextPos: number } {
  let pos = start + 1;
  while (pos < raw.length) {
    const ch = raw[pos] as string;
    if (ch === "\\") {
      pos += 2;
      continue;
    }
    if (ch === '"') {
      const jsonToken = raw.slice(start, pos + 1);
      try {
        const parsed = JSON.parse(jsonToken) as unknown;
        if (typeof parsed !== "string") {
          throw new Error("Expected string");
        }
        return { key: parsed, nextPos: pos + 1 };
      } catch {
        throw jqtError(
          "INVALID_PATH",
          phase,
          errPath,
          `Invalid JSON escape in bracket key: "${raw}"`,
        );
      }
    }
    pos += 1;
  }
  throw jqtError("INVALID_PATH", phase, errPath, `Unterminated quoted key in path: "${raw}"`);
}

export function evalSegments(
  startValue: RuntimeValue,
  segments: readonly PathSegment[],
  mode: Mode,
  budget: BudgetTracker,
  errPath: string,
): RuntimeValue {
  let current: RuntimeValue = startValue;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] as PathSegment;
    budget.step(errPath);
    if (current === MISSING) {
      return MISSING;
    }
    if (seg.kind === "key") {
      assertSafeKey(seg.key, "eval", errPath);
      if (isPlainObject(current) && hasOwn(current, seg.key)) {
        const val = current[seg.key];
        current = val === undefined ? MISSING : val;
      } else {
        return MISSING;
      }
      continue;
    }
    if (seg.kind === "index") {
      if (Array.isArray(current) && seg.index < current.length) {
        const val = current[seg.index];
        current = val === undefined ? MISSING : val;
      } else {
        return MISSING;
      }
      continue;
    }
    // Wildcard flattens one level per wildcard (RFC 9535 nodelist semantics).
    if (!Array.isArray(current)) {
      if (mode === "lenient") {
        return MISSING;
      }
      throw jqtError("TYPE_ERROR", "eval", errPath, `Wildcard "[*]" requires an array value`);
    }
    const rest = segments.slice(i + 1);
    const results: JsonValue[] = [];
    for (let j = 0; j < current.length; j++) {
      budget.step(errPath);
      const item = current[j] as JsonValue;
      const resolved = evalSegments(item, rest, mode, budget, errPath);
      if (resolved === MISSING) {
        continue;
      }
      if (hasWildcard(rest) && Array.isArray(resolved)) {
        for (const inner of resolved) {
          results.push(inner);
        }
      } else {
        results.push(resolved);
      }
    }
    return results;
  }

  return current;
}

function hasWildcard(segments: readonly PathSegment[]): boolean {
  return segments.some((s) => s.kind === "wildcard");
}

export function setDestination(
  target: JsonObject,
  segments: readonly PathSegment[],
  value: JsonValue,
  errPath: string,
): void {
  let cursor: JsonObject = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i] as PathSegment;
    if (seg.kind !== "key") {
      throw jqtError("INVALID_PATH", "validate", errPath, "Destination path accepts keys only");
    }
    assertSafeKey(seg.key, "eval", errPath);
    const existing = hasOwn(cursor, seg.key) ? cursor[seg.key] : undefined;
    if (isPlainObject(existing)) {
      cursor = existing;
    } else {
      const next: JsonObject = {};
      Object.defineProperty(cursor, seg.key, {
        value: next,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      cursor = next;
    }
  }
  const last = segments[segments.length - 1];
  if (last === undefined || last.kind !== "key") {
    throw jqtError("INVALID_PATH", "validate", errPath, "Destination path accepts keys only");
  }
  assertSafeKey(last.key, "eval", errPath);
  Object.defineProperty(cursor, last.key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function destinationKeyPath(segments: readonly PathSegment[]): string[] {
  return segments.map((s) => {
    if (s.kind !== "key") {
      throw jqtError("INVALID_PATH", "validate", "$", "Destination path accepts keys only");
    }
    return s.key;
  });
}
