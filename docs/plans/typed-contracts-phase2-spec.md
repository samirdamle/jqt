# Phase 2 Spec & TDD Plan — Compile-Time Contracts & Opt-In Runtime Guards

> **Syntax note (2026-12-26):** This plan was written before [ADR-0011](../adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) and [ADR-0013](../adr/0013-logical-and-or-symbols.md). Read `>` as the `=` transform, the `=` projection as the `...` spread, `=` equality as `==`, `&` / `|` as `&&` / `||`, and `$if` as the conditional `{ "?", "=", ":" }`. The `?` → `>` flow narrowing it describes is now `?` → `=`, and also applies to nested conditionals.

- **Status:** Ready for TDD implementation
- **Date:** 2026-12-20
- **Authoritative ADR:** [ADR-0010](../adr/0010-typed-contracts-and-shapes.md)
- **Prerequisite:** [Phase 1 (`shapes.ts`)](typed-contracts-phase1-spec.md) (merged in PR #35)
- **Scope:** `@jqt/core` only (zero changes to `docs/spec/jqt-v1.schema.json`, zero new runtime dependencies)

---

## 1. Objective

Deliver **Phase 2** of ADR-0010:

1. Accept optional `in` and `out` contracts in `compile(query, options)` (supporting both JQT Shapes and Draft 2020-12 JSON Schemas).
2. Warn on unknown `@path` references against `in` via `compiled.diagnostics[]`.
3. Fail compilation with `CONTRACT_ERROR` (`phase: "validate"`) on `out` contract mismatches (and proven input-type mismatches on built-in calls).
4. Add zero-overhead, opt-in runtime boundary validation (`validateInput`, `validateOutput`) using a tiny Draft 2020-12 subset validator with zero extra dependencies.

---

## 2. Files to Create or Modify

| File | Action | Purpose |
|---|---|---|
| `packages/core/src/errors.ts` | Edit | Add `"CONTRACT_ERROR"` to `ErrorCode` |
| `packages/core/src/types.ts` | Edit | Add `ContractSchema`, `Diagnostic`, `DiagnosticCode`, extend `JqtOptions` and `CompiledQuery` |
| `packages/core/src/contracts.ts` | Create | `fromJsonSchema`, `validateAgainstSchema`, static path warnings, static `$out` assignability check |
| `packages/core/src/compiler.ts` | Edit | Wire `in`/`out`/`validateInput`/`validateOutput` options into `compile()` and run static checks |
| `packages/core/src/evaluator.ts` | Edit | Execute opt-in boundary validation when `validateInput` / `validateOutput` are `true` |
| `packages/core/src/index.ts` | Edit | Re-export `fromJsonSchema`, `validateAgainstSchema`, `ContractSchema`, `Diagnostic`, `DiagnosticCode` |
| `packages/core/tests/contracts.test.ts` | Create | Full TDD unit, narrowing, gradual-typing, runtime-guard, stream, and `fast-check` tests |

No changes to `docs/spec/jqt-v1.schema.json`. Existing unannotated `compile(query)` calls stay 100% compatible.

---

## 3. Public API & Type Additions

### 3.1 `packages/core/src/errors.ts`

Add `"CONTRACT_ERROR"` to `ErrorCode`:

```ts
export type ErrorCode =
  | ...
  | "EXTENSION_ERROR"
  | "CONTRACT_ERROR";
```

### 3.2 `packages/core/src/types.ts`

```ts
export type ContractSchema = JqtShape | JsonObject;

export type DiagnosticCode =
  | "UNKNOWN_INPUT_PATH"
  | "UNSUPPORTED_SCHEMA_KEYWORD";

export interface Diagnostic {
  readonly code: DiagnosticCode;
  readonly severity: "warning";
  readonly path: string;
  readonly message: string;
}

export interface JqtOptions {
  readonly mode?: Mode;
  readonly budgets?: Partial<Budgets>;
  readonly packs?: readonly PackName[];
  readonly extensions?: ExtensionRegistry;
  /** Input contract (JQT Shape or Draft 2020-12 JSON Schema). Defaults open. */
  readonly in?: ContractSchema;
  /** Output contract (JQT Shape or Draft 2020-12 JSON Schema). Defaults closed. */
  readonly out?: ContractSchema;
  /** Validate input docs against `in` during evaluate(). Default: false. */
  readonly validateInput?: boolean;
  /** Validate matched outputs against `out` during evaluate(). Default: false. */
  readonly validateOutput?: boolean;
}

export interface CompiledQuery {
  readonly version: "1.0";
  readonly mode: Mode;
  readonly budgets: Budgets;
  readonly packs: ReadonlySet<PackName>;
  readonly query: QueryAst | undefined;
  readonly adaptation: AdaptationAst | undefined;
  readonly extensions: ExtensionRegistry;
  readonly diagnostics: readonly Diagnostic[];
  readonly inputSchema?: JsonObject;
  readonly outputSchema?: JsonObject;
  readonly validateInput: boolean;
  readonly validateOutput: boolean;
}
```

### 3.3 `packages/core/src/contracts.ts`

```ts
export function fromJsonSchema(schema: JsonObject): JqtShape;
export function validateAgainstSchema(
  value: JsonValue,
  schema: JsonObject,
  path?: string,
): { readonly ok: true } | { readonly ok: false; readonly path: string; readonly message: string };
```

---

## 4. Contract Normalization (JQT Shape vs. JSON Schema)

### Avoid `"type"` Field-Name Ambiguity

Real-world JSON records frequently contain a field named `"type"` (for example, `{ "type": "string", "id": "number" }`). Auto-detection **must not** treat `"type"` alone as a JSON Schema marker.

Auto-detect a `ContractSchema` object as **JSON Schema Draft 2020-12** only when a Draft 2020-12 keyword also matches its JSON Schema value shape (so domain fields like `{ "type": "string" }` and `{ "items": [{ "name": "string" }] }` stay JQT Shapes):

- `$schema`
- `properties` (plain object whose values are objects or booleans)
- `required` (array of strings)
- `additionalProperties` (boolean or plain object)
- `items` (plain object, **not** an array)
- `enum` (array)

Otherwise treat it as a **JQT Shape** and lower it with `shapeToJsonSchema(shape, { role })`.

To pass a bare JSON Schema without those markers (for example, `{ "type": "string" }`), convert it explicitly with `fromJsonSchema(schema)`.

### Supported Draft 2020-12 Subset

- `$schema` (ignored during runtime validation)
- `type` (`"string" | "number" | "boolean" | "null" | "array" | "object"` or array of those)
- `enum` (array of finite JSON primitives)
- `items` (single object schema)
- `properties` (map of property schemas)
- `required` (array of required property names)
- `additionalProperties` (`boolean` or object schema)

If an input JSON Schema contains an unsupported keyword (such as `oneOf`, `allOf`, `anyOf`, `$ref`, `pattern`, `minimum`), emit a `Diagnostic` with code `"UNSUPPORTED_SCHEMA_KEYWORD"` and widen that sub-schema to `"any"` rather than crashing or silently misvalidating.

*(Keeps `@jqt/core` dependency-free and edge/browser safe.)*

---

## 5. Static Checking Rules (`compile()`)

Run static checks after parsing/validating `?` and `>`, and before returning `CompiledQuery`:

### 5.1 Unknown `$in` Paths → `diagnostics[]` Warning

Walk every path reference in `compiled.query`, `compiled.adaptation.projection` (`pick` / `rename` sources), and `compiled.adaptation.entries`:

- Skip lexical `as` / `acc` bindings for their bound root segment (still inspect sub-paths when the bound element shape is a closed object without `"*"`).
- Resolve `@@` paths against the root `in` shape.
- When resolving a static key segment on a known object shape **without** wildcard `"*"`, if the key is absent: push `{ code: "UNKNOWN_INPUT_PATH", severity: "warning", path: errPath, message: ... }` into `compiled.diagnostics`.
- Never throw for unknown `$in` paths (per ADR-0010 Decision 4).

### 5.2 Proven Input-Type Mismatch → `CONTRACT_ERROR` (`phase: "validate"`)

When `in` is provided and an expression passes a **proven incompatible** static type to a built-in operator or function (e.g., `$subtract: ["@email", 1]` where `email: "string"`, or `$uppercase: "@price"` where `price: "number"`), throw `CONTRACT_ERROR` at `errPath`.

Scope carefully to unambiguous mismatches only:
- Arithmetic (`$add`, `$subtract`, `$multiply`, `$divide`, `$modulo`, `$abs`, `$round`): reject proven non-`number`.
- String ops (`$concat`, `$uppercase`, `$lowercase`, `$mask`, `$substring`, `$replace`): reject proven non-`string`.
- Array ops (`$map`, `$filter`, `$reduce`, `$find`, `byCall`, `$sum`, `$mean`, `$uniq`, `$compact`): reject proven non-array.

Skip `"any"` and optional/unknown values so gradual typing stays frictionless.

### 5.3 Output Compatibility Check (`inferred` vs. `out`) → `CONTRACT_ERROR`

Compute `inferred = inferOutput(compiled, inputShape)` (reusing Phase 1, including `?` → `>` flow narrowing and `lenient` optionality!).

Validate `checkAssignable(inferred, declaredOut, path)`:

| Case | Result |
|---|---|
| Required key in `out` is absent from `inferred` (and `inferred` is closed) | `CONTRACT_ERROR` |
| Required key in `out` is inferred as optional (`?`) | `CONTRACT_ERROR` |
| Non-null key in `out` is inferred as nullable (`T\|null` or `$enum` containing `null`) | `CONTRACT_ERROR` |
| `inferred` primitive/array/object conflicts with `out` (e.g., `"string"` vs. `"number"`) | `CONTRACT_ERROR` |
| `inferred` is `$enum` with a value outside `out`'s `$enum` or primitive type | `CONTRACT_ERROR` |
| `inferred` has extra key when `out` is closed (`additionalProperties: false`, default) | `CONTRACT_ERROR` |
| `inferred` is `"any"` (or `"any"` with optional matching `out`) | Pass (gradual typing) |
| Extra key on `inferred` when `out` has `$open: true` or matching `"*"` | Pass |

Also check: when `validateInput: true` without `in`, or `validateOutput: true` without `out`, throw `SCHEMA_ERROR` (`phase: "validate"`) so misconfiguration fails fast.

---

## 6. Opt-In Runtime Validation (`evaluate()`)

1. If `compiled.validateInput && compiled.inputSchema`:
   - Validate `doc` **after** `validateJsonValue(doc, "$")` and **before** evaluating `?` or `>`.
   - On failure: throw `JqtError("CONTRACT_ERROR", "eval", failure.path, failure.message)`.
2. If `compiled.validateOutput && compiled.outputSchema` and query matched:
   - Validate `output` **after** `evalAdaptation` and **before** returning `{ kind: "match", ... }`.
   - On failure: throw `JqtError("CONTRACT_ERROR", "eval", failure.path, failure.message)`.
3. When both flags are `false` (default): **zero runtime overhead**.
4. `evaluateMany`, `evaluateStream`, and `createJqtTransformStream` inherit this automatically because all three delegate to `evaluate()`.

Note on `validateOutput` when `query` does **not** match (`kind: "noMatch"`): do not run output validation, because no output was produced.

---

## 7. TDD Execution Plan (`packages/core/tests/contracts.test.ts`)

1. **Red → Green 1: `fromJsonSchema` & `validateAgainstSchema`**
   - Convert primitives, nullable `type` arrays, `enum`, `items`, `properties`, `required`, `additionalProperties` (`true`, `false`, schema).
   - Confirm `{ type: "string", id: "number" }` stays treated as a JQT Shape, not a JSON Schema.
   - Confirm unsupported keywords (`oneOf`, `$ref`, `pattern`) emit `UNSUPPORTED_SCHEMA_KEYWORD` warning and widen to `"any"`.
   - Validate payloads against all rules, including own-key safety (never trust inherited prototype keys).
2. **Red → Green 2: Static `$in` path warnings & proven input mismatches**
   - Typo `@usr.emial` warns in `compiled.diagnostics[]` with code `"UNKNOWN_INPUT_PATH"` and does NOT throw.
   - Wildcard `{ "*": "any" }` suppresses unknown-key warnings.
   - `as` / `acc` bindings check sub-paths without false-positive warnings on the binding name.
   - Proven mismatches (`$subtract: ["@email", 1]`, `$uppercase: "@price"`, `$map` on `"string"`) throw `CONTRACT_ERROR`.
   - Unproven / `"any"` inputs pass silently (gradual typing).
3. **Red → Green 3: Static `$out` compatibility & flow narrowing**
   - Matching contract passes (including `$coalesce` narrowing and `?` → `>` narrowing!).
   - Missing required key, `$if` without `else` on required field, nullable on non-null field, wrong type, `$enum` overflow, and extra leaked key on closed `$out` all throw `CONTRACT_ERROR`.
   - Open `$out` (`$open: true`) allows extra keys.
   - `lenient` mode flags unproven fallible expression as optional and fails required `$out`.
   - `validateInput: true` without `in` (and `validateOutput: true` without `out`) throws `SCHEMA_ERROR`.
4. **Red → Green 4: Opt-in runtime boundary validation**
   - `validateInput: true` rejects invalid docs with `CONTRACT_ERROR` (`phase: "eval"`).
   - `validateOutput: true` rejects mismatched runtime output (e.g., via dynamic `$ext.*` returning wrong type or unproven `lenient` omission) with `CONTRACT_ERROR` (`phase: "eval"`).
   - `noMatch` skips output validation.
   - `evaluateMany` and `evaluateStream` propagate `CONTRACT_ERROR`.
   - Property test (`fast-check`): generated valid docs matching `in` never trigger `validateInput` errors; compiled query with valid `$out` passes both static check and `validateOutput`.
5. **Gate:** Run `pnpm format && pnpm check` (Biome lint, build, typecheck, Vitest coverage ≥80% across lines, branches, functions, statements).

---

## 8. Non-Goals (Deferred to Phase 3)

- Embedded `$in` / `$out` keys inside `application/jqt+json` documents (v1.1/v2 spec change)
- CLI commands (`jqt check`, `jqt schema`)
- Playground live `Output Type` panel in the `Check` tab
- Structured `args` / `returnsShape` fields in `stdlib-v1.json` and `pack-stats-v1.json`
- Full JSON Schema Draft 2020-12 keyword coverage (`oneOf`, `allOf`, `$ref`, `pattern`, `format`, numeric bounds)
