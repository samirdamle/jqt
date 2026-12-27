import { BudgetTracker } from "./budget.js";
import { validateAgainstSchema } from "./contracts.js";
import { jqtError } from "./errors.js";
import { callStatsFunction, STATS_FUNCTION_NAMES } from "./packs/stats.js";
import { evalSegments, type ParsedPath, setDestination } from "./path.js";
import { compileRegexAtEval, testRegex } from "./regex.js";
import { callBuiltin, invokeExtension } from "./stdlib.js";
import type {
  ClauseTrace,
  ComparisonEntryAst,
  CompiledQuery,
  ConditionalAst,
  EvalOptions,
  EvalResult,
  ExprAst,
  ProvenanceKind,
  QueryAst,
} from "./types.js";
import {
  assertSafeKey,
  compareCodePoints,
  deepClone,
  deepEqual,
  hasOwn,
  isPlainObject,
  type JsonArray,
  type JsonObject,
  type JsonValue,
  MISSING,
  type Mode,
  type RuntimeValue,
  validateJsonValue,
  valueKind,
} from "./values.js";

interface EvalCtx {
  readonly compiled: CompiledQuery;
  readonly root: JsonValue;
  readonly mode: Mode;
  readonly budget: BudgetTracker;
  readonly traces: ClauseTrace[] | undefined;
  /** Filled for the fields of the top-level transform object when tracing. */
  readonly provenance: Record<string, ProvenanceKind> | undefined;
}

/** Scope for one loop element; without `as` the element is only the current item (ADR-0014 §5). */
function bindElement(
  scope: Map<string, RuntimeValue>,
  as: string | undefined,
  item: RuntimeValue,
): Map<string, RuntimeValue> {
  if (as === undefined) return scope;
  const inner = new Map(scope);
  inner.set(as, item);
  return inner;
}

/**
 * `+` (ADR-0014 §2): every operand a number → sum (as `$add`); every operand a string → join
 * (as `$concat`); every operand an array → concatenation. Anything else is a TYPE_ERROR.
 */
function evalPlus(
  expr: Extract<ExprAst, { kind: "plus" }>,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
): RuntimeValue {
  const values = expr.items.map((item) => evalExpr(item, scope, current, ctx));
  const fail = (message: string): RuntimeValue => {
    if (ctx.mode === "lenient") return MISSING;
    throw jqtError("TYPE_ERROR", "eval", expr.errPath, message);
  };
  const kinds = values.map((v) =>
    v === MISSING ? "missing" : Array.isArray(v) ? "array" : v === null ? "null" : typeof v,
  );
  const first = kinds[0];
  if (kinds.some((k) => k !== first) || !["number", "string", "array"].includes(first as string)) {
    const shown = [...new Set(kinds)].join(", ");
    return fail(`"+" needs all numbers, all strings or all arrays, got ${shown}`);
  }
  if (first === "number") {
    let sum = 0;
    for (const v of values) sum += v as number;
    if (!Number.isFinite(sum)) {
      if (ctx.mode === "lenient") return MISSING;
      throw jqtError("INVALID_NUMBER", "eval", expr.errPath, '"+" overflow');
    }
    return sum === 0 ? 0 : sum;
  }
  if (first === "string") return (values as string[]).join("");
  const out: JsonArray = [];
  for (const v of values as JsonArray[]) {
    for (const el of v) out.push(el);
  }
  return out;
}

function resolveRef(
  parsed: ParsedPath,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
  errPath: string,
): RuntimeValue {
  ctx.budget.step(errPath);
  if (parsed.root === "root") {
    return evalSegments(ctx.root, parsed.segments, ctx.mode, ctx.budget, errPath);
  }
  if (parsed.segments.length === 0) {
    return current;
  }
  const first = parsed.segments[0];
  // A bare predicate path never resolves a binding (ADR-0011 §3).
  if (!parsed.bare && first?.kind === "key" && scope.has(first.key)) {
    const bound = scope.get(first.key) as RuntimeValue;
    return evalSegments(bound, parsed.segments.slice(1), ctx.mode, ctx.budget, errPath);
  }
  return evalSegments(current, parsed.segments, ctx.mode, ctx.budget, errPath);
}

function evalComparison(
  lhs: RuntimeValue,
  comp: ComparisonEntryAst,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
): boolean {
  ctx.budget.step(comp.errPath);
  const { op, errPath } = comp;

  if (comp.rhs.kind === "quantifier") {
    if (lhs === MISSING) return false;
    if (!Array.isArray(lhs)) {
      if (ctx.mode === "lenient") return false;
      throw jqtError(
        "TYPE_ERROR",
        "eval",
        errPath,
        `${op} requires an array, got ${valueKind(lhs)}`,
      );
    }
    if (lhs.length === 0) {
      return op !== "$some";
    }
    for (let i = 0; i < lhs.length; i++) {
      ctx.budget.step(errPath);
      const item = lhs[i] as JsonValue;
      const innerScope = bindElement(scope, comp.rhs.as, item);
      const matched = evalQuery(comp.rhs.where, innerScope, item, ctx);
      if (op === "$some" && matched) return true;
      if (op === "$every" && !matched) return false;
      if (op === "$none" && matched) return false;
    }
    return op !== "$some";
  }

  if (op === "$exists") {
    const expected = comp.rhs.kind === "literal" ? comp.rhs.value === true : false;
    return expected ? lhs !== MISSING : lhs === MISSING;
  }

  const rhsVal: RuntimeValue =
    comp.rhs.kind === "ref"
      ? resolveRef(comp.rhs.path, scope, current, ctx, errPath)
      : comp.rhs.value;

  if (lhs === MISSING || rhsVal === MISSING) {
    return false;
  }

  switch (op) {
    case "==":
      return deepEqual(lhs, rhsVal);
    case "!=":
      return !deepEqual(lhs, rhsVal);
    case "$gt":
    case "$gte":
    case "$lt":
    case "$lte": {
      if (lhs === null || rhsVal === null) {
        return false;
      }
      if (typeof lhs === "number" && typeof rhsVal === "number") {
        if (op === "$gt") return lhs > rhsVal;
        if (op === "$gte") return lhs >= rhsVal;
        if (op === "$lt") return lhs < rhsVal;
        return lhs <= rhsVal;
      }
      if (typeof lhs === "string" && typeof rhsVal === "string") {
        const cmp = compareCodePoints(lhs, rhsVal);
        if (op === "$gt") return cmp > 0;
        if (op === "$gte") return cmp >= 0;
        if (op === "$lt") return cmp < 0;
        return cmp <= 0;
      }
      if (ctx.mode === "lenient") return false;
      throw jqtError(
        "TYPE_ERROR",
        "eval",
        errPath,
        `Cannot compare ${valueKind(lhs)} and ${valueKind(rhsVal)} with ${op}`,
      );
    }
    case "~": {
      if (lhs === null) return false;
      if (typeof lhs !== "string") {
        if (ctx.mode === "lenient") return false;
        throw jqtError("TYPE_ERROR", "eval", errPath, `Regex operator "~" requires string LHS`);
      }
      if (typeof rhsVal !== "string") {
        if (ctx.mode === "lenient") return false;
        throw jqtError("TYPE_ERROR", "eval", errPath, `Regex operator "~" requires string pattern`);
      }
      try {
        const re =
          comp.rhs.kind === "literal" && comp.rhs.regex
            ? comp.rhs.regex
            : compileRegexAtEval(rhsVal, errPath);
        ctx.budget.step(errPath);
        return testRegex(re, lhs);
      } catch (err) {
        if (ctx.mode === "lenient") return false;
        throw err;
      }
    }
    case "$in": {
      if (!Array.isArray(rhsVal)) {
        if (ctx.mode === "lenient") return false;
        throw jqtError("TYPE_ERROR", "eval", errPath, "$in RHS must be an array");
      }
      return rhsVal.some((el) => deepEqual(lhs, el));
    }
    case "$contains": {
      if (lhs === null) return false;
      if (typeof lhs === "string") {
        if (typeof rhsVal !== "string") {
          if (ctx.mode === "lenient") return false;
          throw jqtError("TYPE_ERROR", "eval", errPath, "$contains on string requires string RHS");
        }
        return lhs.includes(rhsVal);
      }
      if (Array.isArray(lhs)) {
        return lhs.some((el) => deepEqual(el, rhsVal));
      }
      if (isPlainObject(lhs)) {
        if (typeof rhsVal !== "string") {
          if (ctx.mode === "lenient") return false;
          throw jqtError(
            "TYPE_ERROR",
            "eval",
            errPath,
            "$contains on object requires string key RHS",
          );
        }
        return hasOwn(lhs, rhsVal);
      }
      if (ctx.mode === "lenient") return false;
      throw jqtError("TYPE_ERROR", "eval", errPath, `$contains does not support ${valueKind(lhs)}`);
    }
    default:
      throw jqtError("INVALID_OPERATOR", "eval", errPath, `Unknown operator "${op}"`);
  }
}

function evalQuery(
  query: QueryAst,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
): boolean {
  ctx.budget.enterDepth(query.errPath);
  ctx.budget.step(query.errPath);
  try {
    switch (query.kind) {
      case "and":
        for (const item of query.items) {
          if (!evalQuery(item, scope, current, ctx)) return false;
        }
        return true;
      case "or":
        for (const item of query.items) {
          if (evalQuery(item, scope, current, ctx)) return true;
        }
        return false;
      case "not":
        return !evalQuery(query.item, scope, current, ctx);
      case "fields":
        for (const clause of query.clauses) {
          const lhs = resolveRef(clause.path, scope, current, ctx, clause.errPath);
          for (const comp of clause.comparisons) {
            const passed = evalComparison(lhs, comp, scope, current, ctx);
            if (ctx.traces) {
              ctx.traces.push({ path: clause.path.raw, op: comp.written, passed });
            }
            if (!passed) return false;
          }
        }
        return true;
    }
  } finally {
    ctx.budget.leaveDepth();
  }
}

function evalExpr(
  expr: ExprAst,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
): RuntimeValue {
  ctx.budget.enterDepth(expr.errPath);
  ctx.budget.step(expr.errPath);
  try {
    switch (expr.kind) {
      case "literal":
        return deepClone(expr.value, expr.errPath);
      case "ref":
        return resolveRef(expr.path, scope, current, ctx, expr.errPath);
      case "array": {
        const out: JsonArray = [];
        for (const item of expr.items) {
          const val = evalExpr(item, scope, current, ctx);
          if (val !== MISSING) {
            out.push(val);
          }
        }
        return out;
      }
      case "object":
        return evalObject(expr, scope, current, ctx);
      case "cond":
        return evalConditional(expr, scope, current, ctx);
      case "cases":
        for (const branch of expr.branches) {
          ctx.budget.step(branch.errPath);
          if (!branch.query || evalQuery(branch.query, scope, current, ctx)) {
            return evalBranch(branch, scope, current, ctx);
          }
        }
        return MISSING;
      case "map": {
        const input = evalExpr(expr.input, scope, current, ctx);
        if (!Array.isArray(input)) {
          if (ctx.mode === "lenient") return MISSING;
          throw jqtError("TYPE_ERROR", "eval", expr.errPath, "$map input must be an array");
        }
        const out: JsonArray = [];
        for (let i = 0; i < input.length; i++) {
          ctx.budget.step(expr.errPath);
          const item = input[i] as JsonValue;
          const innerScope = bindElement(scope, expr.as, item);
          const mapped = evalExpr(expr.value, innerScope, item, ctx);
          if (mapped !== MISSING) out.push(mapped);
        }
        return out;
      }
      case "filter": {
        const input = evalExpr(expr.input, scope, current, ctx);
        if (!Array.isArray(input)) {
          if (ctx.mode === "lenient") return MISSING;
          throw jqtError("TYPE_ERROR", "eval", expr.errPath, "$filter input must be an array");
        }
        const out: JsonArray = [];
        for (let i = 0; i < input.length; i++) {
          ctx.budget.step(expr.errPath);
          const item = input[i] as JsonValue;
          const innerScope = bindElement(scope, expr.as, item);
          if (evalQuery(expr.where, innerScope, item, ctx)) {
            out.push(deepClone(item, expr.errPath));
          }
        }
        return out;
      }
      case "reduce": {
        const input = evalExpr(expr.input, scope, current, ctx);
        if (!Array.isArray(input)) {
          if (ctx.mode === "lenient") return MISSING;
          throw jqtError("TYPE_ERROR", "eval", expr.errPath, "$reduce input must be an array");
        }
        let acc = evalExpr(expr.initial, scope, current, ctx);
        for (let i = 0; i < input.length; i++) {
          ctx.budget.step(expr.errPath);
          const item = input[i] as JsonValue;
          const innerScope = new Map(scope);
          if (expr.as !== undefined) innerScope.set(expr.as, item);
          innerScope.set(expr.acc, acc);
          acc = evalExpr(expr.value, innerScope, item, ctx);
        }
        return acc;
      }
      case "byCall": {
        const input = evalExpr(expr.input, scope, current, ctx);
        if (!Array.isArray(input)) {
          if (ctx.mode === "lenient") return MISSING;
          throw jqtError("TYPE_ERROR", "eval", expr.errPath, `${expr.name} input must be an array`);
        }
        return evalByCall(expr, input, scope, current, ctx);
      }
      case "find": {
        const input = evalExpr(expr.input, scope, current, ctx);
        if (!Array.isArray(input)) {
          if (ctx.mode === "lenient") return MISSING;
          throw jqtError("TYPE_ERROR", "eval", expr.errPath, "$find input must be an array");
        }
        for (let i = 0; i < input.length; i++) {
          ctx.budget.step(expr.errPath);
          const item = input[i] as JsonValue;
          const innerScope = bindElement(scope, expr.as, item);
          if (evalQuery(expr.where, innerScope, item, ctx)) {
            return deepClone(item, expr.errPath);
          }
        }
        return MISSING;
      }
      case "plus":
        return evalPlus(expr, scope, current, ctx);
      case "pipe": {
        // Each step sees the previous result as the current item (ADR-0014 §4).
        let value = evalExpr(expr.head, scope, current, ctx);
        for (const step of expr.steps) {
          if (value === MISSING) return MISSING;
          value = evalExpr(step, scope, value, ctx);
        }
        return value;
      }
      case "call": {
        if (expr.name === "$coalesce") {
          if (expr.arg.kind !== "array" || expr.arg.items.length === 0) {
            throw jqtError(
              "ARITY_ERROR",
              "eval",
              expr.errPath,
              "$coalesce requires a non-empty array",
            );
          }
          for (const item of expr.arg.items) {
            const val = evalExpr(item, scope, current, ctx);
            if (val !== MISSING && val !== null) return val;
          }
          return MISSING;
        }
        if (expr.name === "$object" && expr.arg.kind === "array") {
          const out: JsonObject = {};
          for (const pairExpr of expr.arg.items) {
            if (pairExpr.kind === "array" && pairExpr.items.length === 2) {
              const k = evalExpr(pairExpr.items[0] as ExprAst, scope, current, ctx);
              const v = evalExpr(pairExpr.items[1] as ExprAst, scope, current, ctx);
              if (typeof k !== "string") {
                if (ctx.mode === "lenient") return MISSING;
                throw jqtError("TYPE_ERROR", "eval", expr.errPath, "$object key must be a string");
              }
              assertSafeKey(k, "eval", `${expr.errPath}.${k}`);
              if (v !== MISSING) {
                Object.defineProperty(out, k, {
                  value: deepClone(v, `${expr.errPath}.${k}`),
                  enumerable: true,
                  writable: true,
                  configurable: true,
                });
              }
              continue;
            }
            const evaluatedPair = evalExpr(pairExpr, scope, current, ctx);
            if (!Array.isArray(evaluatedPair) || evaluatedPair.length !== 2) {
              if (ctx.mode === "lenient") return MISSING;
              throw jqtError(
                "TYPE_ERROR",
                "eval",
                expr.errPath,
                "$object expects [key, value] pairs",
              );
            }
            const k = evaluatedPair[0];
            if (typeof k !== "string") {
              if (ctx.mode === "lenient") return MISSING;
              throw jqtError("TYPE_ERROR", "eval", expr.errPath, "$object key must be a string");
            }
            assertSafeKey(k, "eval", `${expr.errPath}.${k}`);
            Object.defineProperty(out, k, {
              value: deepClone(evaluatedPair[1] as JsonValue, `${expr.errPath}.${k}`),
              enumerable: true,
              writable: true,
              configurable: true,
            });
          }
          return out;
        }
        const evaluatedArg = evalExpr(expr.arg, scope, current, ctx);
        const ext = ctx.compiled.extensions.get(expr.name);
        if (ext) {
          return invokeExtension(ext, evaluatedArg, expr.errPath);
        }
        if (ctx.compiled.packs.has("stats") && STATS_FUNCTION_NAMES.has(expr.name)) {
          return callStatsFunction(expr.name, evaluatedArg, ctx.mode, ctx.budget, expr.errPath);
        }
        return callBuiltin(expr.name, evaluatedArg, ctx.mode, ctx.budget, expr.errPath);
      }
    }
  } finally {
    ctx.budget.leaveDepth();
  }
}

/** The value of a conditional whose `?` matched, or that has none (ADR-0011 §1). */
function evalBranch(
  cond: ConditionalAst,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
): RuntimeValue {
  if (cond.thenExpr) return evalExpr(cond.thenExpr, scope, current, ctx);
  return current === MISSING ? MISSING : deepClone(current, cond.errPath);
}

function evalConditional(
  cond: ConditionalAst,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
): RuntimeValue {
  if (!cond.query || evalQuery(cond.query, scope, current, ctx)) {
    return evalBranch(cond, scope, current, ctx);
  }
  return cond.elseExpr ? evalExpr(cond.elseExpr, scope, current, ctx) : MISSING;
}

function defineField(out: JsonObject, key: string, value: JsonValue): void {
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
}

/** An object literal: `"..."` spread from the current item, then explicit fields (ADR-0012 §3). */
function evalObject(
  expr: Extract<ExprAst, { kind: "object" }>,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
): JsonObject {
  const out: JsonObject = {};
  const provenance = expr === ctx.compiled.transform ? ctx.provenance : undefined;
  const { spread } = expr;
  const spreadPath = `${expr.errPath}["..."]`;

  if (spread.kind === "all") {
    if (isPlainObject(current)) {
      const cloned = deepClone(current, spreadPath) as JsonObject;
      for (const k of Object.keys(cloned)) {
        defineField(out, k, cloned[k] as JsonValue);
        if (provenance) provenance[k] = "copy";
      }
    } else if (ctx.mode === "strict") {
      throw jqtError("TYPE_ERROR", "eval", spreadPath, '"...": true requires an object');
    }
  } else if (spread.kind === "pick") {
    for (const p of spread.paths) {
      const val = evalSegments(current, p.segments, ctx.mode, ctx.budget, spreadPath);
      if (val !== MISSING) {
        setDestination(out, p.segments, deepClone(val, spreadPath), spreadPath);
        const top = p.segments[0];
        if (provenance && top?.kind === "key") provenance[top.key] = "copy";
      }
    }
  } else if (spread.kind === "rename") {
    for (const m of spread.mappings) {
      const val = evalSegments(current, m.from.segments, ctx.mode, ctx.budget, spreadPath);
      if (val !== MISSING) {
        setDestination(out, m.to.segments, deepClone(val, spreadPath), spreadPath);
        const top = m.to.segments[0];
        if (provenance && top?.kind === "key") provenance[top.key] = "rename";
      }
    }
  }

  for (const entry of expr.entries) {
    assertSafeKey(entry.key, "eval", `${expr.errPath}.${entry.key}`);
    const val = evalExpr(entry.value, scope, current, ctx);
    if (val !== MISSING) {
      const existed = hasOwn(out, entry.key);
      defineField(out, entry.key, val);
      if (provenance) provenance[entry.key] = existed ? "override" : "explicit";
    }
  }
  return out;
}

function evalByCall(
  expr: Extract<ExprAst, { kind: "byCall" }>,
  items: JsonArray,
  scope: Map<string, RuntimeValue>,
  current: RuntimeValue,
  ctx: EvalCtx,
): RuntimeValue {
  const { name, as: asName, key: keyExpr, errPath } = expr;
  const { mode, budget } = ctx;

  if (name === "$groupBy") {
    const out: JsonObject = {};
    for (let i = 0; i < items.length; i++) {
      budget.step(errPath);
      const item = items[i] as JsonValue;
      const innerScope = bindElement(scope, asName, item);
      const k = evalExpr(keyExpr, innerScope, item, ctx);
      if (typeof k !== "string") {
        if (mode === "lenient") return MISSING;
        throw jqtError("TYPE_ERROR", "eval", errPath, "$groupBy key must be a string");
      }
      assertSafeKey(k, "eval", `${errPath}.${k}`);
      const bucket = hasOwn(out, k) ? (out[k] as JsonArray) : [];
      bucket.push(deepClone(item, errPath));
      if (!hasOwn(out, k)) {
        Object.defineProperty(out, k, {
          value: bucket,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    return out;
  }

  if (name === "$keyBy") {
    const out: JsonObject = {};
    for (let i = 0; i < items.length; i++) {
      budget.step(errPath);
      const item = items[i] as JsonValue;
      const innerScope = bindElement(scope, asName, item);
      const k = evalExpr(keyExpr, innerScope, item, ctx);
      if (typeof k !== "string") {
        if (mode === "lenient") return MISSING;
        throw jqtError("TYPE_ERROR", "eval", errPath, "$keyBy key must be a string");
      }
      assertSafeKey(k, "eval", `${errPath}.${k}`);
      Object.defineProperty(out, k, {
        value: deepClone(item, errPath),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }

  if (name === "$countBy") {
    const out: JsonObject = {};
    for (let i = 0; i < items.length; i++) {
      budget.step(errPath);
      const item = items[i] as JsonValue;
      const innerScope = bindElement(scope, asName, item);
      const k = evalExpr(keyExpr, innerScope, item, ctx);
      if (typeof k !== "string") {
        if (mode === "lenient") return MISSING;
        throw jqtError("TYPE_ERROR", "eval", errPath, "$countBy key must be a string");
      }
      assertSafeKey(k, "eval", `${errPath}.${k}`);
      const prev = hasOwn(out, k) ? (out[k] as number) : 0;
      Object.defineProperty(out, k, {
        value: prev + 1,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }

  if (name === "$uniqBy") {
    const seen: JsonValue[] = [];
    const out: JsonArray = [];
    for (let i = 0; i < items.length; i++) {
      budget.step(errPath);
      const item = items[i] as JsonValue;
      const innerScope = bindElement(scope, asName, item);
      const k = evalExpr(keyExpr, innerScope, item, ctx);
      if (k === MISSING) continue;
      if (!seen.some((sk) => deepEqual(sk, k))) {
        seen.push(k);
        out.push(deepClone(item, errPath));
      }
    }
    return out;
  }

  // $sortBy / $orderBy
  let dir: "asc" | "desc" = "asc";
  if (name === "$orderBy" && expr.direction) {
    const d = evalExpr(expr.direction, scope, current, ctx);
    if (d !== "asc" && d !== "desc") {
      throw jqtError("SCHEMA_ERROR", "eval", errPath, '$orderBy direction must be "asc" or "desc"');
    }
    dir = d;
  }
  const keyed: { item: JsonValue; key: RuntimeValue; index: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    budget.step(errPath);
    const item = items[i] as JsonValue;
    const innerScope = bindElement(scope, asName, item);
    keyed.push({ item, key: evalExpr(keyExpr, innerScope, item, ctx), index: i });
  }
  const rank = (v: RuntimeValue): number => {
    if (typeof v === "number") return 0;
    if (typeof v === "string") return 1;
    if (v === null) return 2;
    if (v === MISSING) return 3;
    return 4;
  };
  keyed.sort((a, b) => {
    let cmp: number;
    if (typeof a.key === "number" && typeof b.key === "number") {
      cmp = a.key === b.key ? 0 : a.key < b.key ? -1 : 1;
    } else if (typeof a.key === "string" && typeof b.key === "string") {
      cmp = compareCodePoints(a.key, b.key);
    } else if (mode === "strict") {
      throw jqtError("TYPE_ERROR", "eval", errPath, "Cannot sort mixed or unsupported key types");
    } else {
      cmp = rank(a.key) - rank(b.key);
    }
    if (cmp !== 0) return dir === "desc" ? -cmp : cmp;
    return a.index - b.index;
  });
  return keyed.map((entry) => deepClone(entry.item, errPath));
}

export function evaluate(
  compiled: CompiledQuery,
  doc: unknown,
  evalOptions: EvalOptions = {},
): EvalResult {
  if (!validateJsonValue(doc, "$")) {
    throw jqtError("INVALID_NUMBER", "eval", "$", "Input document must be valid finite JSON");
  }
  if (compiled.validateInput && compiled.inputSchema) {
    const res = validateAgainstSchema(doc, compiled.inputSchema, "$");
    if (!res.ok) {
      throw jqtError("CONTRACT_ERROR", "eval", res.path, res.message);
    }
  }
  const budget = new BudgetTracker(compiled.budgets);
  const traces = evalOptions.trace ? [] : undefined;
  const provenance = evalOptions.trace ? ({} as Record<string, ProvenanceKind>) : undefined;
  const ctx: EvalCtx = { compiled, root: doc, mode: compiled.mode, budget, traces, provenance };
  const noMatch = (): EvalResult => {
    const base = {
      kind: "noMatch" as const,
      telemetry: { steps: budget.steps, elapsedMs: budget.elapsedMs(), outputBytes: 0 },
    };
    return traces ? { ...base, trace: traces } : base;
  };

  // The document is a conditional over the root (ADR-0011 §2). "No result" at the top level is
  // the non-match sentinel: a failed `?` without `:`, or a branch that evaluates to MISSING.
  const scope = new Map<string, RuntimeValue>();
  const matched = compiled.query ? evalQuery(compiled.query, scope, doc, ctx) : true;
  let result: RuntimeValue;
  if (matched) {
    result = compiled.transform
      ? evalExpr(compiled.transform, scope, doc, ctx)
      : deepClone(doc, "$");
  } else if (compiled.fallback) {
    result = evalExpr(compiled.fallback, scope, doc, ctx);
  } else {
    return noMatch();
  }
  if (result === MISSING) {
    return noMatch();
  }
  const output: JsonValue = result;

  if (compiled.validateOutput && compiled.outputSchema) {
    const res = validateAgainstSchema(output, compiled.outputSchema, "$");
    if (!res.ok) {
      throw jqtError("CONTRACT_ERROR", "eval", res.path, res.message);
    }
  }

  const outputBytes = budget.checkOutputSize(output, "$");
  const base = {
    kind: "match" as const,
    output,
    telemetry: { steps: budget.steps, elapsedMs: budget.elapsedMs(), outputBytes },
  };
  return {
    ...base,
    ...(traces ? { trace: traces } : {}),
    ...(provenance && compiled.transform?.kind === "object" ? { provenance } : {}),
  };
}

export function evaluateMany(compiled: CompiledQuery, docs: readonly unknown[]): JsonValue[] {
  const results: JsonValue[] = [];
  for (const doc of docs) {
    const res = evaluate(compiled, doc);
    if (res.kind === "match") {
      results.push(res.output);
    }
  }
  return results;
}

export async function* evaluateStream(
  compiled: CompiledQuery,
  docs: AsyncIterable<unknown> | Iterable<unknown>,
): AsyncGenerator<JsonValue, void, undefined> {
  for await (const doc of docs) {
    const res = evaluate(compiled, doc);
    if (res.kind === "match") {
      yield res.output;
    }
  }
}

export function createJqtTransformStream(
  compiled: CompiledQuery,
): TransformStream<unknown, JsonValue> {
  return new TransformStream<unknown, JsonValue>({
    transform(chunk, controller) {
      const res = evaluate(compiled, chunk);
      if (res.kind === "match") {
        controller.enqueue(res.output);
      }
    },
  });
}
