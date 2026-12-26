# JQT Typed Contracts & Simple Schema Strategy

> **Syntax note (2026-12-26):** This plan was written before [ADR-0011](../adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) and [ADR-0013](../adr/0013-logical-and-or-symbols.md). Read `>` as the `=` transform, the `=` projection as the `...` spread, `=` equality as `==`, `&` / `|` as `&&` / `||`, and `$if` as the conditional `{ "?", "=", ":" }`. The `?` → `>` flow narrowing it describes is now `?` → `=`, and also applies to nested conditionals.

- **Status:** Accepted (see [ADR-0010](../adr/0010-typed-contracts-and-shapes.md))
- **Date:** 2026-12-20
- **Related specs & ADRs:** [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md), [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md), [ADR-0008](../adr/0008-spec-v1-hardening-and-api-contract.md), [ADR-0010](../adr/0010-typed-contracts-and-shapes.md), [`01-grammar-and-paths.md`](../spec/01-grammar-and-paths.md), [`02-operators-and-semantics.md`](../spec/02-operators-and-semantics.md), [`stdlib-v1.json`](../spec/stdlib-v1.json)

---

## 1. Executive Summary

GraphQL solves typed API contracts well, yet JQT should **not** copy GraphQL SDL or TypeScript's type system. Developers find TypeScript overwhelming because it models an arbitrary, mutable, higher-order programming language.

JQT has a major structural advantage: it is a **pure, declarative JSON-in → JSON-out pipeline** with a closed 7-kind value domain (`MISSING`, `null`, `boolean`, `number`, `string`, `array`, `object`) and a machine-readable stdlib manifest (`stdlib-v1.json`) that already lists return types.

**Strategy in one sentence:**

> Add an optional, ultra-minimal JSON-native **Shape** syntax (~6 primitives, `?`, `|null`) that compiles losslessly to **JSON Schema Draft 2020-12**, start with **zero-annotation output inference** from `>`, and delegate TypeScript/Python/Go/OpenAPI codegen to existing JSON Schema tooling.

---

## 2. Design Principles (and Anti-Goals)

### Principles

1. **Zero ceremony first.** Unannotated JQT v1.0 queries stay valid forever. Output shapes are inferred automatically wherever possible.
2. **One syntax, one mental model.** Shapes are plain JSON, just like JQT queries. A developer can learn the entire type syntax in 60 seconds.
3. **Preserve JQT's crown jewel.** Distinguish **required**, **optional (`MISSING` allowed)**, and **nullable (`null` allowed)** with two tiny markers: `?` and `|null`.
4. **Never invent a competing schema standard.** **JSON Schema Draft 2020-12** remains the canonical interchange format and runtime validator. JQT Shapes are concise human-friendly sugar that lowers cleanly to Draft 2020-12.
5. **Static checking catches bugs early; runtime checks stay opt-in.** Check `@path` typos, operator mismatches, and `$out` compatibility at `compile()` time. Validate actual payloads only when explicitly requested.
6. **Zero grammar bloat in v1.0.** Ship inference and API-level contracts in `@jqt/core` first before touching `jqt-v1.schema.json`.

### Explicit Anti-Goals (What We Ban)

To guarantee JQT never turns into TypeScript, the type system **will not** include:

- Generics (`<T>`, `Map<K, V>`)
- Conditional types (`T extends U ? X : Y`)
- Mapped types or template-literal types
- Arbitrary algebraic unions of objects (`A | B | C`) in v1
- User-defined recursive type graphs or type-level functions
- Implicit coercion (a contract checks values, never mutates them)
- Mandatory annotations to run a query

Keeping these out ensures type checking stays **linear-time, decidable, total, and portable** across TypeScript, Go, Rust, and Python runtimes.

---

## 3. The Minimal JQT Shape Syntax

The entire surface fits in a single table:

| Meaning | JQT Shape | Lowered JSON Schema (Draft 2020-12) |
|---|---|---|
| Required string | `"string"` | `{ "type": "string" }` |
| Required number (finite) | `"number"` | `{ "type": "number" }` |
| Required boolean | `"boolean"` | `{ "type": "boolean" }` |
| Explicit null only | `"null"` | `{ "type": "null" }` |
| Any present JSON value | `"any"` | `{}` (key in `required`) |
| Required, nullable | `"string\|null"` | `{ "type": ["string", "null"] }` |
| Optional (`MISSING` allowed) | `"key?": "string"` | Key omitted from `required`; property `{ "type": "string" }` |
| Optional & nullable | `"key?": "string\|null"` | Key omitted from `required`; property `{ "type": ["string", "null"] }` |
| Array of type | `["number"]` | `{ "type": "array", "items": { "type": "number" } }` |
| Object with known keys | `{ "id": "string" }` | `{ "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }` |
| Record / dynamic map | `{ "*": "number" }` | `{ "type": "object", "additionalProperties": { "type": "number" } }` |
| Exact literal / enum | `{ "$enum": ["DEV", "OPS"] }` | `{ "enum": ["DEV", "OPS"] }` |

### Open vs. Closed Defaults (Real-World JSON Ergonomics)

- **Input shapes (`$in`) are open by default** (`additionalProperties: true`). Production JSON payloads add fields constantly. Adding an unrelated upstream field must not break a query.
- **Output shapes (`$out`) are closed by default** (`additionalProperties: false`). An API output contract promises *exactly* these fields, preventing accidental leaks (for example, unmasked PII).
- Optional escape hatch: `"$closed": true` on an input object (or `"$open": true` on an output object) when a team needs the opposite.

### Why `MISSING` ≠ `null` Matters Here

GraphQL merges missing and null into nullable schema fields. JSON Schema splits optionality (`required: [...]`) away from property types (`type: ["string", "null"]`), making hand-written schemas verbose.

JQT Shape unifies them cleanly in the property itself:

| Declaration | `MISSING` | `null` | `"ada"` |
|---|---|---|---|
| `"name": "string"` | Fail | Fail | Pass |
| `"name?": "string"` | Pass | Fail | Pass |
| `"name": "string\|null"` | Fail | Pass | Pass |
| `"name?": "string\|null"` | Pass | Pass | Pass |

One character (`?`) and one suffix (`|null`) encode all four states unambiguously.

> **Edge case — field names ending in `?`:** Rare literal keys ending in `?` can use a clean escape (`"\\?"`) or the full JSON Schema form passed via `compile(query, { input })`.

---

## 4. Three-Layer Progressive Architecture

```mermaid
flowchart LR
  subgraph L0["Layer 0: Zero Annotations"]
    Q["JQT Query (?) and (>)"] --> INF["inferOutput()"]
    STD["stdlib-v1.json + packs"] --> INF
    INF --> OUT0["Inferred Output Shape"]
  end

  subgraph L1["Layer 1: Optional Contracts"]
    IN["Input Shape or JSON Schema"] --> CHK["Static Check at compile()"]
    Q --> CHK
    OUT["Output Shape or JSON Schema"] --> CHK
    CHK --> COMP["CompiledQuery (diagnostics + optional runtime guards)"]
  end

  subgraph L2["Layer 2: Ecosystem Projection"]
    OUT0 --> JS["JSON Schema Draft 2020-12"]
    COMP --> JS
    JS --> ECO["TypeScript .d.ts / OpenAPI 3.1 / Pydantic / Go structs"]
  end
```

### Layer 0 — Automatic Output Inference (Zero User Syntax)

Because `>` is declarative and every built-in function declares a `returns` signature, JQT can infer a useful output contract **without any type annotations**:

- Literals: `"active"` → `"string"`, `42` → `"number"`, `true` → `"boolean"`, `null` → `"null"`.
- Known functions from `stdlib-v1.json` / `pack-stats-v1.json`:
  - `$mask`, `$concat`, `$uppercase`, `$lowercase`, `$date`, `$string` → `"string"`
  - `$subtract`, `$add`, `$multiply`, `$divide`, `$sum`, `$size` → `"number"`
  - `$has`, `$boolean`, `$includes` → `"boolean"`
  - `$mean`, `$stats.median` → `"number"` (optional / `MISSING` on empty input in lenient or empty array)
- Simple polymorphic rules (small fixed table, **not** general generics):
  - `$if { when, then, else }` → join of `then` and `else` (if `else` omitted → optional).
  - `$coalesce [a, b, ...]` → non-null union of args; becomes **required** if any arg is guaranteed non-`MISSING`, non-`null`.
  - `$map { input: [T], as, value: U }` → `[U]`.
  - `$filter { input: [T], as, where }` → `[T]`.
  - `$array [a, b]` → `[join(a, b)]` (or `["any"]` if mixed).
- Copy projection `"=": ["first_name", "price"]`: inherits exact types and optionality from the input shape (or `"any"` if no input shape is provided).
- Dynamic escapes (`$get` with non-literal path, unknown `$ext.*` without declared signature): gracefully widen to `"any"` (or optional `"any"`). Never fail valid queries.

### Layer 1 — Static Checking & Opt-In Boundary Validation

When a developer supplies an input and/or output contract, `compile()` performs fast static checks:

1. **Path existence (`@ref`):** If input shape is closed or known, flag references to nonexistent fields (catches typos like `@usr.emial` before runtime).
2. **Operator compatibility:** Flag impossible comparisons or math (e.g., `$subtract: ["@email", 1]` when `email: "string"`).
3. **Minimal `?` → `>` flow narrowing (4 rules only):**
   - `{"x": {"$exists": true}}` → `x` is non-`MISSING` in `>`.
   - `{"x": {"=": <literal>}}` (non-`null`) → `x` has that literal's type and is non-`MISSING`, non-`null`.
   - `{"x": {"!=": null}}` → `x` is non-`MISSING` and non-`null` (per ADR-0004, `MISSING != null` is `false`!).
   - `{"x": {"$gt" | "$gte" | "$lt" | "$lte": <number|string>}}` → `x` is that type (`number` or `string`) and non-`MISSING`, non-`null`.
   - Only applied to top-level guaranteed conjunctions (`?` root or `&` branches). No SAT solver, no CFG, no complexity explosion.
4. **Output compatibility:** Verify that the inferred output satisfies `$out`:
   - Missing required key → error.
   - Wrong primitive kind → error.
   - Inferred optional key assigned to required `$out` key (e.g. `$if` without `else`) → error.
   - Inferred nullable key assigned to non-null `$out` key → error.
   - Extra key in `>` when `$out` is closed → error.
5. **Opt-in runtime guards:** `validateInput: true` / `validateOutput: true` execute compiled Draft 2020-12 checks at the boundary only (zero overhead when disabled).

### Layer 2 — Typed API Contracts via Standard Ecosystem Tooling

Do **not** build TypeScript, Python, or Go code generators inside `@jqt/core`.

Instead, JQT emits **JSON Schema Draft 2020-12** from:
- Any JQT Shape (`shapeToJsonSchema(shape)`), and
- Any inferred query output (`inferOutputSchema(compiled, inputSchema?)`).

Teams then plug that standard JSON Schema into tools they already use:
- **TypeScript:** `json-schema-to-typescript` or `@jqt/core` type inference helper
- **REST / API docs:** OpenAPI 3.1 (natively uses Draft 2020-12)
- **Python:** `datamodel-code-generator` (Pydantic / TypedDict)
- **Go / Rust:** `go-jsonschema` / `typify`

One tiny shape layer gives JQT **multi-language typed API contracts** with near-zero maintenance cost.

---

## 5. End-to-End Example

### Query with Optional Embedded Shapes (Target v1.1/v2 Form)

```json
{
  "$version": "1.0",
  "$in": {
    "first_name": "string",
    "price": "number",
    "cost": "number",
    "email": "string",
    "nickname?": "string|null"
  },
  "$out": {
    "first_name": "string",
    "margin": "number",
    "email": "string",
    "display_name": "string"
  },
  "?": {
    "price": {
      "$gt": "@cost"
    }
  },
  "=": {
    "...": [
      "first_name"
    ],
    "margin": {
      "$subtract": [
        "@price",
        "@cost"
      ]
    },
    "email": {
      "$mask": {
        "value": "@email",
        "keepStart": 2,
        "keepEnd": 4
      }
    },
    "display_name": {
      "$coalesce": [
        "@nickname",
        "@first_name"
      ]
    }
  }
}
```

### What the Static Checker Proves at Compile Time

| Output field | Source in `>` | Inferred | Declared `$out` | Result |
|---|---|---|---|---|
| `first_name` | `"=": ["first_name"]` | `"string"` | `"string"` | Pass |
| `margin` | `$subtract(["@price", "@cost"])` | `"number"` | `"number"` | Pass |
| `email` | `$mask("@email", ...)` | `"string"` | `"string"` | Pass |
| `display_name` | `$coalesce(["@nickname", "@first_name"])` | `"string"` (2nd arg guarantees non-`MISSING`, non-`null`) | `"string"` | Pass |

If someone removes `"@first_name"` from `$coalesce`, static checking catches the contract break immediately:

```json
{
  "code": "CONTRACT_ERROR",
  "phase": "validate",
  "path": ">.display_name",
  "message": "Output requires non-null string, but expression may be MISSING or null."
}
```

*(Note: Adding `"CONTRACT_ERROR"` to `ErrorCode` is a minor additive change; or we can introduce a separate `diagnostics` array for advisory checks like unknown-field warnings on open `$in` shapes.)*

---

## 6. How This Compares to GraphQL and TypeScript

| Dimension | GraphQL SDL | TypeScript | JQT Shapes |
|---|---|---|---|
| Syntax | Custom SDL string | Full programming type language | Plain JSON (~6 primitives, `?`, `|null`) |
| Learning curve | Medium (resolvers, SDL, nullability) | High (generics, conditional/mapped types) | Low (~60 seconds) |
| Missing vs. `null` | Conflated into nullable | `undefined` vs. `null` (requires `strictNullChecks`) | Built in (`?` vs. `|null`) |
| Query validation | Against server schema | Compile-time TypeScript compiler | Static at `compile()`, zero server needed |
| Standard interchange | GraphQL introspection | TS-only (`.d.ts`) | JSON Schema Draft 2020-12 |
| Multi-language codegen | Strong | TS-only | Free via JSON Schema ecosystem |
| Client-server fetching | Yes (built for it) | No | No (orthogonal to transport) |

---

## 7. API & Spec Integration (Non-Breaking First)

### Do NOT Break `jqt-v1.schema.json` Today

`jqt-v1.schema.json` sets `"additionalProperties": false` at the document root, allowing only `$version`, `?`, and `>`. Adding `$in` / `$out` directly would break strict v1.0 validators.

### Recommended Delivery Path

| Phase | Deliverable | Breaking? | Value |
|---|---|---|---|
| **Phase 1: Inference** | Export `inferOutput(compiled, inputShape?)` and `shapeToJsonSchema(shape)` in `@jqt/core`. Show live inferred output schema in the playground. | No | Instant typed visibility for **every** existing query with zero syntax changes. |
| **Phase 2: Compile-Time Contracts** | Extend `compile(query, { in?, out?, validateInput?, validateOutput? })`. Accept either JQT Shapes or Draft 2020-12 JSON Schemas. Warn on unknown `$in` paths, fail with `CONTRACT_ERROR` on `$out` mismatches, expose warnings in `diagnostics[]`, and add opt-in boundary validation. | No | Full GraphQL-like contract safety without touching query JSON format. |
| **Phase 3: CLI, Extensions & Embedded `$in`/`$out`** | Add `jqt check --in --out` and `jqt schema`. Allow extension packs (`$stats.*`, custom `$ext.*`) to declare input/output shapes in their manifests. Propose optional `$in`/`$out` for JQT v1.1/v2 spec. | Minor/v2 (additive) | Portable self-contained contracts inside `application/jqt+json` files. |

---

## 8. Key Edge Cases & SOTA Recommendations

1. **Extension manifest upgrade (`stdlib-v1.json`, `pack-stats-v1.json`):**
   - Current manifests list `"returns": "number|MISSING"` as a string. Add an optional structured `"args"` / `"returnsShape"` field (keeping `"returns"` intact for backwards compatibility). That keeps one single source of truth for runtime validation, static inference, editor hover docs, and playground UI.
2. **Distinguish `lenient` vs. `strict` in inference:**
   - In `strict` mode, `$subtract: ["@price", "@cost"]` either returns `"number"` or throws `TYPE_ERROR`.
   - In `lenient` mode, the same expression may return `MISSING` if inputs are wrong. So when `input` types are **unproven**, `lenient` mode should mark the inferred output field as optional (`?`) unless the input shape guarantees `"number"`. This avoids lying to API consumers!
3. **Gradual typing and warnings vs. errors:**
   - Unknown paths on an **open** `$in` shape should emit a **warning** (not block compilation), because upstream JSON legitimately adds fields.
   - Missing required fields or mismatched types in `$out` should emit an **error** (`CONTRACT_ERROR`).
4. **Dynamic keys and `$groupBy` / `$keyBy` / `$countBy`:**
   - `$countBy` → `{ "*": "number" }`.
   - `$groupBy` → `{ "*": [T] }` (when input is `[T]`).
   - `$keyBy` → `{ "*": T }` (when input is `[T]`).
   - `$object` with static literal keys → exact object shape; with dynamic keys → `{ "*": V }`.
5. **AI / Agent synergy (major practical upside):**
   - Because JQT queries and JQT Shapes are both plain JSON, LLMs using structured outputs can generate a query and its contract reliably. Static checking in `compile()` deterministically catches hallucinated `@field` names, type errors, and missing `$if.else` branches before any data runs.
6. **Keep `$stats.describe` precise:**
   - In `pack-stats-v1.json`, `$stats.describe` currently says `"returns": "object|MISSING"`. With JQT Shapes, it can declare its exact summary fields (`count`, `min`, `q1`, `median`, `mean`, `q3`, `max`, `iqr`, `range`, `variance?`, `stdDev?`) with zero extra effort.
7. **Deterministic playground UX:**
   - Showing inferred output shapes live in the playground's `Check` tab lets users see typed contracts *working automatically* before they ever write a single type annotation.

---

## 9. Settled Decisions (ADR-0010)

All four design decisions were accepted on 2026-12-20 and recorded in [ADR-0010](../adr/0010-typed-contracts-and-shapes.md):

1. **Contract naming:** Use `$in` and `$out` (short, mirrors `?` and `>`).
2. **Default strictness on `compile()`:** Warn on unknown `$in` paths by default; fail with errors on `$out` mismatches by default.
3. **Embedded syntax timeline:** Ship Phase 1–2 via `compile()` options first (keep `jqt-v1.schema.json` unchanged). Consider optional embedded `$in` / `$out` keys in JQT v1.1 or v2.
4. **Error representation:** Add `"CONTRACT_ERROR"` to `ErrorCode` (`errors.ts`) for static `$out` failures, and put warnings in a separate `diagnostics[]` list on `CompiledQuery`.
