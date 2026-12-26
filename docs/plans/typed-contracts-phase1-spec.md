# Phase 1 Spec & TDD Plan — JQT Shapes (`shapeToJsonSchema` & `inferOutput`)

> **Syntax note (2026-12-26):** This plan was written before [ADR-0011](../adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) and [ADR-0013](../adr/0013-logical-and-or-symbols.md). Read `>` as the `=` transform, the `=` projection as the `...` spread, `=` equality as `==`, `&` / `|` as `&&` / `||`, and `$if` as the conditional `{ "?", "=", ":" }`. The `?` → `>` flow narrowing it describes is now `?` → `=`, and also applies to nested conditionals.

- **Status:** Ready for TDD implementation
- **Date:** 2026-12-20
- **Authoritative ADR:** [ADR-0010](../adr/0010-typed-contracts-and-shapes.md)
- **Strategy doc:** [`typed-contracts-strategy.md`](typed-contracts-strategy.md)
- **Scope:** `@jqt/core` only (zero changes to `jqt-v1.schema.json`, zero changes to `compile()` runtime behavior, zero new dependencies)

---

## 1. Objective

Deliver **Phase 1** of ADR-0010:

1. Validate and lower minimal **JQT Shapes** to **JSON Schema Draft 2020-12** (`shapeToJsonSchema`).
2. Infer output shapes automatically from any compiled JQT query with zero user annotations (`inferOutput`, `inferOutputSchema`).
3. Keep all existing JQT v1.0 queries, schemas, and `compile()` signatures 100% unchanged.

---

## 2. Files to Create or Modify

| File | Action | Purpose |
|---|---|---|
| `packages/core/src/shapes.ts` | Create | Shape types, validator, Draft 2020-12 lowering, and static output inference engine |
| `packages/core/src/index.ts` | Edit | Re-export `shapeToJsonSchema`, `inferOutput`, `inferOutputSchema`, and shape types |
| `packages/core/tests/shapes.test.ts` | Create | TDD unit, flow-narrowing, mode-parity, conformance-sweep, and `fast-check` soundness tests |

No changes to `packages/core/src/compiler.ts`, `packages/core/src/evaluator.ts`, `packages/core/src/errors.ts`, or `docs/spec/jqt-v1.schema.json` in Phase 1.

*(Adding `CONTRACT_ERROR` and `diagnostics[]` belongs to Phase 2.)*

---

## 3. Public API & Types (`packages/core/src/shapes.ts`)

```ts
import type { CompiledQuery } from "./types.js";
import type { JsonObject, JsonPrimitive } from "./values.js";

export type ShapePrimitive = "string" | "number" | "boolean" | "null" | "any";
export type ShapeScalar =
  | ShapePrimitive
  | "string|null"
  | "number|null"
  | "boolean|null"
  | "any|null";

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

export function shapeToJsonSchema(shape: JqtShape, options?: ShapeSchemaOptions): JsonObject;
export function inferOutput(compiled: CompiledQuery, inputShape?: JqtShape): JqtShape;
export function inferOutputSchema(
  compiled: CompiledQuery,
  inputShape?: JqtShape,
  options?: ShapeSchemaOptions,
): JsonObject;
```

### Internal Representation

Use an internal tagged descriptor to keep `MISSING` (optionality) separate from `null` (nullability) during inference without polluting the public JSON shape format:

```ts
interface InferredType {
  readonly kind: "shape";
  readonly shape: JqtShape;
  readonly optional: boolean; // true means MISSING is possible
}
```

When converting an object's fields back into a public `ShapeObject`:
- If `field.optional === true`, emit the key with a trailing `?` (escaping a literal trailing `?` as `\?`).
- If `field.optional === false`, emit the key as-is.

---

## 4. `shapeToJsonSchema` Specification

### Validation Rules (Fail-Fast with `JqtError`, `phase: "validate"`)

| Invalid input | Error code |
|---|---|
| Unknown string primitive (e.g. `"int"`, `"date"`, `"string\|number"`) | `SCHEMA_ERROR` |
| Forbidden key (`__proto__`, `constructor`, `prototype`) at any object depth | `FORBIDDEN_KEY` |
| Empty `$enum` array or non-primitive element inside `$enum` | `SCHEMA_ERROR` |
| `$enum` mixed with other keys on the same object | `SCHEMA_ERROR` |
| Array shape with `length !== 1` (e.g. `[]` or `["string", "number"]`) | `SCHEMA_ERROR` |
| Both `$open: true` and `$closed: true` on the same object | `SCHEMA_ERROR` |
| Non-boolean value for `$open` or `$closed` | `SCHEMA_ERROR` |
| Empty key name (including bare `"?"` with empty base key) | `SCHEMA_ERROR` |

### Lowering Rules (Draft 2020-12)

| JQT Shape | Lowered JSON Schema |
|---|---|
| `"string"` / `"number"` / `"boolean"` / `"null"` | `{ "type": "<primitive>" }` |
| `"any"` | `{}` |
| `"string\|null"` / `"number\|null"` / `"boolean\|null"` | `{ "type": ["<primitive>", "null"] }` |
| `"any\|null"` | `{}` |
| `{ "$enum": [...] }` | `{ "enum": [...] }` |
| `[T]` | `{ "type": "array", "items": lower(T) }` |
| `{ "a": T, "b?": U }` | `{ "type": "object", "properties": { "a": lower(T), "b": lower(U) }, "required": ["a"], "additionalProperties": <default> }` |
| `{ "*": V }` | `{ "type": "object", "additionalProperties": lower(V) }` |
| `{ "a": T, "*": V }` | `{ "type": "object", "properties": { "a": lower(T) }, "required": ["a"], "additionalProperties": lower(V) }` |
| Escaped key `"foo\\?"` | Property name `"foo?"` in `properties` and `required` (or `"foo\\??"` for optional key `"foo?"`) |

### Openness Precedence

1. Explicit `"$closed": true` → `additionalProperties: false`
2. Explicit `"$open": true` → `additionalProperties: true`
3. Explicit `"*"` schema → `additionalProperties: lower(shape["*"])`
4. Fallback by `role`: `"in"` → `true`; `"out"` (default) → `false`

Omit `"required"` when zero keys are required. Emit `"$schema": "https://json-schema.org/draft/2020-12/schema"` at root only when `includeSchemaUri !== false`.

---

## 5. `inferOutput` Specification

### 5.1 Query-Only Documents (`compiled.adaptation === undefined`)

- If `inputShape` is provided, return `narrowShapeByQuery(inputShape, compiled.query)`.
- If `inputShape` is omitted, return `"any"`.

### 5.2 Adaptation Documents (`compiled.adaptation !== undefined`)

Build a root `InferredType` from `inputShape` (default: open `{ "*": "any" }`), apply minimal `?` → `>` flow narrowing, then assemble the output `ShapeObject`:

1. **`ProjectionAst`:**
   - `"none"` → start from empty closed object `{}`.
   - `"all"` → deep-copy fields of narrowed root object (preserve `$open` / `$closed` and `"*"`).
   - `"pick"` → copy each `ParsedPath` from narrowed root, preserving nested structure and optionality.
   - `"rename"` → read each `from` path from narrowed root and place at destination `to` path, preserving optionality.
2. **Explicit `>` entries:**
   - Evaluate each entry's `ExprAst` against `{ root: narrowedRoot, current: narrowedRoot, bindings: new Map() }`.
   - Override any matching key from `ProjectionAst` (matching ADR-0002 precedence).
   - If an explicit entry's inferred shape is statically guaranteed `MISSING` (no reachable value), omit it.

### 5.3 Minimal `?` → `>` Flow Narrowing (4 Rules Only)

Walk only top-level guaranteed conjunctions (`kind === "fields"` directly under `?` root, or recursively inside `kind === "and"`). Never narrow across `or` or `not`.

| Predicate on field path `p` | Narrowing effect on `p` in `>` |
|---|---|
| `{"$exists": true}` | `optional = false` |
| `{"=": <non-null literal>}` | Replace shape with literal's primitive kind (or `$enum`? primitive kind suffices in Phase 1), `optional = false` |
| `{"!=": null}` | Strip `\|null`, `optional = false` (per ADR-0004, `MISSING != null` is `false`) |
| `{"$gt" \| "$gte" \| "$lt" \| "$lte": <number \| string>}` | Narrow to `"number"` or `"string"` (matching literal RHS or known `@ref` RHS), `optional = false` |

Keep narrowing immutable (never mutate the caller's `inputShape`).

### 5.4 `ExprAst` Inference Rules

| AST `kind` | Inference Rule |
|---|---|
| `literal` | `string`/`number`/`boolean`/`null` → primitive; array → `[join(elements)]` (or `["any"]` if empty); object → recursive closed object shape |
| `ref` | Resolve `@@` from `root`, `@` from `current`, named first segment from `bindings` (or `current` if unbound). Dynamic wildcards `[*]` wrap result in array shape `[join(...)]` |
| `array` | Empty → `["any"]`; non-empty → `[join(items)]` (stripping `optional`, since `MISSING` array items are omitted) |
| `object` | Closed object from entries; optional entries emit `key?` |
| `if` | Join `thenExpr` and `elseExpr`. If `elseExpr` is absent, set `optional: true` |
| `map` | Bind `as` to element shape of `input` (or `"any"`). Return `[stripOptional(infer(value))]` |
| `filter` | Return `[elemShape(input)]` (or `["any"]`) |
| `reduce` | Bind `as` to `elemShape(input)` and `acc` to `infer(initial)`. Return `join(infer(initial), infer(value))` |
| `find` | Return `elemShape(input)` with `optional: true` |
| `byCall` | `$countBy` → `{ "*": "number" }`; `$groupBy` → `{ "*": [elemShape] }`; `$keyBy` → `{ "*": elemShape }`; `$uniqBy` / `$sortBy` / `$orderBy` → `[elemShape]` |
| `call` | See §5.5 below |

### 5.5 `call` Function Return Rules

Use a closed lookup table matching `docs/spec/stdlib-v1.json` and `docs/spec/pack-stats-v1.json`:

- **String returning:** `$concat`, `$date`, `$string`, `$mask`, `$uppercase`, `$lowercase`, `$substring`, `$replace` → `"string"`
- **Number returning:** `$number`, `$add`, `$subtract`, `$multiply`, `$divide`, `$modulo`, `$abs`, `$round`, `$sum`, `$size` → `"number"`
- **Optional number (`MISSING` possible on empty array):** `$mean`, `$stats.median`, `$stats.percentile`, `$stats.quantile`, `$stats.variance`, `$stats.stdDev`, `$stats.range`, `$stats.iqr`, `$stats.covariance`, `$stats.correlation` → `"number"`, `optional: true`
- **Boolean returning:** `$has`, `$boolean`, `$includes` → `"boolean"`
- **Array returning:** `$uniq`, `$flatten`, `$chunk`, `$compact` → preserve element shape when known, else `["any"]`
- **Optional array:** `$stats.mode`, `$stats.zScore` → `["number"]`, `optional: true`
- **Stats describe:** `$stats.describe` → `{ count: "number", min: "number", q1: "number", median: "number", mean: "number", q3: "number", max: "number", iqr: "number", range: "number", "variance?": "number", "stdDev?": "number" }`, `optional: true`
- **Special polymorphic rules:**
  - `$literal`: exact literal shape of `arg`
  - `$coalesce`: walk array args left to right, stripping `null` and `MISSING`; stops marking `optional` and `|null` as soon as an arg is guaranteed non-`MISSING` and non-`null`
  - `$get`: static literal `path` → resolve on `input` shape; if `default` present, join non-missing result with `infer(default)`; dynamic `path` → `"any"` (`optional: !hasDefault`)
  - `$set`: immutable copy of `input` object shape with static `path` set to `infer(value)` (or `{ "*": "any" }` if dynamic)
  - `$array`: if array expr, `[join(items)]`; else `[infer(arg)]`
  - `$object`: static literal `[key, value]` pairs → exact closed object; else `{ "*": join(values) }`
  - `$pick` / `$omit`: static `keys` array literal on object shape → exact picked/omitted shape; else `{ "*": "any" }`
  - `$merge`: merge object shapes left to right (later keys override); non-object arg → `{ "*": "any" }`
  - `$min` / `$max`: join of element shape (narrowed to `number` or `string` when proven), `optional: true`
  - `$ext.<ns>.<fn>`: lookup `compiled.extensions.get(name)?.outputType` (`"object"` → `{ "*": "any" }`, `"array"` → `["any"]`, primitives verbatim)

### 5.6 `strict` vs. `lenient` Mode Rule (ADR-0010)

In `mode: "lenient"`, runtime input/type/domain errors return `MISSING` instead of throwing.

- For **always-safe** operations (`$literal`, `$has`, `$string`, `$boolean`, `$size` on known value, etc.), keep `optional` unchanged.
- For **fallible** operations (math, string ops, conversions like `$number`/`$date`, array ops) when the input argument shape is **not statically proven** to match the expected domain, set `optional: true` in `lenient` mode.
- When `inputShape` proves the argument type (e.g. `price: "number"` and `cost: "number"` for `$subtract`), keep `optional: false` in both `strict` and `lenient` modes (except division/modulo, which can still divide by zero in `lenient` mode → `optional: true`).

### 5.7 Shape Join Rule (`join(a, b)`)

Keep joins tiny and predictable (no arbitrary union explosion):

- Same scalar → same scalar.
- `T` and `"null"` (for primitive `T`) → `"T|null"`.
- `T` and `"T|null"` → `"T|null"`.
- Different non-null primitives (e.g., `"string"` and `"number"`) → `"any"` (or `"any|null"` if either is nullable).
- Two arrays `[A]` and `[B]` → `[join(A, B)]`.
- Two objects → intersect required keys; union all keys with mismatched/missing keys marked `?` and joined field shapes.
- `$enum` joined with `$enum` → deduplicated union `$enum`.
- `$enum` joined with primitive matching all enum values → that primitive.
- Fallback → `"any"` (preserving `|null` if either side is nullable).

---

## 6. TDD Execution Plan (`packages/core/tests/shapes.test.ts`)

Write failing tests **first** for each unit, implement the minimal code in `shapes.ts`, then verify before moving to the next unit:

1. **Red → Green 1: `shapeToJsonSchema` validation & lowering**
   - All 5 primitives, nullable forms, `key?`, `key?` + `|null`, escaped `foo\\?`, arrays, nested objects, `{ "*": T }`, mixed object + `"*"`, `$enum`.
   - Open vs. closed defaults (`role: "in"` vs. `"out"`) and explicit `$open` / `$closed` overrides.
   - `includeSchemaUri: true` vs. `false`.
   - Negative tests: `FORBIDDEN_KEY`, invalid primitive, empty `$enum`, non-primitive `$enum`, mixed `$enum`, array length `≠ 1`, conflicting `$open` + `$closed`, bare `"?"`.
2. **Red → Green 2: Core `inferOutput` & `inferOutputSchema`**
   - Query-only document (with and without `inputShape`).
   - Literals, `=` (`true`, pick list, rename map), explicit field override precedence.
   - All `Core` functions (`$literal`, `$if` with/without `else`, `$coalesce`, `$get`, `$has`, `$set`, `$map`, `$filter`, `$reduce`, `$concat`, `$date`, `$number`, `$string`, `$boolean`, `$array`, `$object`, `$mask`).
   - All `Standard` functions and `byCall` forms (`$groupBy`, `$keyBy`, `$countBy`, `$uniqBy`, `$sortBy`, `$orderBy`, `$find`, `$pick`, `$omit`, `$merge`, `$min`, `$max`, `$mean`, `$sum`, `$size`, etc.).
   - `$stats.*` pack (including `$stats.describe` optional `variance?` and `stdDev?`).
   - Custom `$ext.*` descriptor lookup.
3. **Red → Green 3: `?` → `>` flow narrowing & `lenient` mode**
   - All 4 narrowing rules (`$exists: true`, non-`null` `=`, `!= null`, ordering operators).
   - Non-narrowing cases (`|`, `!`, `$exists: false`, `= null`).
   - `strict` vs. `lenient` optionality on unproven vs. proven inputs (and division/modulo).
4. **Red → Green 4: Property-based & conformance sweep**
   - `fast-check`: purity (inputs unchanged) and determinism (identical repeated results).
   - `fast-check`: soundness check — generated valid inputs evaluated against compiled queries produce outputs matching `inferOutputSchema`.
   - Sweep all queries under `conformance/cases/*.json`: assert `inferOutputSchema` succeeds cleanly and emits valid Draft 2020-12 objects for every match case.
5. **Gate:** Run `pnpm check` (Biome lint, `tsc` build, typecheck, Vitest coverage ≥80% across lines, branches, functions, statements).

---

## 7. Non-Goals (Deferred to Phase 2–3)

- Static `@path` typo warnings (`diagnostics[]` on `CompiledQuery`)
- Static `$out` mismatch errors (`CONTRACT_ERROR`)
- Accepting Draft 2020-12 JSON Schema directly as `inputShape`
- Opt-in runtime payload guards (`validateInput` / `validateOutput`)
- CLI commands (`jqt check`, `jqt schema`) and playground `Output Type` panel
- Embedded `$in` / `$out` keys in `jqt-v1.schema.json`
