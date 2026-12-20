# ADR-0010: Typed Contracts and Minimal JQT Shapes

- **Status:** Accepted
- **Date:** 2026-12-20
- **Related ADRs:** [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0005](0005-stdlib-extensions-and-execution-model.md), [ADR-0007](0007-runtime-language-and-tooling.md), [ADR-0008](0008-spec-v1-hardening-and-api-contract.md), [ADR-0009](0009-stats-domain-pack.md)
- **Strategy doc:** [`docs/plans/typed-contracts-strategy.md`](../plans/typed-contracts-strategy.md)

## Context

Users asked how JQT can provide typed API contracts and output signatures similar to GraphQL without inheriting the complexity of TypeScript or a separate SDL language.

JQT is a pure, declarative JSON-in → JSON-out pipeline over a closed 7-kind value domain (`MISSING`, `null`, `boolean`, `number`, `string`, `array`, `object`), and its machine-readable manifests (`stdlib-v1.json`, `pack-stats-v1.json`) already declare function return types. At the same time, `jqt-v1.schema.json` sets `"additionalProperties": false` at the document root, so adding new embedded keys immediately would break strict v1.0 validators.

## Decision

1. **Minimal JSON-native Shape syntax (lowers losslessly to JSON Schema Draft 2020-12):**
   - Primitives: `"string"`, `"number"`, `"boolean"`, `"null"`, `"any"`, plus `["T"]` (array), `{ "k": T }` (object), `{ "*": T }` (record/map), and `{ "$enum": [...] }`.
   - Separate optionality and nullability cleanly using `?` (`"key?": "string"` allows `MISSING`) and `|null` (`"key": "string|null"` allows explicit `null`).
   - Explicit anti-goals: no generics, conditional types, mapped types, template-literal types, arbitrary object unions, user-defined recursive types, implicit coercion, or mandatory annotations.
   - Default openness: `$in` shapes are open by default (`additionalProperties: true`), `$out` shapes are closed by default (`additionalProperties: false`), with optional `$closed` / `$open` overrides.
   - JSON Schema Draft 2020-12 remains the canonical interchange format. TypeScript `.d.ts`, OpenAPI 3.1, Pydantic, and Go struct generation are delegated to existing JSON Schema tooling.

2. **Contract naming (`$in` and `$out`):**
   - Use **`$in`** and **`$out`** when referring to input and output contracts (short and symmetrical with `?` and `>`).

3. **Three-layer progressive rollout (keep v1.0 schema unchanged first):**
   - **Phase 1 (Inference):** Export `inferOutput(compiled, inputShape?)` and `shapeToJsonSchema(shape)` from `@jqt/core` using `stdlib-v1.json` and `pack-stats-v1.json` metadata. In `lenient` mode, unproven runtime-erroring expressions are marked optional (`?`).
   - **Phase 2 (`compile()` contract options):** Accept input and output contracts via `compile(query, { in?, out?, validateInput?, validateOutput? })` (supporting both JQT Shapes and Draft 2020-12 JSON Schemas). Keep `jqt-v1.schema.json` unchanged.
   - **Phase 3 (CLI, manifests, and future embedded syntax):** Add CLI commands (`jqt check`, `jqt schema`), optional structured shape fields in stdlib/pack manifests, and consider optional embedded `$in` / `$out` keys in JQT v1.1 or v2.

4. **Default static check strictness:**
   - Unknown `@path` references against `$in` emit **warnings** by default (upstream JSON evolves and `$in` is open by default).
   - Output mismatches against `$out` (missing required key, wrong type, optional/nullable value assigned to required/non-null field, or extra key on a closed `$out`) fail compilation as **errors** by default.
   - Apply minimal `?` → `>` flow narrowing only for top-level guaranteed conjunctions (`$exists: true`, non-`null` `=`, `!= null`, and ordering comparisons `$gt`/`$gte`/`$lt`/`$lte`).

5. **Error and warning representation:**
   - Add **`"CONTRACT_ERROR"`** to `ErrorCode` (`phase: "validate"`) for static `$out` contract failures (and strict contract errors).
   - Expose non-fatal warnings in a separate **`diagnostics[]`** array on `CompiledQuery`.

## Alternatives Considered

- **Adopt GraphQL SDL or a custom text type DSL:** Rejected because JQT is JSON-native and avoids embedded DSL parsers.
- **Full structural type system with generics/unions/recursion:** Rejected to prevent TypeScript-level complexity and keep checking linear-time, decidable, and portable across runtimes.
- **Add `$in` / `$out` directly to `jqt-v1.schema.json` now:** Rejected because `additionalProperties: false` would break existing v1.0 validators before inference and static checking are proven.
- **Reuse `SCHEMA_ERROR` for contract failures or put errors only in `diagnostics[]`:** Rejected because `CONTRACT_ERROR` distinguishes query-shape violations from contract mismatches while keeping `compile()` fail-fast for `$out` errors.

## Consequences

- **Positive:** Gives developers GraphQL-style contract guarantees with zero v1.0 breaking changes, minimal syntax, and free multi-language ecosystem interop via JSON Schema Draft 2020-12.
- **Negative / follow-up:** Adding `"CONTRACT_ERROR"` to `ErrorCode` and `diagnostics[]` to `CompiledQuery` is an additive API update to `@jqt/core` when Phase 2 lands. Exact embedded `$in` / `$out` syntax waits for a future v1.1/v2 spec update.
- **Follow-up:** Sync `stdlib-v1.json`, `pack-stats-v1.json`, `@jqt/core`, `@jqt/cli`, and `@jqt/playground` during Phase 1–3 TDD implementation.
