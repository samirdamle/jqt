# Section 13 Design Interview Log

**Date:** 2026-12-19  
**Source:** [`docs/plans/jqt-proposal.md`](../plans/jqt-proposal.md) §13 (Open design questions) and §10.2 (Type coercion)  
**Outcome:** All 14 open questions in §13 plus §10.2 were decided and recorded in [`docs/adr/`](../adr/README.md).

---

## Round 1 — References, Context, and Path Grammar (§13 #1–#3)

### §13 #1 — Reference parsing
- **Options presented:**
  1. *(Recommended)* All strings starting with `@` are references; use `{"$literal": "..."}` to escape.
  2. Use `@@` to escape a literal `@` string.
  3. Require an explicit object form like `{"$ref": "path"}`.
- **Follow-up question from user:** "How about `\@` to escape? WDYT?"
- **Architectural review:** JSON strings already use `\`, so raw JSON cannot contain `"\@john"` and requires `"\\@john"`. A literal `\@john` becomes `"\\\\@john"`. Because JQT already needs `$literal` for literal objects with `$` keys, adding `\@` introduces two escape mechanisms and complicates serializers and code generators.
- **Final decision (confirmed in Round 2):** Use `{"$literal": "..."}` only. No backslash escape.
- **ADR:** [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md)

### §13 #2 — Context and scoping inside nested array operations
- **Options presented:**
  1. *(Recommended)* `@` = current item, `@field` = current field, `@alias.field` = `as` binding, `@@` = root.
  2. Always use explicit `@alias` bindings in nested ops; reserve `@@` for root; disallow bare `@field` inside lambdas.
  3. Use `$root` for root input instead of `@@`.
- **Final decision:** Option 1.
- **ADR:** [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md)

### §13 #3 — Path grammar and escaping
- **Options presented:**
  1. *(Recommended)* Dot/bracket/wildcard plus quoted bracket keys (`["a.b"]`) using JSON escaping (RFC 9535 subset).
  2. Backslash escaping in dot notation (`a\.b`, `a\[0\]`).
  3. Simple dot/index/wildcard only for v1; defer special-key escaping.
- **Final decision:** Option 1.
- **ADR:** [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md)

### Documentation storage format
- **Options presented:**
  1. *(Recommended)* One interview log in `docs/interviews/` and topic-grouped ADRs in `docs/adr/`.
  2. Single ADR file for all 14 decisions plus an interview log.
  3. Update `docs/plans/jqt-proposal.md` only.
- **Final decision:** Option 1.

---

## Round 2 — Projection, Renaming, and Collisions (§13 #4–#7)

### §13 #4 — Nested path projection
- **Options presented:**
  1. *(Recommended)* Preserve nested shape: `"profile.id"` -> `{"profile": {"id": ...}}`.
  2. Flatten to last segment: `"profile.id"` -> `{"id": ...}`.
  3. Keep literal dotted key: `"profile.id"` -> `{"profile.id": ...}`.
- **Final decision:** Option 1.
- **ADR:** [ADR-0002](../adr/0002-projection-renaming-and-collisions.md)

### §13 #5 — `=` object mapping direction
- **Options presented:**
  1. *(Recommended)* Source path -> destination path (`{"profile.id": "userId"}`).
  2. Destination path -> source path (`{"userId": "profile.id"}`) to match sibling keys in `>`.
- **Final decision:** Option 1. Tradeoff noted in ADR-0002 regarding directional contrast with sibling keys in `>`.
- **ADR:** [ADR-0002](../adr/0002-projection-renaming-and-collisions.md)

### §13 #6 — `"=": true` copy-all semantics
- **Options presented:**
  1. *(Recommended)* Deep-copy whole source (immutable); allow sibling keys in `>` to override.
  2. Shallow-copy top-level fields only; allow sibling keys in `>` to override.
  3. Deep-copy whole source; forbid sibling keys in `>` when `"=": true`.
- **Final decision:** Option 1.
- **ADR:** [ADR-0002](../adr/0002-projection-renaming-and-collisions.md)

### §13 #7 — Destination collision precedence
- **Options presented:**
  1. *(Recommended)* Explicit `>` fields override `=`; intra-`=` duplicate targets fail static validation.
  2. Strict error on any collision between `=` and explicit `>` fields.
  3. Last-key-wins order at runtime (no static error).
- **Final decision:** Option 1.
- **ADR:** [ADR-0002](../adr/0002-projection-renaming-and-collisions.md)

---

## Round 3 — Query Operators, Predicates, Missing Values, and Errors (§13 #8–#10, #14)

### §13 #8 — Query comparison operator naming
- **Options presented:**
  1. *(Recommended)* Symbols `=`, `!=`, `~` plus `$`-prefixed names (`$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$exists`, `$contains`).
  2. All `$`-prefixed everywhere (`$eq`, `$ne`, `$match`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$exists`, `$contains`).
  3. Keep proposal's mixed style (`=`, `!=`, `~`, `$gt`, `$gte`, `$lt`, `$lte`, `in`, `exists`, `contains`).
- **Final decision:** Option 1.
- **ADR:** [ADR-0003](../adr/0003-query-operators-and-predicates.md)

### §13 #9 — Expression predicates inside `$if`, `$filter`, etc.
- **Options presented:**
  1. *(Recommended)* Reuse `?` predicate AST with named-object args (`$if: {when, then, else}`, `$filter: {input, as, where}`).
  2. Reuse `?` predicate AST with positional arrays (`$if: [cond, then, else]`).
  3. Wrap predicates explicitly inside `{"$where": {...}}`.
- **Final decision:** Option 1.
- **ADR:** [ADR-0003](../adr/0003-query-operators-and-predicates.md)

### §13 #10 — Missing value semantics
- **Options presented:**
  1. *(Recommended)* Distinct `MISSING` sentinel; omit on `=` copy; preserve `null`; `$exists: false` only for missing; `$coalesce` skips missing and `null`.
  2. Strict error whenever a referenced `@path` is missing in `>`.
  3. Treat missing references as `null` everywhere in `>` (only distinguish in `?`).
- **Final decision:** Option 1.
- **ADR:** [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md)

### §13 #14 — Error policy
- **Options presented:**
  1. *(Recommended)* Strict fail-fast default with structured errors; explicit opt-in `mode: "lenient"`.
  2. Strict fail-fast only (no lenient mode in v1).
  3. Lenient default with explicit opt-in `mode: "strict"`.
- **Final decision:** Option 1.
- **ADR:** [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md)

---

## Round 4 — Standard Library, Custom Functions, Execution Scope, and Type Coercion (§13 #11–#13, §10.2)

### §13 #11 — Lodash compatibility and v1 standard library
- **Options presented:**
  1. *(Recommended)* Curated JSON-pure v1 allowlist; diverge from JS quirks; conformance-tested (no raw Lodash exposure).
  2. Expose most Lodash pure functions directly with documented exclusions.
  3. Minimal Core-only stdlib for v1; defer Standard library to v1.1.
- **Final decision:** Option 1.
- **ADR:** [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md)

### §13 #12 — Custom application functions and sandboxing
- **Options presented:**
  1. *(Recommended)* Namespaced host registry (`$ext.<ns>.<fn>`) with schema, version, purity flag, and budgets; no built-in overrides.
  2. Flat `$name` host registry with no overriding of built-in names.
  3. Allow both namespaced extensions and explicit sandboxed opt-in overrides.
- **Final decision:** Option 1.
- **ADR:** [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md)

### §13 #13 — Execution model
- **Options presented:**
  1. *(Recommended)* Pure per-document core; array batch + streaming adapters on top; array ops inside documents.
  2. Single-document only in v1 (defer batch and stream APIs).
  3. All three as first-class query syntax (single object, array, and stream pipeline stages in v1).
- **Final decision:** Option 1.
- **ADR:** [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md)

### §10.2 — Type coercion in comparisons
- **Options presented:**
  1. *(Recommended)* Strict types; lexical string compare; explicit conversion functions (`$date`, `$number`, `$string`).
  2. Strict types plus automatic ISO-8601 date parsing for `$gt`/`$gte`/`$lt`/`$lte`.
  3. Allow numeric-string coercion in comparisons.
- **Final decision:** Option 1.
- **ADR:** [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md)
