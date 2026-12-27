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

/** What a single segment selects from one value. */
export type PathSelector =
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "index"; readonly index: number }
  | { readonly kind: "wildcard" };

/**
 * `..name`, `..["key"]`, `..[n]` or `..[*]` (ADR-0015): the selector applied to the starting
 * value and every value nested inside it.
 */
export type DescendantSegment = {
  readonly kind: "descendant";
  readonly selector: PathSelector;
};

export type PathSegment = PathSelector | DescendantSegment;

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
    /** Accept `..` descendant segments (references and predicate keys only, ADR-0015 §1). */
    readonly allowDescendant?: boolean;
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
    if (ch === "." && raw[pos + 1] === ".") {
      if (!options.allowDescendant) {
        throw jqtError(
          "INVALID_PATH",
          phase,
          errPath,
          `".." is only allowed in references and predicate keys: "${raw}"`,
        );
      }
      pos += 2;
      const { selector, nextPos } = readDescendantSelector(raw, pos, phase, errPath);
      segments.push({ kind: "descendant", selector });
      pos = nextPos;
      isFirst = false;
      continue;
    }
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

/** Reads what follows `..`: a name, `["key"]`, `[n]` or `[*]`. */
function readDescendantSelector(
  raw: string,
  start: number,
  phase: ErrorPhase,
  errPath: string,
): { selector: PathSelector; nextPos: number } {
  if (raw[start] !== "[") {
    if (raw[start] === undefined || raw[start] === ".") {
      throw jqtError("INVALID_PATH", phase, errPath, `Expected a name after "..": "${raw}"`);
    }
    const { name, nextPos } = readUnquotedName(raw, start, phase, errPath);
    assertSafeKey(name, "validate", errPath);
    return { selector: { kind: "key", key: name }, nextPos };
  }
  // Reuse the bracket grammar by parsing the bracket alone as a path.
  let end = start + 1;
  if (raw[end] === '"') {
    end = readQuotedKey(raw, end, phase, errPath).nextPos;
  } else {
    while (end < raw.length && raw[end] !== "]") end += 1;
  }
  if (raw[end] !== "]") {
    throw jqtError("INVALID_PATH", phase, errPath, `Unclosed "[" in path: "${raw}"`);
  }
  const bracket = raw.slice(start, end + 1);
  const parsed = parsePath(bracket, { requireAt: false, phase, errorPath: errPath });
  const selector = parsed.segments[0];
  if (parsed.segments.length !== 1 || selector === undefined || selector.kind === "descendant") {
    throw jqtError("INVALID_PATH", phase, errPath, `Invalid segment after "..": "${raw}"`);
  }
  return { selector, nextPos: end + 1 };
}

/**
 * Walks `start` and everything nested in it in pre-order (input key order, ADR-0015 §3) and
 * collects what `selector` picks from each visited value. Each visited value costs one step.
 */
function selectDescendants(
  start: JsonValue,
  selector: PathSelector,
  budget: BudgetTracker,
  errPath: string,
): JsonValue[] {
  const out: JsonValue[] = [];
  const stack: JsonValue[] = [start];
  while (stack.length > 0) {
    const node = stack.pop() as JsonValue;
    budget.step(errPath);
    let children: JsonValue[];
    if (Array.isArray(node)) {
      children = node;
      if (selector.kind === "index" && selector.index < node.length) {
        out.push(node[selector.index] as JsonValue);
      }
    } else if (isPlainObject(node)) {
      children = Object.keys(node).map((k) => node[k] as JsonValue);
      if (selector.kind === "key" && hasOwn(node, selector.key)) {
        out.push(node[selector.key] as JsonValue);
      }
    } else {
      continue;
    }
    if (selector.kind === "wildcard") {
      for (const child of children) out.push(child);
    }
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i] as JsonValue);
    }
  }
  return out;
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
    if (seg.kind === "descendant") {
      // ADR-0015 §2: always an array; later segments apply to each match and flatten.
      const matches = selectDescendants(current, seg.selector, budget, errPath);
      return applyToEach(matches, segments.slice(i + 1), mode, budget, errPath);
    }
    // Wildcard flattens one level per wildcard (RFC 9535 nodelist semantics).
    if (!Array.isArray(current)) {
      if (mode === "lenient") {
        return MISSING;
      }
      throw jqtError("TYPE_ERROR", "eval", errPath, `Wildcard "[*]" requires an array value`);
    }
    return applyToEach(current, segments.slice(i + 1), mode, budget, errPath);
  }

  return current;
}

/** Applies `rest` to each item, dropping MISSING and flattening nested nodelists. */
function applyToEach(
  items: readonly JsonValue[],
  rest: readonly PathSegment[],
  mode: Mode,
  budget: BudgetTracker,
  errPath: string,
): JsonValue[] {
  const flatten = hasNodelist(rest);
  const results: JsonValue[] = [];
  for (const item of items) {
    budget.step(errPath);
    const resolved = evalSegments(item, rest, mode, budget, errPath);
    if (resolved === MISSING) {
      continue;
    }
    if (flatten && Array.isArray(resolved)) {
      for (const inner of resolved) {
        results.push(inner);
      }
    } else {
      results.push(resolved);
    }
  }
  return results;
}

function hasNodelist(segments: readonly PathSegment[]): boolean {
  return segments.some((s) => s.kind === "wildcard" || s.kind === "descendant");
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
