import {
  deepClone,
  type JsonObject,
  type JsonValue,
  MISSING,
  type RuntimeValue,
} from "../values.js";
import { requireArrayArg, requireInt, requireObject } from "./args.js";
import type { BuiltinDef } from "./define.js";

/** Object and array functions (ADR-0016 §4). Objects are read in input key order. */

function objectReader(
  name: string,
  shape: BuiltinDef["returns"],
  read: (obj: JsonObject, key: string) => JsonValue,
): BuiltinDef {
  return {
    name,
    group: "object",
    params: { form: "scalar", kind: "object" },
    returns: shape,
    call: (arg, { mode, budget, path }) => {
      const obj = requireObject(arg, name, path, mode);
      if (obj === null) return MISSING;
      const keys = Object.keys(obj);
      budget.step(path, keys.length);
      return keys.map((key) => read(obj, key));
    },
  };
}

/** Resolves a possibly negative index against `length`, clamped to `[0, length]`. */
function clampIndex(index: number, length: number): number {
  const resolved = index < 0 ? length + index : index;
  return Math.min(Math.max(resolved, 0), length);
}

export const COLLECTION_BUILTINS: readonly BuiltinDef[] = [
  objectReader("$keys", { kind: "shape", shape: ["string"] }, (_obj, key) => key),
  objectReader("$values", { kind: "shape", shape: ["any"] }, (obj, key) =>
    deepClone(obj[key] as JsonValue),
  ),
  objectReader("$entries", { kind: "shape", shape: [["any"]] }, (obj, key) => [
    key,
    deepClone(obj[key] as JsonValue),
  ]),
  {
    name: "$reverse",
    group: "collection",
    params: { form: "scalar", kind: "array" },
    returns: { kind: "inputArray" },
    call: (arg, { mode, budget, path }) => {
      const items = requireArrayArg(arg, "$reverse", path, mode);
      if (items === null) return MISSING;
      budget.step(path, items.length);
      return items.map((_, i) => deepClone(items[items.length - 1 - i] as JsonValue));
    },
  },
  {
    name: "$slice",
    group: "collection",
    params: {
      form: "object",
      required: ["input", "start"],
      optional: ["end"],
      kinds: { input: "array", start: "number", end: "number" },
    },
    returns: { kind: "inputArray", field: "input" },
    call: (arg, { mode, budget, path }) => {
      const obj = arg as JsonObject;
      const items = requireArrayArg(obj.input as RuntimeValue, "$slice.input", path, mode);
      const start = requireInt(obj.start as RuntimeValue, "$slice.start", path, mode);
      const end =
        obj.end === undefined ? items?.length : requireInt(obj.end, "$slice.end", path, mode);
      if (items === null || start === null || end === null || end === undefined) return MISSING;
      const from = clampIndex(start, items.length);
      const to = Math.max(from, clampIndex(end, items.length));
      budget.step(path, to - from);
      return items.slice(from, to).map((item) => deepClone(item));
    },
  },
  {
    name: "$last",
    group: "collection",
    params: { form: "scalar", kind: "array" },
    returns: { kind: "inputElement" },
    call: (arg, { mode, path }) => {
      const items = requireArrayArg(arg, "$last", path, mode);
      if (items === null || items.length === 0) return MISSING;
      return deepClone(items[items.length - 1] as JsonValue);
    },
  },
];
