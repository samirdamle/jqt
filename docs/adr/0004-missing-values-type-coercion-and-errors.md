# ADR-0004: Missing Values, Type Coercion, and Error Policy

- **Status:** Accepted
- **Date:** 2026-12-19
- **Proposal references:** §10.1–§10.4, §13 #10, #14
- **Interview log:** [`docs/interviews/2026-12-19-section-13-design-interview.md`](../interviews/2026-12-19-section-13-design-interview.md)

## Context

JSON has explicit `null` and boolean `false`, plus keys may be absent. JavaScript-style truthiness and implicit coercion cause silent query bugs and data corruption. JQT needs explicit rules for missing values, type comparisons, and error handling.

## Decision

### 1. Missing values (`MISSING` sentinel) (§13 #10)
- Implementations model absence with an internal `MISSING` sentinel distinct from `null` and `false`.
- **In `=` copy/projection:** Missing fields are **omitted** from the output object. Explicit `null` values are **preserved**.
- **In `?` queries:**
  - `{ "x": { "=": null } }` matches explicit `null` only. It does **not** match `MISSING`.
  - `{ "x": { "$exists": false } }` matches `MISSING` only.
  - `{ "x": { "$exists": true } }` matches any present value, including `null` and `false`.
  - Comparisons such as `!=`, `$gt`, `$gte`, `$lt`, `$lte`, `~`, `$in`, and `$contains` on `MISSING` evaluate to `false` (never coerce `MISSING` to `null` or `""`).
- **In `>` expressions:**
  - If an output field expression evaluates to `MISSING`, that key is omitted from the constructed object.
  - `$coalesce` skips both `MISSING` and `null`, returning the first value that is neither.
  - Strict functions that require a typed value (such as `$add` on numbers or `$uppercase` on strings) treat `MISSING` as a type error in strict mode unless handled via `$coalesce`, `$get` (with default), or `$if`.

### 2. Type coercion (§10.2)
- Comparisons are **strict by JSON type**:
  - `"100"` does **not** equal `100`.
  - `false` does **not** equal `0` or `""`.
  - Arrays and objects use deep structural equality (object key order does not matter).
- String ordering comparisons (`$gt`, `$gte`, `$lt`, `$lte`) use **lexical (UTF-8 / code-point) order**. Normalized ISO-8601 date strings (such as `"2002-01-01"`) compare correctly lexically.
- Ordering comparisons between mismatched types (such as number vs. string) evaluate consistently without coercion: `strict` vs. `lenient` behavior (structured `TYPE_ERROR` vs. `false`) will be locked in the formal v1 operator truth table.
- Implicit coercion is excluded from v1. Authors use explicit conversion functions (`$date`, `$number`, `$string`, `$boolean`) when casting is required.

### 3. Error policy (§13 #14)
- **Strict fail-fast mode is the default.**
- Errors are structured JSON-serializable objects containing at minimum:
  - `code`: stable machine-readable error code (e.g., `PARSE_ERROR`, `INVALID_PATH`, `COLLISION_ERROR`, `TYPE_ERROR`, `UNKNOWN_FUNCTION`, `BUDGET_EXCEEDED`)
  - `phase`: `"parse"` | `"validate"` | `"eval"`
  - `path`: JSON path or query path where the error occurred
  - `message`: concise human-readable description
- Runtimes may expose an **explicit opt-in `mode: "lenient"`** configuration flag. Lenient mode must never be implicit, and its per-operator fallback behavior must be documented and conformance-tested separately from strict mode.

## Alternatives Considered

- **Error on every missing `@path` reference in `>`:** Rejected as too noisy for sparse real-world JSON documents.
- **Coerce `MISSING` to `null` inside `>`:** Rejected because it destroys the ability to distinguish absent keys from explicit `null` when building outputs.
- **Auto-parse ISO-8601 strings during `$gt`/`$gte`/`$lt`/`$lte`:** Rejected because silent format sniffing introduces subtle timezone and locale bugs. `$date` makes date semantics explicit.
- **Lenient default:** Rejected because silent failures corrupt data pipelines.

## Consequences

- **Positive:** Absence, `null`, and `false` remain cleanly separated end to end. Pipelines fail loudly on bad types and malformed queries with machine-readable paths.
- **Follow-up:** Define exact per-operator `strict` vs. `lenient` truth tables (especially `$gt`/`$lt` on mismatched types and `$add` on `MISSING`) in the v1 formal spec and conformance suite.
