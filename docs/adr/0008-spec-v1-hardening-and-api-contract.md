# ADR-0008: Spec v1.0 Hardening, Compile Contract, and Versioning

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related ADRs:** [ADR-0001](0001-references-scoping-and-path-grammar.md), [ADR-0003](0003-query-operators-and-predicates.md), [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0005](0005-stdlib-extensions-and-execution-model.md), [ADR-0007](0007-runtime-language-and-tooling.md)

## Context

A pre-implementation architectural audit surfaced five concrete gaps in the v1.0 specifications before Phase 1 TDD:

1. `02-operators-and-semantics.md` specified `DIVISION_BY_ZERO` without any division or modulo functions in `03-stdlib-v1.md`.
2. Query comparisons (`?`) accepted only static literal RHS values, blocking field-to-field predicates such as `{"end": {"$gt": "@start"}}`.
3. Query predicates lacked array quantifiers (`$some`, `$every`, `$none`).
4. `maxSteps` lacked a deterministic, cross-runtime definition of 1 step.
5. JQT documents lacked an optional version field, media type, compile-once API contract, and machine-readable stdlib manifest.

## Decision

1. **Standard arithmetic (closes `DIVISION_BY_ZERO` gap):**
   - Add `$subtract`, `$multiply`, `$divide`, `$modulo`, `$abs`, and `$round` to `Standard` (total: 17 `Core` + 31 `Standard` = 48 v1 built-in functions).
   - Non-finite overflow raises `INVALID_NUMBER` (`strict`) or `MISSING` (`lenient`).
   - Division or modulo by `0` raises `DIVISION_BY_ZERO` (`strict`) or `MISSING` (`lenient`).

2. **Field-to-field comparisons in `?`:**
   - Comparison RHS values inside `?` and embedded predicates accept `@`-prefixed references (evaluated against the current scope / `@@` root) and `{"$literal": <value>}` for literal values (including literal strings starting with `@`).
   - Plain strings not starting with `@`, numbers, booleans, `null`, arrays, and non-`$literal` objects remain literal values. Array elements inside a literal `$in` array remain literal JSON values; to supply a dynamic array, pass an `@ref` as the RHS of `$in`.
   - The top-level RHS of `=`, `!=`, `$gt`, `$gte`, `$lt`, `$lte`, `$contains`, `$in`, and `~` accepts either a literal JSON value, a `Reference` string starting with `@`, or `{"$literal": <value>}`.

3. **Array quantifiers in `?` (`$some`, `$every`, `$none`):**
   - Add `$some`, `$every`, and `$none` to `ComparisonObj`. Each takes `{ "as": <Identifier>, "where": <ExprQuery> }`.
   - Semantics on empty array `[]`: `$some` → `false`, `$every` → `true` (vacuous truth), `$none` → `true`.
   - Semantics on `MISSING`: `false` for all three (consistent with ADR-0004).
   - Non-array LHS raises `TYPE_ERROR` (`strict`) or `false` (`lenient`).
   - Short-circuits on first deciding element (`$some` on `true`, `$every` on `false`, `$none` on `true`).

4. **Formal `maxSteps` cost model and compile-once API contract:**
   - **Deterministic step counting:** `1 step` is incremented for each of:
     1. Evaluating one AST node (query operator, comparison, expression, literal, object field).
     2. Traversing one path segment hop (dot, index, wildcard step).
     3. Executing one loop iteration (`$map`, `$filter`, `$reduce`, `$some`, `$every`, `$none`, `$groupBy`, `$keyBy`, `$countBy`, `$uniqBy`, `$sortBy`, `$orderBy`, `$find`).
     4. Executing one regex match (`~`).
   - **Compile-once API:** Runtimes `MUST` expose `compile(query, options?) -> CompiledQuery` (performing parse, validate, path parsing, regex compilation, and returning an immutable reusable plan) separate from `evaluate(compiled, doc)`, `evaluateMany(compiled, docs)`, and Web Standard streaming (`AsyncIterable` + `TransformStream` adapter in `packages/core`).

5. **Versioning, media type, and machine-readable stdlib manifest:**
   - Add optional top-level `"$version": "1.0"` on JQT documents (defaults to `"1.0"` when omitted; unsupported versions fail with `SCHEMA_ERROR`).
   - Reserve IANA-style media type **`application/jqt+json`**.
   - Publish **`docs/spec/stdlib-v1.json`** as the machine-readable source of truth for all 48 v1 built-in functions (driving validation, editor autocomplete, docs, and future multi-language codegen).

## Alternatives Considered

- **Separate `{"$expr": ...}` wrapper for field-to-field comparisons:** Rejected because allowing `@` + `$literal` directly keeps one uniform rule across `?` and `>`.
- **`$some` only (omit `$every`/`$none`):** Rejected because explicit `$every` and `$none` improve readability and avoid double-negation bugs.
- **Leave `maxSteps` implementation-defined:** Rejected because cross-runtime conformance tests (`06-extensions-budgets.json`) need consistent counting.

## Consequences

- **Positive:** Eliminates the `DIVISION_BY_ZERO` gap, unlocks field-to-field and quantifier queries, standardizes cross-runtime budgets, prepares high-throughput streaming/compile-once APIs, and introduces a formal versioning contract.
- **Breaking note vs. earlier draft:** Inside `?`, matching a literal string starting with `@` now requires `{"$literal": "@..."}` (for example `{"handle": {"=": {"$literal": "@john"}}}`), matching `>` uniformly.
- **Follow-up:** Keep `docs/spec/01`, `02`, `03`, `jqt-v1.schema.json`, `stdlib-v1.json`, and `conformance/` synced with this ADR.
