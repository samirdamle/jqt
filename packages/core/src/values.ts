import { jqtError } from "./errors.js";

export const MISSING: unique symbol = Symbol("jqt.MISSING");

export type JsonPrimitive = null | boolean | number | string;
export type JsonValue = JsonPrimitive | JsonArray | JsonObject;
export interface JsonArray extends Array<JsonValue> {}
export interface JsonObject {
  [key: string]: JsonValue;
}

export type RuntimeValue = typeof MISSING | JsonValue;
export type Mode = "strict" | "lenient";

export interface Budgets {
  readonly maxDepth: number;
  readonly maxSteps: number;
  readonly maxTimeoutMs: number;
  readonly maxOutputBytes: number;
}

export const DEFAULT_BUDGETS: Budgets = Object.freeze({
  maxDepth: 64,
  maxSteps: 100_000,
  maxTimeoutMs: 100,
  maxOutputBytes: 10_485_760,
});

export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function assertSafeKey(key: string, phase: "validate" | "eval", path: string): void {
  if (FORBIDDEN_KEYS.has(key)) {
    throw jqtError("FORBIDDEN_KEY", phase, path, `Forbidden key "${key}"`);
  }
}

export function hasOwn(obj: object, key: string): boolean {
  return Object.hasOwn(obj, key);
}

export function isPlainObject(value: unknown): value is JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function assertFiniteNumber(value: number, path: string): number {
  if (!Number.isFinite(value)) {
    throw jqtError("INVALID_NUMBER", "eval", path, `Non-finite number is not allowed: ${value}`);
  }
  return value === 0 ? 0 : value;
}

export function deepClone(value: JsonValue, path = "$"): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return assertFiniteNumber(value, path);
  }
  if (Array.isArray(value)) {
    return value.map((item, i) => deepClone(item, `${path}[${i}]`));
  }
  const out: JsonObject = {};
  for (const key of Object.keys(value)) {
    assertSafeKey(key, "eval", `${path}.${key}`);
    const prop = value[key];
    if (prop !== undefined) {
      Object.defineProperty(out, key, {
        value: deepClone(prop, `${path}.${key}`),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

export function deepEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      const av = a[i];
      const bv = b[i];
      if (av === undefined || bv === undefined || !deepEqual(av, bv)) {
        return false;
      }
    }
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) {
      return false;
    }
    for (const key of aKeys) {
      if (!hasOwn(b, key)) {
        return false;
      }
      const av = a[key];
      const bv = b[key];
      if (av === undefined || bv === undefined || !deepEqual(av, bv)) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function validateJsonValue(value: unknown, path: string): value is JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!validateJsonValue(value[i], `${path}[${i}]`)) {
        return false;
      }
    }
    return true;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (!validateJsonValue(value[key], `${path}.${key}`)) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i) as number;
    const cb = b.codePointAt(j) as number;
    if (ca !== cb) {
      return ca < cb ? -1 : 1;
    }
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

export function toCodePoints(str: string): string[] {
  return Array.from(str);
}

export function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

export function valueKind(value: RuntimeValue): string {
  if (value === MISSING) return "MISSING";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function roundHalfAwayFromZero(value: number, precision: number): number {
  const factor = 10 ** precision;
  if (!Number.isFinite(factor)) {
    return value;
  }
  const scaled = value * factor;
  if (!Number.isFinite(scaled)) {
    return scaled;
  }
  // Offset by minimal epsilon only for exact half binary-float representation safety.
  const rounded =
    scaled >= 0 ? Math.floor(scaled + 0.5 + 1e-12) : -Math.floor(-scaled + 0.5 + 1e-12);
  const result = rounded / factor;
  return result === 0 ? 0 : result;
}
