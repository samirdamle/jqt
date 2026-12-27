import { type ArgKind, type BuiltinDef, DEFINED_BUILTINS } from "./builtins/index.js";
import { jqtError } from "./errors.js";
import type { PathSegment } from "./path.js";
import {
  descendShape,
  flattenNodelist,
  inferOutput,
  type JqtShape,
  type ShapeEnum,
  type ShapeObject,
  type ShapePrimitive,
  type ShapeScalar,
  shapeToJsonSchema,
} from "./shapes.js";
import type {
  CompiledQuery,
  ConditionalAst,
  ContractSchema,
  Diagnostic,
  ExprAst,
  QueryAst,
} from "./types.js";
import {
  assertSafeKey,
  deepEqual,
  hasOwn,
  isPlainObject,
  type JsonObject,
  type JsonPrimitive,
  type JsonValue,
} from "./values.js";

const SUPPORTED_SCHEMA_KEYS = new Set([
  "$schema",
  "$id",
  "title",
  "description",
  "type",
  "enum",
  "items",
  "properties",
  "required",
  "additionalProperties",
]);

const SCALAR_SET = new Set<string>([
  "string",
  "number",
  "boolean",
  "null",
  "any",
  "string|null",
  "number|null",
  "boolean|null",
  "any|null",
]);

const ARITHMETIC_ARRAY_FNS = new Set(["$add", "$subtract", "$multiply", "$divide", "$modulo"]);
const ARITHMETIC_SCALAR_FNS = new Set(["$abs", "$number"]);
const STRING_ARRAY_FNS = new Set(["$concat"]);
const STRING_SCALAR_FNS = new Set(["$uppercase", "$lowercase"]);
const STRING_VALUE_OBJ_FNS = new Set(["$mask", "$substring"]);
const ARRAY_ARG_FNS = new Set(["$sum", "$mean", "$uniq", "$compact"]);
const ARRAY_INPUT_OBJ_FNS = new Set(["$flatten", "$chunk"]);

function isJsonSchemaContract(schema: ContractSchema): schema is JsonObject {
  if (!isPlainObject(schema)) return false;
  if (hasOwn(schema, "$schema")) return true;
  if (
    hasOwn(schema, "properties") &&
    isPlainObject(schema.properties) &&
    Object.values(schema.properties).every((v) => isPlainObject(v) || typeof v === "boolean")
  ) {
    return true;
  }
  if (
    hasOwn(schema, "additionalProperties") &&
    (typeof schema.additionalProperties === "boolean" || isPlainObject(schema.additionalProperties))
  ) {
    return true;
  }
  if (hasOwn(schema, "items") && isPlainObject(schema.items)) return true;
  if (hasOwn(schema, "enum") && Array.isArray(schema.enum)) return true;
  if (
    hasOwn(schema, "required") &&
    Array.isArray(schema.required) &&
    schema.required.every((v) => typeof v === "string")
  ) {
    return true;
  }
  return false;
}

function encodeKey(name: string, optional: boolean): string {
  const escaped = name.endsWith("?") ? `${name.slice(0, -1)}\\?` : name;
  return optional ? `${escaped}?` : escaped;
}

function parseShapeKey(rawKey: string): { name: string; optional: boolean } {
  let optional = false;
  let body = rawKey;
  if (rawKey.endsWith("?") && !rawKey.endsWith("\\?")) {
    optional = true;
    body = rawKey.slice(0, -1);
  }
  return { name: body.replaceAll("\\?", "?"), optional };
}

function isEnumShape(shape: JqtShape): shape is ShapeEnum {
  return isPlainObject(shape) && hasOwn(shape, "$enum");
}

function isScalarShape(shape: JqtShape): shape is ShapeScalar {
  return typeof shape === "string" && SCALAR_SET.has(shape);
}

function isPlainShapeObject(shape: JqtShape): shape is ShapeObject {
  return isPlainObject(shape) && !isEnumShape(shape);
}

function splitNullable(shape: ShapeScalar): { base: ShapePrimitive; nullable: boolean } {
  if (shape.endsWith("|null")) {
    return { base: shape.slice(0, -5) as ShapePrimitive, nullable: true };
  }
  return { base: shape as ShapePrimitive, nullable: false };
}

function valueKindOf(value: JsonValue): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "object") return "object";
  return typeof value;
}

function isPrimitive(value: unknown): value is JsonPrimitive {
  return (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function convertJsonSchemaInternal(
  schema: JsonObject,
  diagnostics: Diagnostic[],
  path: string,
): JqtShape {
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_SCHEMA_KEYS.has(key)) {
      diagnostics.push({
        code: "UNSUPPORTED_SCHEMA_KEYWORD",
        severity: "warning",
        path: `${path}.${key}`,
        message: `Unsupported JSON Schema keyword "${key}"; widening sub-schema to "any"`,
      });
      return "any";
    }
  }

  if (hasOwn(schema, "enum") && Array.isArray(schema.enum)) {
    const items = schema.enum;
    if (items.length === 0 || !items.every((v) => isPrimitive(v))) {
      return "any";
    }
    return { $enum: [...(items as JsonPrimitive[])] };
  }

  const rawType = schema.type;
  if (rawType === undefined) {
    if (hasOwn(schema, "properties") || hasOwn(schema, "additionalProperties")) {
      return convertObjectSchema(schema, diagnostics, path);
    }
    return "any";
  }

  if (Array.isArray(rawType)) {
    const types = rawType.filter((t): t is string => typeof t === "string");
    const hasNull = types.includes("null");
    const nonNull = types.filter((t) => t !== "null");
    if (nonNull.length === 1) {
      const base = nonNull[0] as string;
      if (base === "string" || base === "number" || base === "boolean") {
        return hasNull ? (`${base}|null` as ShapeScalar) : base;
      }
    }
    return "any";
  }

  if (rawType === "string" || rawType === "number" || rawType === "boolean" || rawType === "null") {
    return rawType;
  }

  if (rawType === "array") {
    if (hasOwn(schema, "items") && isPlainObject(schema.items)) {
      return [convertJsonSchemaInternal(schema.items, diagnostics, `${path}.items`)];
    }
    return ["any"];
  }

  if (rawType === "object") {
    return convertObjectSchema(schema, diagnostics, path);
  }

  return "any";
}

function convertObjectSchema(
  schema: JsonObject,
  diagnostics: Diagnostic[],
  path: string,
): JqtShape {
  const out: Record<string, JqtShape | boolean> = {};
  const required = new Set<string>(
    Array.isArray(schema.required)
      ? schema.required.filter((k): k is string => typeof k === "string")
      : [],
  );

  const props =
    hasOwn(schema, "properties") && isPlainObject(schema.properties)
      ? schema.properties
      : undefined;

  if (props) {
    for (const key of Object.keys(props)) {
      assertSafeKey(key, "validate", `${path}.properties.${key}`);
      const propSchema = props[key];
      const propShape = isPlainObject(propSchema)
        ? convertJsonSchemaInternal(propSchema, diagnostics, `${path}.properties.${key}`)
        : "any";
      out[encodeKey(key, !required.has(key))] = propShape;
    }
  }

  if (hasOwn(schema, "additionalProperties")) {
    const ap = schema.additionalProperties;
    if (ap === false) {
      out.$closed = true;
    } else if (ap === true) {
      out.$open = true;
    } else if (isPlainObject(ap)) {
      out["*"] = convertJsonSchemaInternal(ap, diagnostics, `${path}.additionalProperties`);
    }
  }

  return out;
}

export function fromJsonSchema(schema: JsonObject): JqtShape {
  if (!isPlainObject(schema)) {
    throw jqtError("SCHEMA_ERROR", "validate", "$", "JSON Schema must be a plain object");
  }
  const ignored: Diagnostic[] = [];
  return convertJsonSchemaInternal(schema, ignored, "$");
}

export function validateAgainstSchema(
  value: JsonValue,
  schema: JsonObject,
  path = "$",
): { readonly ok: true } | { readonly ok: false; readonly path: string; readonly message: string } {
  if (hasOwn(schema, "enum") && Array.isArray(schema.enum)) {
    const ok = schema.enum.some((allowed) => isPrimitive(allowed) && deepEqual(value, allowed));
    if (!ok) {
      return { ok: false, path, message: "Value does not match allowed enum entries" };
    }
  }

  if (hasOwn(schema, "type")) {
    const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    const kind = valueKindOf(value);
    const matched = types.includes(kind) || (types.includes("integer") && Number.isInteger(value));
    if (!matched) {
      return {
        ok: false,
        path,
        message: `Expected type ${types.join("|")}, got ${kind}`,
      };
    }
  }

  if (Array.isArray(value) && hasOwn(schema, "items") && isPlainObject(schema.items)) {
    for (let i = 0; i < value.length; i++) {
      const res = validateAgainstSchema(value[i] as JsonValue, schema.items, `${path}[${i}]`);
      if (!res.ok) return res;
    }
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    if (hasOwn(schema, "required") && Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && !hasOwn(value, reqKey)) {
          return {
            ok: false,
            path: `${path}.${reqKey}`,
            message: `Missing required property "${reqKey}"`,
          };
        }
      }
    }

    const props =
      hasOwn(schema, "properties") && isPlainObject(schema.properties)
        ? schema.properties
        : undefined;
    const ap = hasOwn(schema, "additionalProperties") ? schema.additionalProperties : undefined;

    for (const key of Object.keys(value)) {
      assertSafeKey(key, "eval", `${path}.${key}`);
      const propVal = value[key] as JsonValue;
      if (props && hasOwn(props, key)) {
        const sub = props[key];
        if (isPlainObject(sub)) {
          const res = validateAgainstSchema(propVal, sub, `${path}.${key}`);
          if (!res.ok) return res;
        }
      } else if (ap === false) {
        return {
          ok: false,
          path: `${path}.${key}`,
          message: `Unexpected property "${key}"`,
        };
      } else if (isPlainObject(ap)) {
        const res = validateAgainstSchema(propVal, ap, `${path}.${key}`);
        if (!res.ok) return res;
      }
    }
  }

  return { ok: true };
}

interface ParsedFieldMap {
  readonly fields: Map<string, { shape: JqtShape; optional: boolean }>;
  readonly wildcard: JqtShape | undefined;
  readonly open: boolean;
  readonly closed: boolean;
}

function parseObjectShape(shape: ShapeObject, role: "in" | "out"): ParsedFieldMap {
  const fields = new Map<string, { shape: JqtShape; optional: boolean }>();
  let wildcard: JqtShape | undefined;
  let explicitOpen: boolean | undefined;
  let explicitClosed: boolean | undefined;

  for (const rawKey of Object.keys(shape)) {
    const val = shape[rawKey];
    if (val === undefined) continue;
    if (rawKey === "$open") {
      explicitOpen = val === true;
      continue;
    }
    if (rawKey === "$closed") {
      explicitClosed = val === true;
      continue;
    }
    if (rawKey === "*") {
      wildcard = val as JqtShape;
      continue;
    }
    const { name, optional } = parseShapeKey(rawKey);
    fields.set(name, { shape: val as JqtShape, optional });
  }

  const closed =
    explicitClosed === true || (explicitOpen !== true && wildcard === undefined && role === "out");
  const open = explicitOpen === true || (!closed && wildcard === undefined);
  return { fields, wildcard, open, closed };
}

function resolvePathForCheck(
  base: JqtShape,
  segments: readonly PathSegment[],
  errPath: string,
  diagnostics: Diagnostic[],
  reportMissing: boolean,
): JqtShape {
  let curr: JqtShape = base;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] as PathSegment;
    if (seg.kind === "key") {
      if (!isPlainShapeObject(curr)) return "any";
      const parsed = parseObjectShape(curr, "in");
      const found = parsed.fields.get(seg.key);
      if (found) {
        curr = found.shape;
      } else if (parsed.wildcard !== undefined) {
        curr = parsed.wildcard;
      } else {
        if (reportMissing) {
          diagnostics.push({
            code: "UNKNOWN_INPUT_PATH",
            severity: "warning",
            path: errPath,
            message: `Path segment "${seg.key}" is not declared in $in`,
          });
        }
        return "any";
      }
      continue;
    }
    if (seg.kind === "index") {
      curr = Array.isArray(curr) ? curr[0] : "any";
      continue;
    }
    if (seg.kind === "descendant") {
      const { matches, open, element } = descendShape(curr, seg.selector);
      if (reportMissing && seg.selector.kind === "key") {
        const { key } = seg.selector;
        const exact = matches.filter((m) => m.exact);
        if (matches.length === 0 && !open) {
          diagnostics.push({
            code: "UNKNOWN_INPUT_PATH",
            severity: "warning",
            path: errPath,
            message: `No field "${key}" is reachable through ".." in $in`,
          });
        } else if (exact.length > 1) {
          // ADR-0015 §5: make accidental matches visible at compile time.
          diagnostics.push({
            code: "AMBIGUOUS_DESCENT",
            severity: "warning",
            path: errPath,
            message: `"..${key}" matches ${exact.length} fields in $in: ${exact.map((m) => m.where).join(", ")}`,
          });
        }
      }
      const rest = segments.slice(i + 1);
      if (rest.length === 0) return [element];
      const matched = resolvePathForCheck(element, rest, errPath, diagnostics, reportMissing);
      return flattenNodelist(matched, rest);
    }
    // wildcard
    if (Array.isArray(curr)) {
      const rest = segments.slice(i + 1);
      if (rest.length === 0) return curr;
      const item = resolvePathForCheck(curr[0], rest, errPath, diagnostics, reportMissing);
      return flattenNodelist(item, rest);
    }
    return "any";
  }
  return curr;
}

function provenKindOf(
  shape: JqtShape,
): "number" | "string" | "boolean" | "null" | "array" | "object" | "unknown" {
  if (isScalarShape(shape)) {
    const { base, nullable } = splitNullable(shape);
    if (nullable || base === "any") return "unknown";
    return base;
  }
  if (Array.isArray(shape)) return "array";
  if (isEnumShape(shape)) {
    const kinds = new Set(shape.$enum.map((v) => valueKindOf(v)));
    if (kinds.size === 1) {
      const only = [...kinds][0];
      if (only === "number" || only === "string" || only === "boolean" || only === "null") {
        return only;
      }
    }
    return "unknown";
  }
  return "object";
}

function assertCompatibleArg(
  shape: JqtShape,
  expected: ArgKind,
  fnName: string,
  errPath: string,
): void {
  const actual = provenKindOf(shape);
  if (actual === "unknown" || actual === expected) return;
  if (expected === "instant" && (actual === "string" || actual === "number")) return;
  const label = expected === "instant" ? "a date string or epoch milliseconds" : expected;
  throw jqtError(
    "CONTRACT_ERROR",
    "validate",
    errPath,
    `${fnName} expects ${label}, but $in proves ${actual}`,
  );
}

/** Checks a defined built-in's arguments against its declared kinds (ADR-0016 §7). */
function checkDefinedArgs(
  def: BuiltinDef,
  arg: ExprAst,
  shapeOf: (e: ExprAst) => JqtShape,
  errPath: string,
): void {
  if (def.params.form === "scalar") {
    assertCompatibleArg(shapeOf(arg), def.params.kind, def.name, errPath);
    return;
  }
  for (const [key, kind] of Object.entries(def.params.kinds)) {
    const field = getObjArg(arg, key);
    if (field) assertCompatibleArg(shapeOf(field), kind, `${def.name}.${key}`, errPath);
  }
}

function checkQueryPaths(
  query: QueryAst,
  rootShape: JqtShape,
  currentShape: JqtShape,
  bindings: ReadonlyMap<string, JqtShape>,
  diagnostics: Diagnostic[],
): void {
  switch (query.kind) {
    case "and":
    case "or":
      for (const item of query.items) {
        checkQueryPaths(item, rootShape, currentShape, bindings, diagnostics);
      }
      return;
    case "not":
      checkQueryPaths(query.item, rootShape, currentShape, bindings, diagnostics);
      return;
    case "fields":
      for (const clause of query.clauses) {
        resolveRefForCheck(
          clause.path,
          rootShape,
          currentShape,
          bindings,
          clause.errPath,
          diagnostics,
        );
        for (const comp of clause.comparisons) {
          if (comp.rhs.kind === "ref") {
            resolveRefForCheck(
              comp.rhs.path,
              rootShape,
              currentShape,
              bindings,
              comp.errPath,
              diagnostics,
            );
          } else if (comp.rhs.kind === "quantifier") {
            const baseShape = resolveRefForCheck(
              clause.path,
              rootShape,
              currentShape,
              bindings,
              clause.errPath,
              diagnostics,
            );
            const elem = Array.isArray(baseShape) ? baseShape[0] : "any";
            const nextBindings = new Map(bindings);
            if (comp.rhs.as !== undefined) nextBindings.set(comp.rhs.as, elem);
            checkQueryPaths(comp.rhs.where, rootShape, elem, nextBindings, diagnostics);
          }
        }
      }
  }
}

function resolveRefForCheck(
  path: { root: "current" | "root"; segments: readonly PathSegment[]; bare?: boolean },
  rootShape: JqtShape,
  currentShape: JqtShape,
  bindings: ReadonlyMap<string, JqtShape>,
  errPath: string,
  diagnostics: Diagnostic[],
): JqtShape {
  if (path.root === "root") {
    return resolvePathForCheck(rootShape, path.segments, errPath, diagnostics, true);
  }
  const first = path.segments[0];
  if (!path.bare && first?.kind === "key") {
    const bound = bindings.get(first.key);
    if (bound !== undefined) {
      return resolvePathForCheck(bound, path.segments.slice(1), errPath, diagnostics, true);
    }
  }
  return resolvePathForCheck(currentShape, path.segments, errPath, diagnostics, true);
}

function inferQuickShape(
  expr: ExprAst,
  rootShape: JqtShape,
  currentShape: JqtShape,
  bindings: ReadonlyMap<string, JqtShape>,
): JqtShape {
  if (expr.kind === "literal") {
    if (expr.value === null) return "null";
    if (Array.isArray(expr.value)) return ["any"];
    if (typeof expr.value === "object") return {};
    return typeof expr.value as ShapePrimitive;
  }
  if (expr.kind === "ref") {
    const dummy: Diagnostic[] = [];
    if (expr.path.root === "root") {
      return resolvePathForCheck(rootShape, expr.path.segments, expr.errPath, dummy, false);
    }
    const first = expr.path.segments[0];
    if (!expr.path.bare && first?.kind === "key") {
      const bound = bindings.get(first.key);
      if (bound !== undefined) {
        return resolvePathForCheck(bound, expr.path.segments.slice(1), expr.errPath, dummy, false);
      }
    }
    return resolvePathForCheck(currentShape, expr.path.segments, expr.errPath, dummy, false);
  }
  if (expr.kind === "array") return ["any"];
  if (expr.kind === "object") return {};
  return "any";
}

function getObjArg(arg: ExprAst, key: string): ExprAst | undefined {
  if (arg.kind !== "object") return undefined;
  return arg.entries.find((e) => e.key === key)?.value;
}

function checkConditional(
  cond: ConditionalAst,
  rootShape: JqtShape,
  currentShape: JqtShape,
  bindings: ReadonlyMap<string, JqtShape>,
  diagnostics: Diagnostic[],
): void {
  if (cond.query) checkQueryPaths(cond.query, rootShape, currentShape, bindings, diagnostics);
  if (cond.thenExpr)
    checkExprContracts(cond.thenExpr, rootShape, currentShape, bindings, diagnostics);
  if (cond.elseExpr)
    checkExprContracts(cond.elseExpr, rootShape, currentShape, bindings, diagnostics);
}

function checkExprContracts(
  expr: ExprAst,
  rootShape: JqtShape,
  currentShape: JqtShape,
  bindings: ReadonlyMap<string, JqtShape>,
  diagnostics: Diagnostic[],
): void {
  switch (expr.kind) {
    case "literal":
      return;
    case "ref":
      resolveRefForCheck(expr.path, rootShape, currentShape, bindings, expr.errPath, diagnostics);
      return;
    case "array":
      for (const item of expr.items) {
        checkExprContracts(item, rootShape, currentShape, bindings, diagnostics);
      }
      return;
    case "object": {
      const spreadPath = `${expr.errPath}["..."]`;
      if (expr.spread.kind === "pick") {
        for (const p of expr.spread.paths) {
          resolvePathForCheck(currentShape, p.segments, spreadPath, diagnostics, true);
        }
      } else if (expr.spread.kind === "rename") {
        for (const m of expr.spread.mappings) {
          resolvePathForCheck(currentShape, m.from.segments, spreadPath, diagnostics, true);
        }
      }
      for (const entry of expr.entries) {
        checkExprContracts(entry.value, rootShape, currentShape, bindings, diagnostics);
      }
      return;
    }
    case "cond":
      checkConditional(expr, rootShape, currentShape, bindings, diagnostics);
      return;
    case "cases":
      for (const branch of expr.branches) {
        checkConditional(branch, rootShape, currentShape, bindings, diagnostics);
      }
      return;
    case "map": {
      checkExprContracts(expr.input, rootShape, currentShape, bindings, diagnostics);
      const inputShape = inferQuickShape(expr.input, rootShape, currentShape, bindings);
      assertCompatibleArg(inputShape, "array", "$map", expr.errPath);
      const elem = Array.isArray(inputShape) ? inputShape[0] : "any";
      const inner = new Map(bindings);
      if (expr.as !== undefined) inner.set(expr.as, elem);
      checkExprContracts(expr.value, rootShape, elem, inner, diagnostics);
      return;
    }
    case "filter":
    case "find": {
      checkExprContracts(expr.input, rootShape, currentShape, bindings, diagnostics);
      const inputShape = inferQuickShape(expr.input, rootShape, currentShape, bindings);
      assertCompatibleArg(inputShape, "array", `$${expr.kind}`, expr.errPath);
      const elem = Array.isArray(inputShape) ? inputShape[0] : "any";
      const inner = new Map(bindings);
      if (expr.as !== undefined) inner.set(expr.as, elem);
      checkQueryPaths(expr.where, rootShape, elem, inner, diagnostics);
      return;
    }
    case "reduce": {
      checkExprContracts(expr.input, rootShape, currentShape, bindings, diagnostics);
      const inputShape = inferQuickShape(expr.input, rootShape, currentShape, bindings);
      assertCompatibleArg(inputShape, "array", "$reduce", expr.errPath);
      const elem = Array.isArray(inputShape) ? inputShape[0] : "any";
      checkExprContracts(expr.initial, rootShape, currentShape, bindings, diagnostics);
      const inner = new Map(bindings);
      if (expr.as !== undefined) inner.set(expr.as, elem);
      inner.set(expr.acc, "any");
      checkExprContracts(expr.value, rootShape, elem, inner, diagnostics);
      return;
    }
    case "byCall": {
      checkExprContracts(expr.input, rootShape, currentShape, bindings, diagnostics);
      const inputShape = inferQuickShape(expr.input, rootShape, currentShape, bindings);
      assertCompatibleArg(inputShape, "array", expr.name, expr.errPath);
      const elem = Array.isArray(inputShape) ? inputShape[0] : "any";
      const inner = new Map(bindings);
      if (expr.as !== undefined) inner.set(expr.as, elem);
      checkExprContracts(expr.key, rootShape, elem, inner, diagnostics);
      if (expr.direction) {
        checkExprContracts(expr.direction, rootShape, currentShape, bindings, diagnostics);
      }
      return;
    }
    case "plus": {
      // ADR-0014 §6: operands proven to be of different kinds can never be added.
      const kinds = new Set<string>();
      for (const item of expr.items) {
        checkExprContracts(item, rootShape, currentShape, bindings, diagnostics);
        const kind = provenKindOf(inferQuickShape(item, rootShape, currentShape, bindings));
        if (kind === "unknown") continue;
        if (kind !== "number" && kind !== "string" && kind !== "array") {
          throw jqtError(
            "CONTRACT_ERROR",
            "validate",
            expr.errPath,
            `"+" expects numbers, strings or arrays, but $in proves ${kind}`,
          );
        }
        kinds.add(kind);
      }
      if (kinds.size > 1) {
        throw jqtError(
          "CONTRACT_ERROR",
          "validate",
          expr.errPath,
          `"+" cannot mix ${[...kinds].join(" and ")}`,
        );
      }
      return;
    }
    case "pipe": {
      checkExprContracts(expr.head, rootShape, currentShape, bindings, diagnostics);
      let stepShape = inferQuickShape(expr.head, rootShape, currentShape, bindings);
      for (const step of expr.steps) {
        checkExprContracts(step, rootShape, stepShape, bindings, diagnostics);
        stepShape = inferQuickShape(step, rootShape, stepShape, bindings);
      }
      return;
    }
    case "call": {
      checkExprContracts(expr.arg, rootShape, currentShape, bindings, diagnostics);
      const { name, arg, errPath } = expr;
      const def = DEFINED_BUILTINS.get(name);
      if (def) {
        checkDefinedArgs(
          def,
          arg,
          (e) => inferQuickShape(e, rootShape, currentShape, bindings),
          errPath,
        );
      } else if (ARITHMETIC_ARRAY_FNS.has(name) && arg.kind === "array") {
        for (const item of arg.items) {
          assertCompatibleArg(
            inferQuickShape(item, rootShape, currentShape, bindings),
            "number",
            name,
            errPath,
          );
        }
      } else if (ARITHMETIC_SCALAR_FNS.has(name)) {
        assertCompatibleArg(
          inferQuickShape(arg, rootShape, currentShape, bindings),
          "number",
          name,
          errPath,
        );
      } else if (name === "$round") {
        const val = getObjArg(arg, "value");
        if (val) {
          assertCompatibleArg(
            inferQuickShape(val, rootShape, currentShape, bindings),
            "number",
            name,
            errPath,
          );
        }
      } else if (STRING_ARRAY_FNS.has(name) && arg.kind === "array") {
        for (const item of arg.items) {
          assertCompatibleArg(
            inferQuickShape(item, rootShape, currentShape, bindings),
            "string",
            name,
            errPath,
          );
        }
      } else if (STRING_SCALAR_FNS.has(name)) {
        assertCompatibleArg(
          inferQuickShape(arg, rootShape, currentShape, bindings),
          "string",
          name,
          errPath,
        );
      } else if (STRING_VALUE_OBJ_FNS.has(name)) {
        const val = getObjArg(arg, "value");
        if (val) {
          assertCompatibleArg(
            inferQuickShape(val, rootShape, currentShape, bindings),
            "string",
            name,
            errPath,
          );
        }
      } else if (ARRAY_ARG_FNS.has(name)) {
        assertCompatibleArg(
          inferQuickShape(arg, rootShape, currentShape, bindings),
          "array",
          name,
          errPath,
        );
      } else if (ARRAY_INPUT_OBJ_FNS.has(name)) {
        const inp = getObjArg(arg, "input");
        if (inp) {
          assertCompatibleArg(
            inferQuickShape(inp, rootShape, currentShape, bindings),
            "array",
            name,
            errPath,
          );
        }
      }
    }
  }
}

function checkAssignable(inferred: JqtShape, expected: JqtShape, path: string): void {
  if (expected === "any" || expected === "any|null" || inferred === "any") {
    return;
  }

  if (isScalarShape(inferred) && isScalarShape(expected)) {
    const inf = splitNullable(inferred);
    const exp = splitNullable(expected);
    if (inf.nullable && !exp.nullable) {
      throw jqtError(
        "CONTRACT_ERROR",
        "validate",
        path,
        `Output requires non-null "${expected}", but inferred "${inferred}"`,
      );
    }
    if (inf.base === "null" && !exp.nullable && exp.base !== "null") {
      throw jqtError(
        "CONTRACT_ERROR",
        "validate",
        path,
        `Output requires "${expected}", but inferred "null"`,
      );
    }
    if (inf.base !== exp.base && !(inf.base === "null" && exp.nullable)) {
      throw jqtError(
        "CONTRACT_ERROR",
        "validate",
        path,
        `Output requires "${expected}", but inferred "${inferred}"`,
      );
    }
    return;
  }

  if (isEnumShape(inferred) && isEnumShape(expected)) {
    for (const val of inferred.$enum) {
      if (!expected.$enum.some((allowed) => deepEqual(val, allowed))) {
        throw jqtError(
          "CONTRACT_ERROR",
          "validate",
          path,
          `Inferred enum value ${JSON.stringify(val)} is not allowed by $out`,
        );
      }
    }
    return;
  }

  if (isEnumShape(inferred) && isScalarShape(expected)) {
    const exp = splitNullable(expected);
    for (const val of inferred.$enum) {
      const k = valueKindOf(val);
      if (k === "null" && !exp.nullable && exp.base !== "null") {
        throw jqtError(
          "CONTRACT_ERROR",
          "validate",
          path,
          `Output forbids null, got enum with null`,
        );
      }
      if (k !== "null" && k !== exp.base) {
        throw jqtError(
          "CONTRACT_ERROR",
          "validate",
          path,
          `Output requires "${expected}", but enum contains ${k}`,
        );
      }
    }
    return;
  }

  if (Array.isArray(inferred) && Array.isArray(expected)) {
    checkAssignable(inferred[0], expected[0], `${path}[0]`);
    return;
  }

  if (isPlainShapeObject(inferred) && isPlainShapeObject(expected)) {
    const infObj = parseObjectShape(inferred, "out");
    const expObj = parseObjectShape(expected, "out");

    for (const [key, expField] of expObj.fields.entries()) {
      const infField = infObj.fields.get(key);
      if (!infField) {
        if (!expField.optional && infObj.wildcard === undefined) {
          throw jqtError(
            "CONTRACT_ERROR",
            "validate",
            `${path}.${key}`,
            `Missing required output property "${key}"`,
          );
        }
        continue;
      }
      if (infField.optional && !expField.optional) {
        throw jqtError(
          "CONTRACT_ERROR",
          "validate",
          `${path}.${key}`,
          `Output property "${key}" is required, but expression may be MISSING`,
        );
      }
      checkAssignable(infField.shape, expField.shape, `${path}.${key}`);
    }

    for (const [key, infField] of infObj.fields.entries()) {
      if (expObj.fields.has(key)) continue;
      if (expObj.closed) {
        throw jqtError(
          "CONTRACT_ERROR",
          "validate",
          `${path}.${key}`,
          `Unexpected output property "${key}" not allowed by closed $out`,
        );
      }
      if (expObj.wildcard !== undefined) {
        checkAssignable(infField.shape, expObj.wildcard, `${path}.${key}`);
      }
    }
    return;
  }

  throw jqtError(
    "CONTRACT_ERROR",
    "validate",
    path,
    `Output shape mismatch: expected ${JSON.stringify(expected)}, inferred ${JSON.stringify(inferred)}`,
  );
}

export function resolveContracts(
  compiled: CompiledQuery,
  options: {
    readonly in?: ContractSchema | undefined;
    readonly out?: ContractSchema | undefined;
    readonly validateInput?: boolean | undefined;
    readonly validateOutput?: boolean | undefined;
  },
): {
  readonly diagnostics: readonly Diagnostic[];
  readonly inputSchema?: JsonObject | undefined;
  readonly outputSchema?: JsonObject | undefined;
  readonly validateInput: boolean;
  readonly validateOutput: boolean;
} {
  const validateInput = options.validateInput ?? false;
  const validateOutput = options.validateOutput ?? false;
  if (validateInput && options.in === undefined) {
    throw jqtError(
      "SCHEMA_ERROR",
      "validate",
      "options.validateInput",
      "validateInput requires an input contract (options.in)",
    );
  }
  if (validateOutput && options.out === undefined) {
    throw jqtError(
      "SCHEMA_ERROR",
      "validate",
      "options.validateOutput",
      "validateOutput requires an output contract (options.out)",
    );
  }

  const diagnostics: Diagnostic[] = [];
  let inputShape: JqtShape | undefined;
  let inputSchema: JsonObject | undefined;
  let outputShape: JqtShape | undefined;
  let outputSchema: JsonObject | undefined;

  if (options.in !== undefined) {
    if (isJsonSchemaContract(options.in)) {
      inputSchema = options.in;
      inputShape = convertJsonSchemaInternal(options.in, diagnostics, "$in");
    } else {
      inputSchema = shapeToJsonSchema(options.in, { role: "in" });
      inputShape = options.in;
    }

    const bindings = new Map<string, JqtShape>();
    if (compiled.query) {
      checkQueryPaths(compiled.query, inputShape, inputShape, bindings, diagnostics);
    }
    for (const part of [compiled.transform, compiled.fallback]) {
      if (part) checkExprContracts(part, inputShape, inputShape, bindings, diagnostics);
    }
  }

  if (options.out !== undefined) {
    if (isJsonSchemaContract(options.out)) {
      outputSchema = options.out;
      outputShape = convertJsonSchemaInternal(options.out, diagnostics, "$out");
    } else {
      outputSchema = shapeToJsonSchema(options.out, { role: "out" });
      outputShape = options.out;
    }

    const inferred = inferOutput(compiled, inputShape);
    checkAssignable(inferred, outputShape, "$.=");
  }

  return {
    diagnostics: Object.freeze(diagnostics),
    ...(inputSchema !== undefined ? { inputSchema } : {}),
    ...(outputSchema !== undefined ? { outputSchema } : {}),
    validateInput,
    validateOutput,
  };
}
