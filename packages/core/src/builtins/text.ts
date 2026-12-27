import { type CompiledRegex, compileRegex, compileRegexAtEval } from "../regex.js";
import { type JsonObject, MISSING, type RuntimeValue, toCodePoints } from "../values.js";
import { handleRuntimeError, requireArrayArg, requireNonNegInt, requireString } from "./args.js";
import type { BuiltinDef } from "./define.js";

/** Text functions (ADR-0016 §1). Lengths and positions count Unicode code points. */

function trimmer(name: string, trim: (s: string) => string): BuiltinDef {
  return {
    name,
    group: "string",
    params: { form: "scalar", kind: "string" },
    returns: { kind: "shape", shape: "string" },
    call: (arg, { mode, path }) => {
      const value = requireString(arg, name, path, mode);
      return value === null ? MISSING : trim(value);
    },
  };
}

function padder(name: string, atStart: boolean): BuiltinDef {
  return {
    name,
    group: "string",
    params: {
      form: "object",
      required: ["value", "length"],
      optional: ["fill"],
      kinds: { value: "string", length: "number", fill: "string" },
    },
    returns: { kind: "shape", shape: "string" },
    call: (arg, { mode, budget, path }) => {
      const obj = arg as JsonObject;
      const value = requireString(obj.value as RuntimeValue, `${name}.value`, path, mode);
      const length = requireNonNegInt(obj.length as RuntimeValue, `${name}.length`, path, mode);
      const fill =
        obj.fill === undefined ? " " : requireString(obj.fill, `${name}.fill`, path, mode);
      if (value === null || length === null || fill === null) return MISSING;
      if (fill === "") {
        return handleRuntimeError(mode, "TYPE_ERROR", path, `${name}.fill must not be empty`);
      }
      const missing = length - toCodePoints(value).length;
      if (missing <= 0) return value;
      // Charge before building, so a huge length hits the step budget, not memory (§5).
      budget.step(path, missing);
      const fillPoints = toCodePoints(fill);
      const padding: string[] = [];
      for (let i = 0; i < missing; i++) padding.push(fillPoints[i % fillPoints.length] as string);
      return atStart ? padding.join("") + value : value + padding.join("");
    },
  };
}

function affixTest(name: string, test: (value: string, search: string) => boolean): BuiltinDef {
  return {
    name,
    group: "string",
    params: {
      form: "object",
      required: ["value", "search"],
      optional: [],
      kinds: { value: "string", search: "string" },
    },
    returns: { kind: "shape", shape: "boolean" },
    call: (arg, { mode, path }) => {
      const obj = arg as JsonObject;
      const value = requireString(obj.value as RuntimeValue, `${name}.value`, path, mode);
      const search = requireString(obj.search as RuntimeValue, `${name}.search`, path, mode);
      if (value === null || search === null) return MISSING;
      return test(value, search);
    },
  };
}

const REPLACE: BuiltinDef = {
  name: "$replace",
  group: "string",
  params: {
    form: "object",
    required: ["value", "search", "replace"],
    optional: ["all", "regex"],
    kinds: {
      value: "string",
      search: "string",
      replace: "string",
      all: "boolean",
      regex: "boolean",
    },
  },
  returns: { kind: "shape", shape: "string" },
  // A literal pattern is checked when the query compiles, as for `~` (spec 02 §3).
  checkLiterals: (arg, path) => {
    if (arg.regex === true && typeof arg.search === "string") {
      compileRegex(arg.search, "validate", `${path}.search`);
    }
  },
  call: (arg, { mode, budget, path }) => {
    const obj = arg as JsonObject;
    const value = requireString(obj.value as RuntimeValue, "$replace.value", path, mode);
    const search = requireString(obj.search as RuntimeValue, "$replace.search", path, mode);
    const rep = requireString(obj.replace as RuntimeValue, "$replace.replace", path, mode);
    if (value === null || search === null || rep === null) return MISSING;
    for (const flag of ["all", "regex"]) {
      if (obj[flag] !== undefined && typeof obj[flag] !== "boolean") {
        return handleRuntimeError(mode, "TYPE_ERROR", path, `$replace.${flag} must be boolean`);
      }
    }
    const all = obj.all === true;
    if (obj.regex !== true) {
      return all ? value.replaceAll(search, () => rep) : value.replace(search, () => rep);
    }
    let regex: CompiledRegex;
    try {
      regex = compileRegexAtEval(search, path);
    } catch (err) {
      if (mode === "lenient") return MISSING;
      throw err;
    }
    budget.step(path);
    const matcher = regex.re2.matcher(value);
    return all ? matcher.replaceAll(rep) : matcher.replaceFirst(rep);
  },
};

export const TEXT_BUILTINS: readonly BuiltinDef[] = [
  REPLACE,
  {
    name: "$split",
    group: "string",
    params: {
      form: "object",
      required: ["value", "separator"],
      optional: [],
      kinds: { value: "string", separator: "string" },
    },
    returns: { kind: "shape", shape: ["string"] },
    call: (arg, { mode, budget, path }) => {
      const obj = arg as JsonObject;
      const value = requireString(obj.value as RuntimeValue, "$split.value", path, mode);
      const sep = requireString(obj.separator as RuntimeValue, "$split.separator", path, mode);
      if (value === null || sep === null) return MISSING;
      const parts = sep === "" ? toCodePoints(value) : value.split(sep);
      budget.step(path, parts.length);
      return parts;
    },
  },
  {
    name: "$join",
    group: "string",
    params: {
      form: "object",
      required: ["input"],
      optional: ["separator"],
      kinds: { input: "array", separator: "string" },
    },
    returns: { kind: "shape", shape: "string" },
    call: (arg, { mode, budget, path }) => {
      const obj = arg as JsonObject;
      const items = requireArrayArg(obj.input as RuntimeValue, "$join.input", path, mode);
      const sep =
        obj.separator === undefined
          ? ""
          : requireString(obj.separator, "$join.separator", path, mode);
      if (items === null || sep === null) return MISSING;
      budget.step(path, items.length);
      const parts: string[] = [];
      for (const item of items) {
        const s = requireString(item, "$join.input element", path, mode);
        if (s === null) return MISSING;
        parts.push(s);
      }
      return parts.join(sep);
    },
  },
  trimmer("$trim", (s) => s.trim()),
  trimmer("$trimStart", (s) => s.trimStart()),
  trimmer("$trimEnd", (s) => s.trimEnd()),
  padder("$padStart", true),
  padder("$padEnd", false),
  affixTest("$startsWith", (v, s) => v.startsWith(s)),
  affixTest("$endsWith", (v, s) => v.endsWith(s)),
];
