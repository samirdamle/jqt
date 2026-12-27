# JQT v1 Conformance Test Suite

This directory holds the **runtime-independent JSON conformance suite** for JQT v1. Every JQT implementation (first runtime, future ports, and the GitHub Pages playground) `MUST` pass these fixtures.

## Layout

- `case.schema.json` — JSON Schema (Draft 2020-12) defining each test suite file and case.
- `cases/01-references-paths.json` — References, `$literal`, lexical `as` scoping, `@@`, quoted bracket keys, wildcards, forbidden keys.
- `cases/02-projection.json` — `...` spread copy list, rename map, `"...": true` deep copy, override precedence, static collision errors.
- `cases/03-query-operators.json` — `&&`, `||`, `!`, implicit AND, `==`, `!=`, `~`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$exists`, `$contains`, embedded predicates.
- `cases/04-missing-types-errors.json` — `MISSING` vs. `null` vs. `false`, strict type rules, lexical compare, `strict` vs. `lenient`, canonical error codes.
- `cases/05-stdlib.json` — `Core` and `Standard` functions including documented Lodash deviations (`$compact`, `$set`, `$merge`, `$mean`, `$mask`, `$date`, `$reduce`).
- `cases/06-extensions-budgets.json` — Namespaced extensions (`$ext.<ns>.<fn>`), `EXTENSION_ERROR`, and `BUDGET_EXCEEDED`.
- `cases/07-pack-stats.json` — The opt-in `$stats` pack ([ADR-0009](../docs/adr/0009-stats-pack.md)); cases set `"packs": ["stats"]`.
- `cases/08-conditionals-symbols.json` — Conditional expressions `{ "?", "=", ":" }`, top-level `:`, non-object transforms, the one predicate path rule, `...` spread in any object, `$cases`, symbolic and named ordering operators side by side, `==`, `&&` / `||`, and errors for the removed `>` root, `=` comparison, `&` / `|` and `$if` ([ADR-0011](../docs/adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../docs/adr/0012-transform-equality-and-spread-symbols.md), [ADR-0013](../docs/adr/0013-logical-and-or-symbols.md)).
- `cases/09-shorthand-operators.json` — `+` over numbers, strings and arrays with no coercion, `??`, `|>` pipelines, loops and quantifiers without `as`, loop `input` defaulting to `@`, and operator errors ([ADR-0014](../docs/adr/0014-shorthand-operators-and-optional-as.md)).
- `cases/10-recursive-descent.json` — `..name`, `..["key"]`, `..[n]` and `..[*]` in references, predicate keys, loops and pipelines; input order; nested matches; empty and missing starts; and errors for `...`, a trailing `..` and `..` in spread paths ([ADR-0015](../docs/adr/0015-recursive-descent.md)). These cases avoid integer-like keys, whose order varies by implementation.
- `cases/11-everyday-functions.json` — Text (`$split`, `$join`, `$trim*`, `$pad*`, `$startsWith`, `$endsWith`, regex `$replace`), number formatting (`$floor`, `$ceil`, `$formatNumber`), dates and times (`$formatDate` tokens and offsets, `$parseDate`, `$dateAdd`, `$dateDiff`), and objects and arrays (`$keys`, `$values`, `$entries`, `$reverse`, `$slice`, `$last`), with compile-time and run-time errors ([ADR-0016](../docs/adr/0016-text-number-date-and-collection-functions.md)).

## Runner Contract

For each case in `cases/*.json`:
1. Configure evaluator `mode` (`"strict"` or `"lenient"`).
2. Apply optional `budgets` overrides and register optional mock `extensions` (defined by `mockBehavior`: `"return"`, `"throw"`, or `"invalidReturn"`).
3. Execute `query` against `input` under `execution` mode (`"document"` or `"batch"`).
4. Compare the result against `expected`:
   - `{"kind": "match", "output": <json>}` — assert deep structural equality (object key order ignored; `-0 === +0`).
   - `{"kind": "noMatch"}` — valid only for `"document"` execution, when `?` returns `false` and there is no `:`. A selected `=` or `:` that evaluates to `MISSING` is `{"kind": "match", "output": null}` ([ADR-0017](../docs/adr/0017-top-level-missing-result-is-null.md)).
   - `{"kind": "error", "code": "...", "phase": "...", "path"?: "..."}` — assert exact `code` and `phase` (and `path` if specified).

## Quality Rules

- **Deterministic:** Zero wall-clock time, randomness, or object key-order assumptions.
- **Purposeful:** Every language ADR (`0001`–`0005`, `0009`, `0011`–`0017`) has positive, boundary, and negative/error cases.
- **Coverage target:** Implementations `MUST` target at least **80% test coverage**, combining this E2E conformance suite with focused unit and regression tests. Avoid tautological or flaky tests.
- **Zero-drift reuse:** The GitHub Pages playground ([`docs/adr/0006-demo-site-architecture.md`](../docs/adr/0006-demo-site-architecture.md)) loads example cards directly from `cases/*.json`.
