import { jqtError } from "../errors.js";
import {
  isPlainObject,
  type JsonArray,
  type JsonObject,
  MISSING,
  type Mode,
  type RuntimeValue,
  valueKind,
} from "../values.js";

/** Argument validation shared by every built-in function. */

export function handleRuntimeError(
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

export function requireObjectArg(arg: RuntimeValue, name: string, path: string): JsonObject {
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

export function requireArrayArg(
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

export function requireString(
  val: RuntimeValue,
  name: string,
  path: string,
  mode: Mode,
): string | null {
  if (typeof val !== "string") {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", path, `${name} requires a string, got ${valueKind(val)}`);
  }
  return val;
}

export function requireNumber(
  val: RuntimeValue,
  name: string,
  path: string,
  mode: Mode,
): number | null {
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

export function requireNonNegInt(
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

export function requireInt(
  val: RuntimeValue,
  name: string,
  path: string,
  mode: Mode,
): number | null {
  const n = requireNumber(val, name, path, mode);
  if (n === null) return null;
  if (!Number.isInteger(n)) {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", path, `${name} requires an integer`);
  }
  return n;
}

export function requireObject(
  val: RuntimeValue,
  name: string,
  path: string,
  mode: Mode,
): JsonObject | null {
  if (!isPlainObject(val)) {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", path, `${name} requires an object, got ${valueKind(val)}`);
  }
  return val;
}
