import type { BudgetTracker } from "./budget.js";
import { jqtError } from "./errors.js";
import { evalSegments, parsePath, setDestination } from "./path.js";
import type { ExtensionDescriptor, ExtensionRegistry, OutputType } from "./types.js";
import {
  assertFiniteNumber,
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
  roundHalfAwayFromZero,
  toCodePoints,
  validateJsonValue,
  valueKind,
} from "./values.js";

export const CORE_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  "$literal",
  "$cases",
  "$coalesce",
  "$get",
  "$has",
  "$set",
  "$map",
  "$filter",
  "$reduce",
  "$concat",
  "$date",
  "$number",
  "$string",
  "$boolean",
  "$array",
  "$object",
  "$mask",
]);

export const STANDARD_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  "$uppercase",
  "$lowercase",
  "$substring",
  "$replace",
  "$add",
  "$subtract",
  "$multiply",
  "$divide",
  "$modulo",
  "$abs",
  "$round",
  "$sum",
  "$mean",
  "$min",
  "$max",
  "$groupBy",
  "$keyBy",
  "$uniq",
  "$uniqBy",
  "$sortBy",
  "$orderBy",
  "$flatten",
  "$chunk",
  "$compact",
  "$find",
  "$includes",
  "$pick",
  "$omit",
  "$merge",
  "$size",
  "$countBy",
]);

export const BUILTIN_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  ...CORE_FUNCTION_NAMES,
  ...STANDARD_FUNCTION_NAMES,
]);

const EXT_NAME_RE = /^\$ext\.[a-z][A-Za-z0-9_]*\.[a-z][A-Za-z0-9_]*$/;
const STRICT_NUMBER_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export function createExtensionRegistry(): ExtensionRegistry {
  const map = new Map<string, ExtensionDescriptor>();
  return {
    register(descriptor: ExtensionDescriptor): void {
      if (BUILTIN_FUNCTION_NAMES.has(descriptor.name)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          descriptor.name,
          `Extension cannot override built-in function "${descriptor.name}"`,
        );
      }
      if (!EXT_NAME_RE.test(descriptor.name)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          descriptor.name,
          `Extension name must match "$ext.<namespace>.<name>": "${descriptor.name}"`,
        );
      }
      map.set(descriptor.name, {
        ...descriptor,
        pure: descriptor.pure ?? true,
        deterministic: descriptor.deterministic ?? true,
      });
    },
    get(name: string): ExtensionDescriptor | undefined {
      return map.get(name);
    },
    has(name: string): boolean {
      return map.has(name);
    },
    list(): readonly ExtensionDescriptor[] {
      return Array.from(map.values());
    },
  };
}

function handleRuntimeError(
  mode: Mode,
  code: "TYPE_ERROR" | "INVALID_NUMBER" | "DIVISION_BY_ZERO",
  path: string,
  message: string,
): RuntimeValue {
  if (mode === "lenient") {
    return MISSING;
  }
  throw jqtError(code, "eval", path, message);
}

function requireObjectArg(arg: RuntimeValue, name: string, path: string): JsonObject {
  if (!isPlainObject(arg)) {
    throw jqtError(
      "ARITY_ERROR",
      "eval",
      path,
      `${name} requires a named-object argument, got ${valueKind(arg)}`,
    );
  }
  return arg;
}

function requireArrayArg(
  arg: RuntimeValue,
  name: string,
  path: string,
  mode: Mode,
): JsonArray | null {
  if (!Array.isArray(arg)) {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", path, `${name} requires an array, got ${valueKind(arg)}`);
  }
  return arg;
}

function requireString(val: RuntimeValue, name: string, path: string, mode: Mode): string | null {
  if (typeof val !== "string") {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", path, `${name} requires a string, got ${valueKind(val)}`);
  }
  return val;
}

function requireNumber(val: RuntimeValue, name: string, path: string, mode: Mode): number | null {
  if (typeof val !== "number") {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", path, `${name} requires a number, got ${valueKind(val)}`);
  }
  if (!Number.isFinite(val)) {
    if (mode === "lenient") return null;
    throw jqtError("INVALID_NUMBER", "eval", path, `${name} received non-finite number`);
  }
  return val;
}

function requireNonNegInt(
  val: RuntimeValue,
  name: string,
  path: string,
  mode: Mode,
): number | null {
  const n = requireNumber(val, name, path, mode);
  if (n === null) return null;
  if (!Number.isInteger(n) || n < 0) {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", path, `${name} requires a non-negative integer`);
  }
  return n;
}

function parseIsoDate(input: string, path: string, mode: Mode): RuntimeValue {
  const dateMatch = ISO_DATE_RE.exec(input);
  if (dateMatch) {
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    const dt = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
      return handleRuntimeError(mode, "TYPE_ERROR", path, `Invalid calendar date: "${input}"`);
    }
    return dt.toISOString();
  }
  const dtMatch = ISO_DATETIME_RE.exec(input);
  if (dtMatch) {
    const year = Number(dtMatch[1]);
    const month = Number(dtMatch[2]);
    const day = Number(dtMatch[3]);
    const hour = Number(dtMatch[4]);
    const min = Number(dtMatch[5]);
    const sec = Number(dtMatch[6]);
    const frac = dtMatch[7] ?? "0";
    const ms = Number(frac.padEnd(3, "0").slice(0, 3));
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day ||
      hour > 23 ||
      min > 59 ||
      sec > 59
    ) {
      return handleRuntimeError(mode, "TYPE_ERROR", path, `Invalid datetime: "${input}"`);
    }
    const tz = dtMatch[8] as string;
    if (tz !== "Z") {
      const tzH = Number(tz.slice(1, 3));
      const tzM = Number(tz.slice(4, 6));
      if (tzH > 23 || tzM > 59) {
        return handleRuntimeError(mode, "TYPE_ERROR", path, `Invalid timezone offset: "${tz}"`);
      }
    }
    const parsedMs = Date.parse(input);
    if (!Number.isFinite(parsedMs)) {
      return handleRuntimeError(mode, "TYPE_ERROR", path, `Invalid datetime: "${input}"`);
    }
    const out = new Date(parsedMs);
    out.setUTCMilliseconds(ms);
    return out.toISOString();
  }
  return handleRuntimeError(mode, "TYPE_ERROR", path, `Unsupported date format: "${input}"`);
}

function deepMergeObjects(base: JsonObject, patch: JsonObject, path: string): JsonObject {
  const result = deepClone(base, path) as JsonObject;
  for (const key of Object.keys(patch)) {
    assertSafeKey(key, "eval", `${path}.${key}`);
    const pv = patch[key];
    if (pv === undefined) continue;
    const bv = hasOwn(result, key) ? result[key] : undefined;
    const nextVal =
      isPlainObject(bv) && isPlainObject(pv)
        ? deepMergeObjects(bv, pv, `${path}.${key}`)
        : deepClone(pv, `${path}.${key}`);
    Object.defineProperty(result, key, {
      value: nextVal,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

function flattenArray(arr: JsonArray, depth: number): JsonArray {
  if (depth <= 0) return arr.map((item) => deepClone(item));
  const out: JsonArray = [];
  for (const item of arr) {
    if (Array.isArray(item)) {
      for (const inner of flattenArray(item, depth - 1)) {
        out.push(inner);
      }
    } else {
      out.push(deepClone(item));
    }
  }
  return out;
}

export function callBuiltin(
  name: string,
  evaluatedArg: RuntimeValue,
  mode: Mode,
  budget: BudgetTracker,
  errPath: string,
): RuntimeValue {
  switch (name) {
    case "$get": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      if (!hasOwn(obj, "input") || !hasOwn(obj, "path")) {
        throw jqtError("ARITY_ERROR", "eval", errPath, '$get requires "input" and "path"');
      }
      const pathStr = requireString(obj.path as RuntimeValue, name, errPath, mode);
      if (pathStr === null) return MISSING;
      const parsed = parsePath(pathStr, { requireAt: false, phase: "eval", errorPath: errPath });
      const res = evalSegments(obj.input as RuntimeValue, parsed.segments, mode, budget, errPath);
      if (res === MISSING && hasOwn(obj, "default")) {
        return obj.default as RuntimeValue;
      }
      return res;
    }

    case "$has": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      if (!hasOwn(obj, "input") || !hasOwn(obj, "path")) {
        throw jqtError("ARITY_ERROR", "eval", errPath, '$has requires "input" and "path"');
      }
      const pathStr = requireString(obj.path as RuntimeValue, name, errPath, mode);
      if (pathStr === null) return false;
      const parsed = parsePath(pathStr, { requireAt: false, phase: "eval", errorPath: errPath });
      return (
        evalSegments(obj.input as RuntimeValue, parsed.segments, mode, budget, errPath) !== MISSING
      );
    }

    case "$set": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      if (!hasOwn(obj, "input") || !hasOwn(obj, "path")) {
        throw jqtError(
          "ARITY_ERROR",
          "eval",
          errPath,
          '$set requires "input", "path", and "value"',
        );
      }
      const inputVal = obj.input as RuntimeValue;
      if (!isPlainObject(inputVal)) {
        return handleRuntimeError(mode, "TYPE_ERROR", errPath, "$set input must be an object");
      }
      const pathStr = requireString(obj.path as RuntimeValue, name, errPath, mode);
      if (pathStr === null) return MISSING;
      const parsed = parsePath(pathStr, {
        requireAt: false,
        destinationOnly: true,
        phase: "eval",
        errorPath: errPath,
      });
      const copy = deepClone(inputVal, errPath) as JsonObject;
      if (!hasOwn(obj, "value")) {
        return copy;
      }
      setDestination(copy, parsed.segments, deepClone(obj.value as JsonValue, errPath), errPath);
      return copy;
    }

    case "$concat": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length === 0) {
        throw jqtError("ARITY_ERROR", "eval", errPath, "$concat requires at least 1 argument");
      }
      let out = "";
      for (const item of arr) {
        const s = requireString(item, name, errPath, mode);
        if (s === null) return MISSING;
        out += s;
      }
      return out;
    }

    case "$date": {
      if (typeof evaluatedArg === "string") {
        return parseIsoDate(evaluatedArg, errPath, mode);
      }
      if (typeof evaluatedArg === "number") {
        if (!Number.isFinite(evaluatedArg)) {
          return handleRuntimeError(
            mode,
            "INVALID_NUMBER",
            errPath,
            "$date received non-finite number",
          );
        }
        const dt = new Date(evaluatedArg);
        if (!Number.isFinite(dt.getTime())) {
          return handleRuntimeError(mode, "TYPE_ERROR", errPath, "$date epoch ms out of range");
        }
        return dt.toISOString();
      }
      return handleRuntimeError(
        mode,
        "TYPE_ERROR",
        errPath,
        `$date requires string or number, got ${valueKind(evaluatedArg)}`,
      );
    }

    case "$number": {
      if (typeof evaluatedArg === "number") {
        if (!Number.isFinite(evaluatedArg)) {
          return handleRuntimeError(mode, "INVALID_NUMBER", errPath, "Non-finite number");
        }
        return evaluatedArg === 0 ? 0 : evaluatedArg;
      }
      if (typeof evaluatedArg === "boolean") {
        return evaluatedArg ? 1 : 0;
      }
      if (typeof evaluatedArg === "string") {
        const trimmed = evaluatedArg.trim();
        if (!STRICT_NUMBER_RE.test(trimmed)) {
          return handleRuntimeError(
            mode,
            "TYPE_ERROR",
            errPath,
            `Invalid numeric string: "${evaluatedArg}"`,
          );
        }
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed)) {
          return handleRuntimeError(
            mode,
            "INVALID_NUMBER",
            errPath,
            `Numeric overflow: "${evaluatedArg}"`,
          );
        }
        return parsed === 0 ? 0 : parsed;
      }
      return handleRuntimeError(
        mode,
        "TYPE_ERROR",
        errPath,
        `Cannot convert ${valueKind(evaluatedArg)} to number`,
      );
    }

    case "$string": {
      if (evaluatedArg === MISSING) {
        return handleRuntimeError(mode, "TYPE_ERROR", errPath, "$string cannot convert MISSING");
      }
      if (typeof evaluatedArg === "string") return evaluatedArg;
      if (typeof evaluatedArg === "number") {
        return evaluatedArg === 0 ? "0" : String(assertFiniteNumber(evaluatedArg, errPath));
      }
      if (typeof evaluatedArg === "boolean") return evaluatedArg ? "true" : "false";
      if (evaluatedArg === null) return "null";
      return JSON.stringify(evaluatedArg);
    }

    case "$boolean": {
      if (evaluatedArg === MISSING) {
        return handleRuntimeError(mode, "TYPE_ERROR", errPath, "$boolean cannot convert MISSING");
      }
      if (typeof evaluatedArg === "boolean") return evaluatedArg;
      if (typeof evaluatedArg === "number") return evaluatedArg !== 0;
      if (typeof evaluatedArg === "string") return evaluatedArg.length > 0;
      if (evaluatedArg === null) return false;
      return true;
    }

    case "$array": {
      if (evaluatedArg === MISSING) return [];
      if (Array.isArray(evaluatedArg)) return deepClone(evaluatedArg, errPath);
      return [deepClone(evaluatedArg, errPath)];
    }

    case "$object": {
      const pairs = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (pairs === null) return MISSING;
      const out: JsonObject = {};
      for (const pair of pairs) {
        if (!Array.isArray(pair) || pair.length !== 2) {
          return handleRuntimeError(
            mode,
            "TYPE_ERROR",
            errPath,
            "$object expects [key, value] pairs",
          );
        }
        const key = requireString(pair[0] as RuntimeValue, name, errPath, mode);
        if (key === null) return MISSING;
        assertSafeKey(key, "eval", `${errPath}.${key}`);
        Object.defineProperty(out, key, {
          value: deepClone(pair[1] as JsonValue, `${errPath}.${key}`),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }

    case "$mask": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      const val = requireString(obj.value as RuntimeValue, name, errPath, mode);
      if (val === null) return MISSING;
      const keepStart = requireNonNegInt(
        obj.keepStart as RuntimeValue,
        "$mask.keepStart",
        errPath,
        mode,
      );
      if (keepStart === null) return MISSING;
      const keepEnd = requireNonNegInt(obj.keepEnd as RuntimeValue, "$mask.keepEnd", errPath, mode);
      if (keepEnd === null) return MISSING;
      const mask = hasOwn(obj, "mask")
        ? requireString(obj.mask as RuntimeValue, "$mask.mask", errPath, mode)
        : "***";
      if (mask === null) return MISSING;
      const cps = toCodePoints(val);
      if (cps.length <= keepStart + keepEnd) return mask;
      const prefix = cps.slice(0, keepStart).join("");
      const suffix = keepEnd === 0 ? "" : cps.slice(cps.length - keepEnd).join("");
      return prefix + mask + suffix;
    }

    case "$uppercase": {
      const s = requireString(evaluatedArg, name, errPath, mode);
      return s === null ? MISSING : s.toUpperCase();
    }

    case "$lowercase": {
      const s = requireString(evaluatedArg, name, errPath, mode);
      return s === null ? MISSING : s.toLowerCase();
    }

    case "$substring": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      const val = requireString(obj.value as RuntimeValue, name, errPath, mode);
      if (val === null) return MISSING;
      const start = requireNonNegInt(obj.start as RuntimeValue, "$substring.start", errPath, mode);
      if (start === null) return MISSING;
      const cps = toCodePoints(val);
      const end = hasOwn(obj, "end")
        ? requireNonNegInt(obj.end as RuntimeValue, "$substring.end", errPath, mode)
        : cps.length;
      if (end === null) return MISSING;
      return cps.slice(start, Math.min(end, cps.length)).join("");
    }

    case "$replace": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      const val = requireString(obj.value as RuntimeValue, name, errPath, mode);
      if (val === null) return MISSING;
      const search = requireString(obj.search as RuntimeValue, "$replace.search", errPath, mode);
      if (search === null) return MISSING;
      const rep = requireString(obj.replace as RuntimeValue, "$replace.replace", errPath, mode);
      if (rep === null) return MISSING;
      if (hasOwn(obj, "all") && typeof obj.all !== "boolean") {
        return handleRuntimeError(mode, "TYPE_ERROR", errPath, "$replace.all must be boolean");
      }
      const all = obj.all === true;
      return all ? val.replaceAll(search, () => rep) : val.replace(search, () => rep);
    }

    case "$add": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length < 2) {
        throw jqtError("ARITY_ERROR", "eval", errPath, "$add requires at least 2 numbers");
      }
      let acc = 0;
      for (const el of arr) {
        const n = requireNumber(el, name, errPath, mode);
        if (n === null) return MISSING;
        acc += n;
        if (!Number.isFinite(acc)) {
          return handleRuntimeError(mode, "INVALID_NUMBER", errPath, "$add overflow");
        }
      }
      return acc === 0 ? 0 : acc;
    }

    case "$subtract": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length !== 2) {
        throw jqtError("ARITY_ERROR", "eval", errPath, "$subtract requires exactly 2 numbers");
      }
      const a = requireNumber(arr[0] as RuntimeValue, name, errPath, mode);
      const b = requireNumber(arr[1] as RuntimeValue, name, errPath, mode);
      if (a === null || b === null) return MISSING;
      const res = a - b;
      return Number.isFinite(res)
        ? res === 0
          ? 0
          : res
        : handleRuntimeError(mode, "INVALID_NUMBER", errPath, "$subtract overflow");
    }

    case "$multiply": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length < 2) {
        throw jqtError("ARITY_ERROR", "eval", errPath, "$multiply requires at least 2 numbers");
      }
      let acc = 1;
      for (const el of arr) {
        const n = requireNumber(el, name, errPath, mode);
        if (n === null) return MISSING;
        acc *= n;
        if (!Number.isFinite(acc)) {
          return handleRuntimeError(mode, "INVALID_NUMBER", errPath, "$multiply overflow");
        }
      }
      return acc === 0 ? 0 : acc;
    }

    case "$divide": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length !== 2) {
        throw jqtError("ARITY_ERROR", "eval", errPath, "$divide requires exactly 2 numbers");
      }
      const a = requireNumber(arr[0] as RuntimeValue, name, errPath, mode);
      const b = requireNumber(arr[1] as RuntimeValue, name, errPath, mode);
      if (a === null || b === null) return MISSING;
      if (b === 0) {
        return handleRuntimeError(mode, "DIVISION_BY_ZERO", errPath, "Division by zero");
      }
      const res = a / b;
      return Number.isFinite(res)
        ? res === 0
          ? 0
          : res
        : handleRuntimeError(mode, "INVALID_NUMBER", errPath, "$divide overflow");
    }

    case "$modulo": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length !== 2) {
        throw jqtError("ARITY_ERROR", "eval", errPath, "$modulo requires exactly 2 numbers");
      }
      const a = requireNumber(arr[0] as RuntimeValue, name, errPath, mode);
      const b = requireNumber(arr[1] as RuntimeValue, name, errPath, mode);
      if (a === null || b === null) return MISSING;
      if (b === 0) {
        return handleRuntimeError(mode, "DIVISION_BY_ZERO", errPath, "Modulo by zero");
      }
      const res = a % b;
      return Number.isFinite(res)
        ? res === 0
          ? 0
          : res
        : handleRuntimeError(mode, "INVALID_NUMBER", errPath, "$modulo overflow");
    }

    case "$abs": {
      const n = requireNumber(evaluatedArg, name, errPath, mode);
      return n === null ? MISSING : n === 0 ? 0 : Math.abs(n);
    }

    case "$round": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      const val = requireNumber(obj.value as RuntimeValue, "$round.value", errPath, mode);
      if (val === null) return MISSING;
      const precision = hasOwn(obj, "precision")
        ? requireNonNegInt(obj.precision as RuntimeValue, "$round.precision", errPath, mode)
        : 0;
      if (precision === null) return MISSING;
      const res = roundHalfAwayFromZero(val, precision);
      return Number.isFinite(res)
        ? res
        : handleRuntimeError(mode, "INVALID_NUMBER", errPath, "$round overflow");
    }

    case "$sum": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      let acc = 0;
      for (const el of arr) {
        const n = requireNumber(el, name, errPath, mode);
        if (n === null) return MISSING;
        acc += n;
        if (!Number.isFinite(acc)) {
          return handleRuntimeError(mode, "INVALID_NUMBER", errPath, "$sum overflow");
        }
      }
      return acc === 0 ? 0 : acc;
    }

    case "$mean": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length === 0) return MISSING;
      let acc = 0;
      for (const el of arr) {
        const n = requireNumber(el, name, errPath, mode);
        if (n === null) return MISSING;
        acc += n;
        if (!Number.isFinite(acc)) {
          return handleRuntimeError(mode, "INVALID_NUMBER", errPath, "$mean overflow");
        }
      }
      return acc / arr.length;
    }

    case "$min":
    case "$max": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length === 0) return MISSING;
      const first = arr[0] as JsonValue;
      if (typeof first !== "number" && typeof first !== "string") {
        return handleRuntimeError(
          mode,
          "TYPE_ERROR",
          errPath,
          `${name} requires numbers or strings`,
        );
      }
      let best: number | string = first;
      for (let i = 1; i < arr.length; i++) {
        const el = arr[i] as JsonValue;
        if (typeof el !== typeof first) {
          return handleRuntimeError(
            mode,
            "TYPE_ERROR",
            errPath,
            `${name} requires homogeneous types`,
          );
        }
        const cmp =
          typeof el === "number"
            ? el < (best as number)
              ? -1
              : el > (best as number)
                ? 1
                : 0
            : compareCodePoints(el as string, best as string);
        if ((name === "$min" && cmp < 0) || (name === "$max" && cmp > 0)) {
          best = el as number | string;
        }
      }
      return best === 0 ? 0 : best;
    }

    case "$uniq": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      const out: JsonArray = [];
      for (const el of arr) {
        if (!out.some((existing) => deepEqual(existing, el))) {
          out.push(deepClone(el, errPath));
        }
      }
      return out;
    }

    case "$flatten": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      const arr = requireArrayArg(obj.input as RuntimeValue, name, errPath, mode);
      if (arr === null) return MISSING;
      const depth = hasOwn(obj, "depth")
        ? requireNonNegInt(obj.depth as RuntimeValue, "$flatten.depth", errPath, mode)
        : 1;
      if (depth === null) return MISSING;
      return flattenArray(arr, depth);
    }

    case "$chunk": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      const arr = requireArrayArg(obj.input as RuntimeValue, name, errPath, mode);
      if (arr === null) return MISSING;
      const size = requireNumber(obj.size as RuntimeValue, "$chunk.size", errPath, mode);
      if (size === null) return MISSING;
      if (!Number.isInteger(size) || size <= 0) {
        return handleRuntimeError(
          mode,
          "TYPE_ERROR",
          errPath,
          "$chunk size must be a positive integer",
        );
      }
      const out: JsonArray = [];
      for (let i = 0; i < arr.length; i += size) {
        out.push(arr.slice(i, i + size).map((item) => deepClone(item, errPath)));
      }
      return out;
    }

    case "$compact": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      return arr.filter((el) => el !== null).map((el) => deepClone(el, errPath));
    }

    case "$includes": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      if (!hasOwn(obj, "input") || !hasOwn(obj, "value")) {
        throw jqtError("ARITY_ERROR", "eval", errPath, '$includes requires "input" and "value"');
      }
      const input = obj.input as RuntimeValue;
      const val = obj.value as RuntimeValue;
      if (Array.isArray(input)) {
        return val !== MISSING && input.some((el) => deepEqual(el, val));
      }
      if (typeof input === "string") {
        const sub = requireString(val, "$includes.value", errPath, mode);
        return sub === null ? MISSING : input.includes(sub);
      }
      return handleRuntimeError(
        mode,
        "TYPE_ERROR",
        errPath,
        "$includes requires array or string input",
      );
    }

    case "$pick": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      if (!isPlainObject(obj.input)) {
        return handleRuntimeError(mode, "TYPE_ERROR", errPath, "$pick input must be an object");
      }
      const keys = requireArrayArg(obj.keys as RuntimeValue, "$pick.keys", errPath, mode);
      if (keys === null) return MISSING;
      const out: JsonObject = {};
      for (const k of keys) {
        const ks = requireString(k, "$pick.keys", errPath, mode);
        if (ks === null) return MISSING;
        assertSafeKey(ks, "eval", `${errPath}.${ks}`);
        if (hasOwn(obj.input, ks)) {
          Object.defineProperty(out, ks, {
            value: deepClone(obj.input[ks] as JsonValue, `${errPath}.${ks}`),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      return out;
    }

    case "$omit": {
      const obj = requireObjectArg(evaluatedArg, name, errPath);
      if (!isPlainObject(obj.input)) {
        return handleRuntimeError(mode, "TYPE_ERROR", errPath, "$omit input must be an object");
      }
      const keys = requireArrayArg(obj.keys as RuntimeValue, "$omit.keys", errPath, mode);
      if (keys === null) return MISSING;
      const drop = new Set<string>();
      for (const k of keys) {
        const ks = requireString(k, "$omit.keys", errPath, mode);
        if (ks === null) return MISSING;
        assertSafeKey(ks, "eval", `${errPath}.${ks}`);
        drop.add(ks);
      }
      const out: JsonObject = {};
      for (const key of Object.keys(obj.input)) {
        assertSafeKey(key, "eval", `${errPath}.${key}`);
        if (!drop.has(key)) {
          Object.defineProperty(out, key, {
            value: deepClone(obj.input[key] as JsonValue, `${errPath}.${key}`),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      return out;
    }

    case "$merge": {
      const arr = requireArrayArg(evaluatedArg, name, errPath, mode);
      if (arr === null) return MISSING;
      if (arr.length === 0) {
        throw jqtError("ARITY_ERROR", "eval", errPath, "$merge requires at least 1 object");
      }
      let acc: JsonObject = {};
      for (const item of arr) {
        if (!isPlainObject(item)) {
          return handleRuntimeError(mode, "TYPE_ERROR", errPath, "$merge items must be objects");
        }
        acc = deepMergeObjects(acc, item, errPath);
      }
      return acc;
    }

    case "$size": {
      if (Array.isArray(evaluatedArg)) return evaluatedArg.length;
      if (isPlainObject(evaluatedArg)) return Object.keys(evaluatedArg).length;
      if (typeof evaluatedArg === "string") return toCodePoints(evaluatedArg).length;
      return handleRuntimeError(
        mode,
        "TYPE_ERROR",
        errPath,
        `$size requires array, object, or string, got ${valueKind(evaluatedArg)}`,
      );
    }

    default:
      throw jqtError("UNKNOWN_FUNCTION", "eval", errPath, `Unknown function "${name}"`);
  }
}

export function matchesOutputType(value: JsonValue, outputType: OutputType): boolean {
  if (outputType === "any") return true;
  if (outputType === "null") return value === null;
  if (outputType === "array") return Array.isArray(value);
  if (outputType === "object") return isPlainObject(value);
  return typeof value === outputType;
}

export function invokeExtension(
  ext: ExtensionDescriptor,
  arg: RuntimeValue,
  errPath: string,
): JsonValue {
  let raw: unknown;
  try {
    raw = ext.handler(arg);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw jqtError(
      "EXTENSION_ERROR",
      "eval",
      errPath,
      `Extension "${ext.name}" threw an error: ${detail}`,
    );
  }
  if (!validateJsonValue(raw, errPath)) {
    throw jqtError(
      "EXTENSION_ERROR",
      "eval",
      errPath,
      `Extension "${ext.name}" returned a non-JSON value`,
    );
  }
  if (!matchesOutputType(raw, ext.outputType)) {
    throw jqtError(
      "EXTENSION_ERROR",
      "eval",
      errPath,
      `Extension "${ext.name}" returned ${valueKind(raw)}, expected ${ext.outputType}`,
    );
  }
  return deepClone(raw, errPath);
}
