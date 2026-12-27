import { type BuiltinDef, DEFINED_BUILTINS } from "./builtins/index.js";
import { jqtError } from "./errors.js";
import { type PathSegment, type PathSelector, parsePath } from "./path.js";
import type { CompiledQuery, ConditionalAst, ExprAst, QueryAst } from "./types.js";
import {
  assertSafeKey,
  hasOwn,
  isPlainObject,
  type JsonObject,
  type JsonPrimitive,
  type JsonValue,
  type Mode,
} from "./values.js";

export type ShapePrimitive = "string" | "number" | "boolean" | "null" | "any";
export type ShapeScalar =
  ShapePrimitive | "string|null" | "number|null" | "boolean|null" | "any|null";

export interface ShapeEnum {
  readonly $enum: readonly JsonPrimitive[];
}

export interface ShapeObject {
  readonly [key: string]: JqtShape | boolean | undefined;
}

export type JqtShape = ShapeScalar | ShapeEnum | readonly [JqtShape] | ShapeObject;

export interface ShapeSchemaOptions {
  /** Controls default openness. "in" defaults open; "out" defaults closed. */
  readonly role?: "in" | "out";
  /** Emit Draft 2020-12 "$schema" URI at root. Default: true. */
  readonly includeSchemaUri?: boolean;
}

const DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";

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

const BASE_PRIMITIVES = new Set<string>(["string", "number", "boolean", "null", "any"]);

interface InferredType {
  readonly shape: JqtShape;
  readonly optional: boolean;
}

interface InferCtx {
  readonly mode: Mode;
  readonly compiled: CompiledQuery;
  readonly root: InferredType;
  readonly current: InferredType;
  readonly bindings: ReadonlyMap<string, InferredType>;
}

const ANY_REQ: InferredType = { shape: "any", optional: false };
const ANY_OPT: InferredType = { shape: "any", optional: true };
const ANY_REQ_OF = (shape: JqtShape): InferredType => ({ shape, optional: false });

const STATS_DESCRIBE_SHAPE: ShapeObject = {
  count: "number",
  min: "number",
  q1: "number",
  median: "number",
  mean: "number",
  q3: "number",
  max: "number",
  iqr: "number",
  range: "number",
  "variance?": "number",
  "stdDev?": "number",
};

const ALWAYS_STRING_FNS = new Set([
  "$concat",
  "$date",
  "$string",
  "$mask",
  "$uppercase",
  "$lowercase",
  "$substring",
]);

const ALWAYS_NUMBER_FNS = new Set([
  "$number",
  "$add",
  "$subtract",
  "$multiply",
  "$divide",
  "$modulo",
  "$abs",
  "$round",
  "$sum",
  "$size",
]);

const OPTIONAL_NUMBER_FNS = new Set([
  "$mean",
  "$stats.median",
  "$stats.percentile",
  "$stats.quantile",
  "$stats.variance",
  "$stats.stdDev",
  "$stats.range",
  "$stats.iqr",
  "$stats.covariance",
  "$stats.correlation",
]);

const ALWAYS_BOOLEAN_FNS = new Set(["$has", "$boolean", "$includes"]);
const SAFE_LENIENT_FNS = new Set(["$has", "$string", "$boolean", "$array", "$size"]);

function parseObjectKey(rawKey: string, errPath: string): { name: string; optional: boolean } {
  if (rawKey.length === 0) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Shape object key must not be empty");
  }
  let optional = false;
  let body = rawKey;
  if (rawKey.endsWith("?") && !rawKey.endsWith("\\?")) {
    optional = true;
    body = rawKey.slice(0, -1);
  }
  if (body.length === 0) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, `Invalid shape key "${rawKey}"`);
  }
  const name = body.replaceAll("\\?", "?");
  assertSafeKey(name, "validate", errPath);
  return { name, optional };
}

function encodeObjectKey(name: string, optional: boolean): string {
  const escaped = name.endsWith("?") ? `${name.slice(0, -1)}\\?` : name;
  return optional ? `${escaped}?` : escaped;
}

function isEnumShape(value: unknown): value is ShapeEnum {
  return isPlainObject(value) && hasOwn(value, "$enum");
}

function isPrimitiveValue(value: unknown): value is JsonPrimitive {
  return (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isScalarShape(value: unknown): value is ShapeScalar {
  return typeof value === "string" && SCALAR_SET.has(value);
}

function splitNullable(shape: ShapeScalar): { base: ShapePrimitive; nullable: boolean } {
  if (shape.endsWith("|null")) {
    return { base: shape.slice(0, -5) as ShapePrimitive, nullable: true };
  }
  return { base: shape as ShapePrimitive, nullable: false };
}

function makeScalar(base: ShapePrimitive, nullable: boolean): ShapeScalar {
  if (base === "null") return "null";
  if (base === "any") return "any";
  return nullable ? (`${base}|null` as ShapeScalar) : base;
}

function stripNull(shape: JqtShape): JqtShape {
  if (isScalarShape(shape)) {
    const { base } = splitNullable(shape);
    return base;
  }
  if (isEnumShape(shape)) {
    const filtered = shape.$enum.filter((v) => v !== null);
    if (filtered.length === 0) return "any";
    return { $enum: filtered };
  }
  return shape;
}

function allowsNull(shape: JqtShape): boolean {
  if (isScalarShape(shape)) {
    return shape === "null" || shape === "any" || shape.endsWith("|null");
  }
  if (isEnumShape(shape)) {
    return shape.$enum.some((v) => v === null);
  }
  return false;
}

function isPlainShapeObject(shape: JqtShape): shape is ShapeObject {
  return isPlainObject(shape) && !isEnumShape(shape);
}

function isArrayShape(shape: JqtShape): shape is readonly [JqtShape] {
  return Array.isArray(shape);
}

function validateAndLower(shape: unknown, role: "in" | "out", errPath: string): JsonObject {
  if (typeof shape === "string") {
    if (!SCALAR_SET.has(shape)) {
      throw jqtError("SCHEMA_ERROR", "validate", errPath, `Unknown shape primitive "${shape}"`);
    }
    const { base, nullable } = splitNullable(shape as ShapeScalar);
    if (base === "any") return {};
    if (nullable) return { type: [base, "null"] };
    return { type: base };
  }

  if (Array.isArray(shape)) {
    if (shape.length !== 1) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        errPath,
        `Array shape must contain exactly 1 element shape, got ${shape.length}`,
      );
    }
    return {
      type: "array",
      items: validateAndLower(shape[0], role, `${errPath}[0]`),
    };
  }

  if (!isPlainObject(shape)) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Shape must be a string, array, or object");
  }

  const keys = Object.keys(shape);
  if (hasOwn(shape, "$enum")) {
    if (keys.length !== 1) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        errPath,
        "$enum cannot be combined with other keys",
      );
    }
    const rawEnum = shape.$enum;
    if (!Array.isArray(rawEnum) || rawEnum.length === 0) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        `${errPath}.$enum`,
        "$enum must be a non-empty array",
      );
    }
    const outEnum: JsonPrimitive[] = [];
    for (let i = 0; i < rawEnum.length; i++) {
      const item = rawEnum[i];
      if (!isPrimitiveValue(item)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          `${errPath}.$enum[${i}]`,
          "$enum entries must be finite JSON primitives",
        );
      }
      outEnum.push(item);
    }
    return { enum: outEnum };
  }

  let hasOpen: boolean | undefined;
  let hasClosed: boolean | undefined;
  let wildcardSchema: JsonObject | undefined;
  const properties: JsonObject = {};
  const required: string[] = [];

  for (const rawKey of keys) {
    assertSafeKey(rawKey, "validate", `${errPath}.${rawKey}`);
    const val = shape[rawKey];
    if (val === undefined) continue;

    if (rawKey === "$open") {
      if (typeof val !== "boolean") {
        throw jqtError("SCHEMA_ERROR", "validate", `${errPath}.$open`, "$open must be a boolean");
      }
      hasOpen = val;
      continue;
    }
    if (rawKey === "$closed") {
      if (typeof val !== "boolean") {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          `${errPath}.$closed`,
          "$closed must be a boolean",
        );
      }
      hasClosed = val;
      continue;
    }
    if (rawKey === "*") {
      wildcardSchema = validateAndLower(val, role, `${errPath}.*`);
      continue;
    }

    const { name, optional } = parseObjectKey(rawKey, `${errPath}.${rawKey}`);
    properties[name] = validateAndLower(val, role, `${errPath}.${name}`);
    if (!optional) {
      required.push(name);
    }
  }

  if (hasOpen === true && hasClosed === true) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Shape cannot set both $open and $closed");
  }

  const out: JsonObject = { type: "object" };
  if (Object.keys(properties).length > 0) {
    out.properties = properties;
  }
  if (required.length > 0) {
    out.required = required;
  }

  if (hasClosed === true) {
    out.additionalProperties = false;
  } else if (hasOpen === true) {
    out.additionalProperties = true;
  } else if (wildcardSchema !== undefined) {
    out.additionalProperties = wildcardSchema;
  } else {
    out.additionalProperties = role === "in";
  }

  return out;
}

export function shapeToJsonSchema(shape: JqtShape, options: ShapeSchemaOptions = {}): JsonObject {
  const role = options.role ?? "out";
  const includeSchemaUri = options.includeSchemaUri ?? true;
  const lowered = validateAndLower(shape, role, "$");
  if (!includeSchemaUri) return lowered;
  return { $schema: DRAFT_2020_12, ...lowered };
}

function getObjectEntries(shape: ShapeObject): {
  fields: Map<string, InferredType>;
  wildcard: InferredType | undefined;
  explicitOpen: boolean | undefined;
  explicitClosed: boolean | undefined;
} {
  const fields = new Map<string, InferredType>();
  let wildcard: InferredType | undefined;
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
      wildcard = { shape: val as JqtShape, optional: false };
      continue;
    }
    const { name, optional } = parseObjectKey(rawKey, rawKey);
    fields.set(name, { shape: val as JqtShape, optional });
  }

  return { fields, wildcard, explicitOpen, explicitClosed };
}

function fieldsToShapeObject(
  fields: ReadonlyMap<string, InferredType>,
  wildcard?: InferredType,
  explicitOpen?: boolean,
  explicitClosed?: boolean,
): ShapeObject {
  const out: Record<string, JqtShape | boolean> = {};
  for (const [name, info] of fields.entries()) {
    out[encodeObjectKey(name, info.optional)] = info.shape;
  }
  if (wildcard) {
    out["*"] = wildcard.shape;
  }
  if (explicitOpen) out.$open = true;
  if (explicitClosed) out.$closed = true;
  return out;
}

function inferLiteralShape(value: JsonValue): JqtShape {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (typeof value === "string") return "string";
  if (Array.isArray(value)) {
    if (value.length === 0) return ["any"];
    let acc = inferLiteralShape(value[0] as JsonValue);
    for (let i = 1; i < value.length; i++) {
      acc = joinShapes(acc, inferLiteralShape(value[i] as JsonValue));
    }
    return [acc];
  }
  const out: Record<string, JqtShape> = {};
  for (const key of Object.keys(value)) {
    out[encodeObjectKey(key, false)] = inferLiteralShape(value[key] as JsonValue);
  }
  return out;
}

function primitiveKindOfValue(value: JsonValue): ShapePrimitive {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (typeof value === "string") return "string";
  return "any";
}

function enumMatchesPrimitive(items: readonly JsonPrimitive[], prim: ShapePrimitive): boolean {
  return items.every((item) => primitiveKindOfValue(item) === prim);
}

function joinShapes(a: JqtShape, b: JqtShape): JqtShape {
  if (a === b) return a;

  if (isScalarShape(a) && isScalarShape(b)) {
    const sa = splitNullable(a);
    const sb = splitNullable(b);
    const nullable = sa.nullable || sb.nullable || sa.base === "null" || sb.base === "null";
    if (sa.base === "null") return makeScalar(sb.base, true);
    if (sb.base === "null") return makeScalar(sa.base, true);
    if (sa.base === sb.base) return makeScalar(sa.base, nullable);
    return "any";
  }

  if (isEnumShape(a) && isEnumShape(b)) {
    const merged: JsonPrimitive[] = [...a.$enum];
    for (const item of b.$enum) {
      if (!merged.includes(item)) merged.push(item);
    }
    return { $enum: merged };
  }

  if (isEnumShape(a) && isScalarShape(b)) {
    return joinEnumWithScalar(a, b);
  }
  if (isScalarShape(a) && isEnumShape(b)) {
    return joinEnumWithScalar(b, a);
  }

  if (isArrayShape(a) && isArrayShape(b)) {
    return [joinShapes(a[0], b[0])];
  }

  if (isPlainShapeObject(a) && isPlainShapeObject(b)) {
    const ea = getObjectEntries(a);
    const eb = getObjectEntries(b);
    const allKeys = new Set([...ea.fields.keys(), ...eb.fields.keys()]);
    const merged = new Map<string, InferredType>();
    for (const key of allKeys) {
      const fa = ea.fields.get(key);
      const fb = eb.fields.get(key);
      if (fa && fb) {
        merged.set(key, {
          shape: joinShapes(fa.shape, fb.shape),
          optional: fa.optional || fb.optional,
        });
      } else if (fa) {
        merged.set(key, { shape: fa.shape, optional: true });
      } else if (fb) {
        merged.set(key, { shape: fb.shape, optional: true });
      }
    }
    const wildcard =
      ea.wildcard && eb.wildcard
        ? { shape: joinShapes(ea.wildcard.shape, eb.wildcard.shape), optional: false }
        : (ea.wildcard ?? eb.wildcard);
    return fieldsToShapeObject(merged, wildcard);
  }

  if (isScalarShape(a) && a === "null") return makeScalar("any", true);
  if (isScalarShape(b) && b === "null") return makeScalar("any", true);
  return "any";
}

function joinEnumWithScalar(en: ShapeEnum, scalar: ShapeScalar): JqtShape {
  const { base, nullable } = splitNullable(scalar);
  if (base === "null") {
    return en.$enum.includes(null) ? en : { $enum: [...en.$enum, null] };
  }
  if (BASE_PRIMITIVES.has(base) && base !== "any") {
    const nonNull = en.$enum.filter((v) => v !== null);
    if (enumMatchesPrimitive(nonNull, base)) {
      return makeScalar(base, nullable || en.$enum.includes(null));
    }
  }
  return "any";
}

function joinTypes(a: InferredType, b: InferredType): InferredType {
  return {
    shape: joinShapes(a.shape, b.shape),
    optional: a.optional || b.optional,
  };
}

function elemTypeOf(input: InferredType): InferredType {
  if (isArrayShape(input.shape)) {
    return { shape: input.shape[0], optional: false };
  }
  return ANY_REQ;
}

function isProvenShape(type: InferredType, allowed: readonly ShapePrimitive[]): boolean {
  if (type.optional) return false;
  if (isScalarShape(type.shape)) {
    const { base, nullable } = splitNullable(type.shape);
    return !nullable && allowed.includes(base);
  }
  if (isEnumShape(type.shape)) {
    return type.shape.$enum.every((v) => allowed.includes(primitiveKindOfValue(v)));
  }
  if (isArrayShape(type.shape)) return allowed.includes("array" as ShapePrimitive);
  return false;
}

function isProvenArray(type: InferredType): boolean {
  return !type.optional && isArrayShape(type.shape);
}

function isProvenObject(type: InferredType): boolean {
  return !type.optional && isPlainShapeObject(type.shape);
}

function isGuaranteedNonNull(type: InferredType): boolean {
  return !type.optional && !allowsNull(type.shape);
}

function cloneFields(shape: JqtShape): Map<string, InferredType> {
  if (!isPlainShapeObject(shape)) return new Map();
  return getObjectEntries(shape).fields;
}

/** A field or element that a `..` segment can reach in a shape (ADR-0015 §5). */
export interface DescentMatch {
  readonly shape: JqtShape;
  /** Where the match is, relative to the starting shape, for example `store.books[*].price`. */
  readonly where: string;
  /** False for a match through a `"*"` wildcard field. */
  readonly exact: boolean;
}

/**
 * Every shape a `..` selector can reach from `base`. `open` is true when an `any` or `"*"` shape
 * means more matches are possible; `element` joins every match (and `any` when open).
 */
export function descendShape(
  base: JqtShape,
  selector: PathSelector,
): { matches: DescentMatch[]; open: boolean; element: JqtShape } {
  const matches: DescentMatch[] = [];
  let open = false;
  const join = (prefix: string, name: string) => (prefix === "" ? name : `${prefix}.${name}`);
  const visit = (shape: JqtShape, where: string): void => {
    if (isArrayShape(shape)) {
      const elem = shape[0];
      if (selector.kind === "wildcard")
        matches.push({ shape: elem, where: `${where}[*]`, exact: true });
      if (selector.kind === "index") {
        matches.push({ shape: elem, where: `${where}[${selector.index}]`, exact: true });
      }
      visit(elem, `${where}[*]`);
      return;
    }
    if (isPlainShapeObject(shape)) {
      const { fields, wildcard } = getObjectEntries(shape);
      for (const [name, t] of fields) {
        if (selector.kind === "wildcard" || (selector.kind === "key" && selector.key === name)) {
          matches.push({ shape: t.shape, where: join(where, name), exact: true });
        }
      }
      if (wildcard) {
        open = true;
        if (selector.kind !== "index") {
          matches.push({ shape: wildcard.shape, where: join(where, "*"), exact: false });
        }
      }
      for (const [name, t] of fields) visit(t.shape, join(where, name));
      if (wildcard) visit(wildcard.shape, join(where, "*"));
      return;
    }
    if (isScalarShape(shape) && shape.split("|").includes("any")) open = true;
  };
  visit(base, "");
  let element: JqtShape | undefined = open ? "any" : undefined;
  for (const m of matches) element = element === undefined ? m.shape : joinShapes(element, m.shape);
  return { matches, open, element: element ?? "any" };
}

/**
 * The array type of a nodelist whose items were read with `rest`. Nested `[*]` / `..` results
 * flatten (spec 01 §4 rule 4), so an inner array type is already the whole list.
 */
export function flattenNodelist(itemShape: JqtShape, rest: readonly PathSegment[]): JqtShape {
  const nested = rest.some((s) => s.kind === "wildcard" || s.kind === "descendant");
  return nested && isArrayShape(itemShape) ? itemShape : [itemShape];
}

function readPathFromType(base: InferredType, segments: readonly PathSegment[]): InferredType {
  let curr: InferredType = base;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] as PathSegment;
    if (seg.kind === "key") {
      if (isPlainShapeObject(curr.shape)) {
        const { fields, wildcard } = getObjectEntries(curr.shape);
        const found = fields.get(seg.key);
        if (found) {
          curr = { shape: found.shape, optional: curr.optional || found.optional };
        } else if (wildcard) {
          curr = { shape: wildcard.shape, optional: true };
        } else {
          return ANY_OPT;
        }
      } else {
        return ANY_OPT;
      }
      continue;
    }
    if (seg.kind === "index") {
      if (isArrayShape(curr.shape)) {
        curr = { shape: curr.shape[0], optional: true };
      } else {
        return ANY_OPT;
      }
      continue;
    }
    if (seg.kind === "descendant") {
      // ADR-0015 §2: always an array of every match; later segments apply to each match.
      const { element } = descendShape(curr.shape, seg.selector);
      const rest = segments.slice(i + 1);
      if (rest.length === 0) return { shape: [element], optional: curr.optional };
      const mapped = readPathFromType(ANY_REQ_OF(element), rest).shape;
      return { shape: flattenNodelist(mapped, rest), optional: curr.optional };
    }
    // wildcard [*]
    if (isArrayShape(curr.shape)) {
      const rest = segments.slice(i + 1);
      if (rest.length === 0) {
        return { shape: curr.shape, optional: curr.optional };
      }
      const mapped = readPathFromType({ shape: curr.shape[0], optional: false }, rest);
      return { shape: flattenNodelist(mapped.shape, rest), optional: curr.optional };
    }
    return ANY_OPT;
  }
  return curr;
}

function setPathInFields(
  fields: Map<string, InferredType>,
  segments: readonly PathSegment[],
  value: InferredType,
): void {
  const first = segments[0];
  if (first?.kind !== "key") return;
  if (segments.length === 1) {
    fields.set(first.key, value);
    return;
  }
  const existing = fields.get(first.key);
  const childFields = existing ? cloneFields(existing.shape) : new Map<string, InferredType>();
  setPathInFields(childFields, segments.slice(1), value);
  fields.set(first.key, {
    shape: fieldsToShapeObject(childFields),
    optional: existing ? existing.optional && value.optional : value.optional,
  });
}

function applyNarrowing(root: InferredType, query: QueryAst | undefined): InferredType {
  if (!query) return root;
  if (!isPlainShapeObject(root.shape)) return root;

  const { fields, wildcard, explicitOpen, explicitClosed } = getObjectEntries(root.shape);
  const nextFields = new Map<string, InferredType>();
  for (const [k, v] of fields.entries()) {
    nextFields.set(k, { ...v });
  }

  const walk = (q: QueryAst): void => {
    if (q.kind === "and") {
      for (const item of q.items) walk(item);
      return;
    }
    if (q.kind !== "fields") return;
    for (const clause of q.clauses) {
      if (clause.path.segments.length === 0) continue;
      if (clause.path.segments.some((s) => s.kind !== "key")) continue;
      const cur = readPathFromType(
        {
          shape: fieldsToShapeObject(nextFields, wildcard, explicitOpen, explicitClosed),
          optional: false,
        },
        clause.path.segments,
      );
      let narrowed = cur;
      let changed = false;

      for (const comp of clause.comparisons) {
        if (comp.op === "$exists" && comp.rhs.kind === "literal" && comp.rhs.value === true) {
          narrowed = { shape: narrowed.shape, optional: false };
          changed = true;
        } else if (comp.op === "==" && comp.rhs.kind === "literal" && comp.rhs.value !== null) {
          narrowed = { shape: primitiveKindOfValue(comp.rhs.value), optional: false };
          changed = true;
        } else if (comp.op === "!=" && comp.rhs.kind === "literal" && comp.rhs.value === null) {
          narrowed = { shape: stripNull(narrowed.shape), optional: false };
          changed = true;
        } else if (
          comp.op === "$gt" ||
          comp.op === "$gte" ||
          comp.op === "$lt" ||
          comp.op === "$lte"
        ) {
          if (comp.rhs.kind === "literal") {
            const prim = primitiveKindOfValue(comp.rhs.value);
            if (prim === "number" || prim === "string") {
              narrowed = { shape: prim, optional: false };
              changed = true;
            }
          } else if (comp.rhs.kind === "ref") {
            const rhsType = readPathFromType(root, comp.rhs.path.segments);
            if (isProvenShape(rhsType, ["number"])) {
              narrowed = { shape: "number", optional: false };
              changed = true;
            } else if (isProvenShape(rhsType, ["string"])) {
              narrowed = { shape: "string", optional: false };
              changed = true;
            }
          }
        }
      }

      if (changed) {
        setPathInFields(nextFields, clause.path.segments, narrowed);
      }
    }
  };

  walk(query);
  return {
    shape: fieldsToShapeObject(nextFields, wildcard, explicitOpen, explicitClosed),
    optional: root.optional,
  };
}

function resolveRefType(
  path: { root: "current" | "root"; segments: readonly PathSegment[]; bare?: boolean },
  ctx: InferCtx,
): InferredType {
  if (path.root === "root") {
    return readPathFromType(ctx.root, path.segments);
  }
  const first = path.segments[0];
  if (!path.bare && first?.kind === "key") {
    const bound = ctx.bindings.get(first.key);
    if (bound) {
      return readPathFromType(bound, path.segments.slice(1));
    }
  }
  return readPathFromType(ctx.current, path.segments);
}

function getObjectArgField(arg: ExprAst, key: string): ExprAst | undefined {
  if (arg.kind !== "object") return undefined;
  return arg.entries.find((e) => e.key === key)?.value;
}

function staticStringLiteral(expr: ExprAst | undefined): string | undefined {
  if (expr && expr.kind === "literal" && typeof expr.value === "string") {
    return expr.value;
  }
  return undefined;
}

function staticStringArray(expr: ExprAst | undefined): string[] | undefined {
  if (!expr) return undefined;
  if (expr.kind === "literal" && Array.isArray(expr.value)) {
    if (expr.value.every((v) => typeof v === "string")) {
      return expr.value as string[];
    }
    return undefined;
  }
  if (expr.kind === "array") {
    const out: string[] = [];
    for (const item of expr.items) {
      const s = staticStringLiteral(item);
      if (s === undefined) return undefined;
      out.push(s);
    }
    return out;
  }
  return undefined;
}

/** Output type of a defined built-in (ADR-0016 §7). Lenient calls may always be MISSING. */
function inferDefined(def: BuiltinDef, arg: ExprAst, ctx: InferCtx): InferredType {
  const lenient = ctx.mode === "lenient";
  const { returns } = def;
  if (returns.kind === "shape") {
    return { shape: returns.shape, optional: lenient || returns.optional === true };
  }
  const source = returns.field === undefined ? arg : getObjectArgField(arg, returns.field);
  const input = source ? inferExpr(source, ctx) : ANY_OPT;
  if (returns.kind === "inputElement") {
    return { shape: elemTypeOf(input).shape, optional: true };
  }
  return { shape: [elemTypeOf(input).shape], optional: lenient };
}

function inferCall(expr: Extract<ExprAst, { kind: "call" }>, ctx: InferCtx): InferredType {
  const { name, arg } = expr;
  const lenient = ctx.mode === "lenient";

  const ext = ctx.compiled.extensions.get(name);
  if (ext) {
    if (ext.outputType === "object") return { shape: { "*": "any" }, optional: false };
    if (ext.outputType === "array") return { shape: ["any"], optional: false };
    return { shape: ext.outputType, optional: false };
  }

  const def = DEFINED_BUILTINS.get(name);
  if (def) return inferDefined(def, arg, ctx);

  if (name === "$stats.describe") {
    return { shape: STATS_DESCRIBE_SHAPE, optional: true };
  }
  if (name === "$stats.mode" || name === "$stats.zScore") {
    return { shape: ["number"], optional: true };
  }
  if (OPTIONAL_NUMBER_FNS.has(name)) {
    return { shape: "number", optional: true };
  }

  if (name === "$coalesce") {
    if (arg.kind !== "array" || arg.items.length === 0) return ANY_OPT;
    let accShape: JqtShape | undefined;
    for (const item of arg.items) {
      const t = inferExpr(item, ctx);
      if (t.shape === "null") continue;
      const nonNull = stripNull(t.shape);
      accShape = accShape ? joinShapes(accShape, nonNull) : nonNull;
      if (isGuaranteedNonNull(t)) {
        return { shape: accShape, optional: false };
      }
    }
    return { shape: accShape ?? "any", optional: true };
  }

  if (name === "$get") {
    const inputExpr = getObjectArgField(arg, "input");
    const pathExpr = getObjectArgField(arg, "path");
    const defaultExpr = getObjectArgField(arg, "default");
    const pathStr = staticStringLiteral(pathExpr);
    if (!inputExpr || !pathStr) {
      if (defaultExpr) {
        return joinTypes(ANY_REQ, inferExpr(defaultExpr, ctx));
      }
      return ANY_OPT;
    }
    try {
      const parsed = parsePath(pathStr, { requireAt: false, phase: "validate" });
      const resolved = readPathFromType(inferExpr(inputExpr, ctx), parsed.segments);
      if (defaultExpr && resolved.optional) {
        const defType = inferExpr(defaultExpr, ctx);
        return { shape: joinShapes(resolved.shape, defType.shape), optional: defType.optional };
      }
      return resolved;
    } catch {
      return defaultExpr ? joinTypes(ANY_REQ, inferExpr(defaultExpr, ctx)) : ANY_OPT;
    }
  }

  if (name === "$set") {
    const inputExpr = getObjectArgField(arg, "input");
    const pathExpr = getObjectArgField(arg, "path");
    const valueExpr = getObjectArgField(arg, "value");
    const pathStr = staticStringLiteral(pathExpr);
    if (!inputExpr || !pathStr || !valueExpr) {
      return { shape: { "*": "any" }, optional: lenient };
    }
    const inputType = inferExpr(inputExpr, ctx);
    if (!isPlainShapeObject(inputType.shape)) {
      return { shape: { "*": "any" }, optional: lenient && !isProvenObject(inputType) };
    }
    try {
      const parsed = parsePath(pathStr, {
        requireAt: false,
        destinationOnly: true,
        phase: "validate",
      });
      const { fields, wildcard, explicitOpen, explicitClosed } = getObjectEntries(inputType.shape);
      const nextFields = new Map(fields);
      const valType = inferExpr(valueExpr, ctx);
      setPathInFields(nextFields, parsed.segments, valType);
      return {
        shape: fieldsToShapeObject(nextFields, wildcard, explicitOpen, explicitClosed),
        optional: inputType.optional,
      };
    } catch {
      return { shape: { "*": "any" }, optional: lenient };
    }
  }

  if (name === "$array") {
    if (arg.kind === "array") {
      if (arg.items.length === 0) return { shape: ["any"], optional: false };
      let acc = inferExpr(arg.items[0] as ExprAst, ctx).shape;
      for (let i = 1; i < arg.items.length; i++) {
        acc = joinShapes(acc, inferExpr(arg.items[i] as ExprAst, ctx).shape);
      }
      return { shape: [acc], optional: false };
    }
    const t = inferExpr(arg, ctx);
    return { shape: [t.shape], optional: false };
  }

  if (name === "$object") {
    if (arg.kind !== "array") return { shape: { "*": "any" }, optional: lenient };
    let allStatic = true;
    const fields = new Map<string, InferredType>();
    let valueJoin: JqtShape | undefined;
    for (const pair of arg.items) {
      if (pair.kind === "array" && pair.items.length === 2) {
        const k = staticStringLiteral(pair.items[0]);
        const vType = inferExpr(pair.items[1] as ExprAst, ctx);
        valueJoin = valueJoin ? joinShapes(valueJoin, vType.shape) : vType.shape;
        if (k !== undefined) {
          fields.set(k, vType);
        } else {
          allStatic = false;
        }
      } else {
        allStatic = false;
        valueJoin = "any";
      }
    }
    if (allStatic && arg.items.length > 0) {
      return { shape: fieldsToShapeObject(fields), optional: false };
    }
    return { shape: { "*": valueJoin ?? "any" }, optional: false };
  }

  if (name === "$pick" || name === "$omit") {
    const inputExpr = getObjectArgField(arg, "input");
    const keysExpr = getObjectArgField(arg, "keys");
    const keys = staticStringArray(keysExpr);
    if (!inputExpr || !keys) return { shape: { "*": "any" }, optional: lenient };
    const inputType = inferExpr(inputExpr, ctx);
    if (!isPlainShapeObject(inputType.shape)) {
      return { shape: { "*": "any" }, optional: lenient && !isProvenObject(inputType) };
    }
    const { fields, wildcard } = getObjectEntries(inputType.shape);
    const out = new Map<string, InferredType>();
    if (name === "$pick") {
      for (const k of keys) {
        const f = fields.get(k);
        if (f) out.set(k, f);
        else if (wildcard) out.set(k, { shape: wildcard.shape, optional: true });
      }
    } else {
      const omitSet = new Set(keys);
      for (const [k, f] of fields.entries()) {
        if (!omitSet.has(k)) out.set(k, f);
      }
    }
    return { shape: fieldsToShapeObject(out), optional: inputType.optional };
  }

  if (name === "$merge") {
    if (arg.kind !== "array" || arg.items.length === 0) {
      return { shape: { "*": "any" }, optional: lenient };
    }
    const merged = new Map<string, InferredType>();
    let allObjects = true;
    for (const item of arg.items) {
      const t = inferExpr(item, ctx);
      if (!isPlainShapeObject(t.shape) || t.optional) {
        allObjects = false;
        break;
      }
      for (const [k, f] of getObjectEntries(t.shape).fields.entries()) {
        merged.set(k, f);
      }
    }
    if (allObjects) {
      return { shape: fieldsToShapeObject(merged), optional: false };
    }
    return { shape: { "*": "any" }, optional: lenient };
  }

  if (name === "$min" || name === "$max") {
    const t = inferExpr(arg, ctx);
    const el = elemTypeOf(t);
    if (isProvenShape(el, ["number"])) return { shape: "number", optional: true };
    if (isProvenShape(el, ["string"])) return { shape: "string", optional: true };
    return { shape: "any", optional: true };
  }

  if (name === "$uniq" || name === "$compact") {
    const t = inferExpr(arg, ctx);
    return {
      shape: [elemTypeOf(t).shape],
      optional: lenient && !isProvenArray(t),
    };
  }

  if (name === "$flatten") {
    const inputExpr = getObjectArgField(arg, "input");
    const t = inputExpr ? inferExpr(inputExpr, ctx) : ANY_OPT;
    return { shape: ["any"], optional: lenient && !isProvenArray(t) };
  }

  if (name === "$chunk") {
    const inputExpr = getObjectArgField(arg, "input");
    const t = inputExpr ? inferExpr(inputExpr, ctx) : ANY_OPT;
    return {
      shape: [[elemTypeOf(t).shape]],
      optional: lenient && !isProvenArray(t),
    };
  }

  if (ALWAYS_BOOLEAN_FNS.has(name)) {
    return { shape: "boolean", optional: false };
  }

  if (ALWAYS_STRING_FNS.has(name)) {
    const optional = lenient && !SAFE_LENIENT_FNS.has(name) && !isStringCallProven(name, arg, ctx);
    return { shape: "string", optional };
  }

  if (ALWAYS_NUMBER_FNS.has(name)) {
    let optional = false;
    if (lenient && !SAFE_LENIENT_FNS.has(name)) {
      if (name === "$divide" || name === "$modulo") {
        optional = true;
      } else {
        optional = !isNumberCallProven(name, arg, ctx);
      }
    }
    return { shape: "number", optional };
  }

  return ANY_OPT;
}

function isStringCallProven(name: string, arg: ExprAst, ctx: InferCtx): boolean {
  if (name === "$concat") {
    return (
      arg.kind === "array" &&
      arg.items.every((item) => isProvenShape(inferExpr(item, ctx), ["string"]))
    );
  }
  if (name === "$uppercase" || name === "$lowercase") {
    return isProvenShape(inferExpr(arg, ctx), ["string"]);
  }
  if (name === "$mask" || name === "$substring") {
    const valExpr = getObjectArgField(arg, "value");
    return valExpr !== undefined && isProvenShape(inferExpr(valExpr, ctx), ["string"]);
  }
  if (name === "$date") {
    return isProvenShape(inferExpr(arg, ctx), ["string", "number"]);
  }
  return false;
}

function isNumberCallProven(name: string, arg: ExprAst, ctx: InferCtx): boolean {
  if (name === "$add" || name === "$subtract" || name === "$multiply") {
    return (
      arg.kind === "array" &&
      arg.items.every((item) => isProvenShape(inferExpr(item, ctx), ["number"]))
    );
  }
  if (name === "$abs" || name === "$number") {
    return isProvenShape(inferExpr(arg, ctx), ["number"]);
  }
  if (name === "$round") {
    const valExpr = getObjectArgField(arg, "value");
    return valExpr !== undefined && isProvenShape(inferExpr(valExpr, ctx), ["number"]);
  }
  if (name === "$sum") {
    const t = inferExpr(arg, ctx);
    return isProvenArray(t) && isProvenShape(elemTypeOf(t), ["number"]);
  }
  return false;
}

function inferExpr(expr: ExprAst, ctx: InferCtx): InferredType {
  switch (expr.kind) {
    case "literal":
      return { shape: inferLiteralShape(expr.value), optional: false };
    case "ref":
      return resolveRefType(expr.path, ctx);
    case "array": {
      if (expr.items.length === 0) return { shape: ["any"], optional: false };
      let acc = inferExpr(expr.items[0] as ExprAst, ctx).shape;
      for (let i = 1; i < expr.items.length; i++) {
        acc = joinShapes(acc, inferExpr(expr.items[i] as ExprAst, ctx).shape);
      }
      return { shape: [acc], optional: false };
    }
    case "object":
      return { shape: inferObject(expr, ctx), optional: false };
    case "cond": {
      if (!expr.query) return inferBranch(expr, ctx);
      const thenType = inferBranch(expr, ctx);
      if (!expr.elseExpr) return { shape: thenType.shape, optional: true };
      return joinTypes(thenType, inferExpr(expr.elseExpr, ctx));
    }
    case "cases": {
      let acc: InferredType | undefined;
      for (const branch of expr.branches) {
        const t = inferBranch(branch, ctx);
        acc = acc ? joinTypes(acc, t) : t;
      }
      const hasDefault = expr.branches.some((b) => !b.query);
      const joined = acc as InferredType;
      return hasDefault ? joined : { shape: joined.shape, optional: true };
    }
    case "map": {
      const inputType = inferExpr(expr.input, ctx);
      const elem = elemTypeOf(inputType);
      const innerBindings = new Map(ctx.bindings);
      if (expr.as !== undefined) innerBindings.set(expr.as, elem);
      const mapped = inferExpr(expr.value, { ...ctx, current: elem, bindings: innerBindings });
      return {
        shape: [mapped.shape],
        optional: ctx.mode === "lenient" && !isProvenArray(inputType),
      };
    }
    case "filter": {
      const inputType = inferExpr(expr.input, ctx);
      return {
        shape: [elemTypeOf(inputType).shape],
        optional: ctx.mode === "lenient" && !isProvenArray(inputType),
      };
    }
    case "reduce": {
      const inputType = inferExpr(expr.input, ctx);
      const elem = elemTypeOf(inputType);
      const initType = inferExpr(expr.initial, ctx);
      const innerBindings = new Map(ctx.bindings);
      if (expr.as !== undefined) innerBindings.set(expr.as, elem);
      innerBindings.set(expr.acc, initType);
      const stepType = inferExpr(expr.value, { ...ctx, current: elem, bindings: innerBindings });
      const joined = joinTypes(initType, stepType);
      return {
        shape: joined.shape,
        optional: joined.optional || (ctx.mode === "lenient" && !isProvenArray(inputType)),
      };
    }
    case "find": {
      const inputType = inferExpr(expr.input, ctx);
      return { shape: elemTypeOf(inputType).shape, optional: true };
    }
    case "byCall": {
      const inputType = inferExpr(expr.input, ctx);
      const elem = elemTypeOf(inputType);
      const opt = ctx.mode === "lenient" && !isProvenArray(inputType);
      if (expr.name === "$countBy") return { shape: { "*": "number" }, optional: opt };
      if (expr.name === "$groupBy") return { shape: { "*": [elem.shape] }, optional: opt };
      if (expr.name === "$keyBy") return { shape: { "*": elem.shape }, optional: opt };
      return { shape: [elem.shape], optional: opt };
    }
    case "plus":
      return inferPlus(expr, ctx);
    case "pipe": {
      // Each step is inferred with the previous result as the current item (ADR-0014 §6).
      let acc = inferExpr(expr.head, ctx);
      let optional = acc.optional;
      for (const step of expr.steps) {
        acc = inferExpr(step, { ...ctx, current: acc });
        optional = optional || acc.optional;
      }
      return { shape: acc.shape, optional };
    }
    case "call":
      return inferCall(expr, ctx);
  }
}

/** `+` (ADR-0014 §6): the operands' common kind when proven, otherwise number|string|array. */
function inferPlus(expr: Extract<ExprAst, { kind: "plus" }>, ctx: InferCtx): InferredType {
  const types = expr.items.map((item) => inferExpr(item, ctx));
  const lenient = ctx.mode === "lenient";
  if (types.every((t) => isProvenShape(t, ["number"]))) {
    return { shape: "number", optional: false };
  }
  if (types.every((t) => isProvenShape(t, ["string"]))) {
    return { shape: "string", optional: false };
  }
  if (types.every(isProvenArray)) {
    let elem = elemTypeOf(types[0] as InferredType).shape;
    for (const t of types.slice(1)) elem = joinShapes(elem, elemTypeOf(t).shape);
    return { shape: [elem], optional: false };
  }
  return { shape: joinShapes(joinShapes("number", "string"), ["any"]), optional: lenient };
}

/**
 * The type of a conditional branch once its `?` has matched. Flow narrowing from `?` applies to
 * the current item, as it does from a top-level `?` to the root (ADR-0011 §9).
 */
function inferBranch(cond: ConditionalAst, ctx: InferCtx): InferredType {
  const current = applyNarrowing(ctx.current, cond.query);
  if (!cond.thenExpr) return current;
  return inferExpr(cond.thenExpr, { ...ctx, current });
}

/** An object literal: `"..."` spread fields from the current item, then explicit fields. */
function inferObject(expr: Extract<ExprAst, { kind: "object" }>, ctx: InferCtx): JqtShape {
  const fields = new Map<string, InferredType>();
  let wildcard: InferredType | undefined;
  let explicitOpen: boolean | undefined;
  let explicitClosed: boolean | undefined;

  const { spread } = expr;
  if (spread.kind === "all" && isPlainShapeObject(ctx.current.shape)) {
    const info = getObjectEntries(ctx.current.shape);
    for (const [k, v] of info.fields.entries()) {
      fields.set(k, v);
    }
    wildcard = info.wildcard;
    explicitOpen = info.explicitOpen;
    explicitClosed = info.explicitClosed;
  } else if (spread.kind === "pick") {
    for (const p of spread.paths) {
      setPathInFields(fields, p.segments, readPathFromType(ctx.current, p.segments));
    }
  } else if (spread.kind === "rename") {
    for (const m of spread.mappings) {
      setPathInFields(fields, m.to.segments, readPathFromType(ctx.current, m.from.segments));
    }
  }

  for (const entry of expr.entries) {
    const valType = inferExpr(entry.value, ctx);
    const existing = fields.get(entry.key);
    if (existing && valType.optional) {
      fields.set(entry.key, {
        shape: joinShapes(existing.shape, valType.shape),
        optional: existing.optional,
      });
    } else {
      fields.set(entry.key, valType);
    }
  }

  return fieldsToShapeObject(fields, wildcard, explicitOpen, explicitClosed);
}

export function inferOutput(compiled: CompiledQuery, inputShape?: JqtShape): JqtShape {
  const rootType: InferredType =
    inputShape !== undefined
      ? { shape: inputShape, optional: false }
      : { shape: { "*": "any" }, optional: false };

  const narrowedRoot = applyNarrowing(rootType, compiled.query);
  const ctxFor = (root: InferredType): InferCtx => ({
    mode: compiled.mode,
    compiled,
    root,
    current: root,
    bindings: new Map(),
  });

  // A selected branch that may be MISSING returns null at the top level (ADR-0017).
  const branchShape = (t: InferredType): JqtShape =>
    t.optional ? joinShapes(t.shape, "null") : t.shape;

  // The matched branch: `=`, or the (narrowed) input itself when `=` is absent.
  let matched: JqtShape;
  if (compiled.transform) {
    matched = branchShape(inferExpr(compiled.transform, ctxFor(narrowedRoot)));
  } else {
    matched = inputShape !== undefined ? narrowedRoot.shape : "any";
  }
  if (!compiled.fallback) {
    return matched;
  }
  // With `:`, non-matching documents produce the fallback instead (ADR-0011 §2).
  return joinShapes(matched, branchShape(inferExpr(compiled.fallback, ctxFor(rootType))));
}

export function inferOutputSchema(
  compiled: CompiledQuery,
  inputShape?: JqtShape,
  options: ShapeSchemaOptions = {},
): JsonObject {
  return shapeToJsonSchema(inferOutput(compiled, inputShape), {
    role: "out",
    ...options,
  });
}
