# JQT — Agent Guidelines

**JQT** (JSON Query Transformer, pronounced "Jacket") is a declarative, JSON-native language for querying and transforming JSON documents.

**Current status:** v1 is implemented. The `pnpm` workspace contains `@jqt/core` (engine), `@jqt/cli`, and `@jqt/playground` (GitHub Pages Web Worker demo). Specs (`docs/spec/`), ADRs (`0001`–`0017`), and the JSON conformance suite (`conformance/`, 197 cases including the opt-in `$stats` pack) are settled. ADR-0011–0013 set the current symbols: `=` transform, `:` else, `...` spread, `==` equality, `&&` / `||`, and `$cases` instead of `$if`. ADR-0014 adds the `+`, `??` and `|>` operators and makes loop `as` and `input` optional. ADR-0015 adds `..` (search at any depth) to reference paths. ADR-0016 adds text, number-formatting, date and collection functions (`$split`, `$trim`, `$formatNumber`, `$formatDate`, `$dateAdd`, `$keys`, `$slice` and more; 17 Core + 53 Standard). ADR-0017 makes a missing top-level result `null`; only a failed `?` without `:` is a non-match. `pnpm check` passes with coverage above 80%.

## Context Pointers

Read the relevant section of [`docs/plans/jqt-proposal.md`](docs/plans/jqt-proposal.md) before editing specs, proposing designs, or implementing behavior:

- **Core syntax and operators** (`?`, `=`, `:`, `...`, `&&`, `||`, `!`, `==`, `+`, `??`, `|>`, `@`, `$`, `$literal`): read §2–§6 and §11, then ADR-0011–0015, which set the current symbols.
- **Standard library and Lodash** (categories, compatibility caveats, mutation, security): read §7, then ADR-0016 and spec `03`.
- **Arrays, scoping, and nested transforms** (`$map`, `$filter`, `$reduce`, `as` bindings): read §5.2 and §8.
- **Edge cases** (missing vs. `null` vs. `false`, type coercion, copy behavior, errors, path grammar, execution model, purity): read §10.
- **Settled design decisions (ADR-0001 through ADR-0017):** read [`docs/adr/README.md`](docs/adr/README.md).
- **Formal v1 grammar, path EBNF, and JSON Schema:** read [`docs/spec/01-grammar-and-paths.md`](docs/spec/01-grammar-and-paths.md) and [`docs/spec/jqt-v1.schema.json`](docs/spec/jqt-v1.schema.json).
- **Operator truth tables, `strict`/`lenient`, and error registry:** read [`docs/spec/02-operators-and-semantics.md`](docs/spec/02-operators-and-semantics.md).
- **v1 standard library (`Core`/`Standard`) and extension contract:** read [`docs/spec/03-stdlib-v1.md`](docs/spec/03-stdlib-v1.md).
- **Language-agnostic JSON conformance suite:** read [`conformance/README.md`](conformance/README.md) and [`conformance/case.schema.json`](conformance/case.schema.json).
- **Design principles and decision index:** read §12 and §13.
- **What to build next:** read [`docs/plans/roadmap.md`](docs/plans/roadmap.md). Its items are proposals: get the user's decision and write an ADR before building one.

## Core Architecture

Maintain JQT's separation of responsibilities:

| Symbol | Role | Question answered |
|---|---|---|
| `?` | Query root | Which data? |
| `@` | Source value reference | Which value? |
| `$` | Function or expression operator | What operation? |
| `=` | Transform | What result? |

Supporting symbols: `:` (else, for non-matching records), `...` (spread: copy fields), `==` / `!=` (equality), `>` `>=` `<` `<=` or `$gt` `$gte` `$lt` `$lte` (ordering, two equivalent spellings), `&&` (AND), `||` (OR), and `!` (NOT). A `{ "?", "=", ":" }` object is also a conditional expression anywhere a value is expected; `$cases` handles three or more branches. Operator keys: `+` (add numbers, join strings or arrays, no coercion), `??` (first present value) and `|>` (pipeline; each step sees the previous result as `@`).

## Design Invariants

- **Keep query and adaptation separate.** Place selection criteria in `?` and output shaping in `=`.
- **Keep the core small and composable.** Express complex transformations by composing core primitives and `$` functions instead of adding special-purpose syntax.
- **Keep the language independent of Lodash.** Treat Lodash as inspiration and an optional implementation foundation across three categories: `Core`, `Standard`, and `Extensions`. Review every exposed function for JSON compatibility, purity, and cost. Document deviations from Lodash and pin dependency versions.
- **Distinguish missing, `null`, and `false`.** Treat an absent property, explicit `null`, and boolean `false` as separate states. Check existence explicitly instead of using truthiness.
- **Default to pure, deterministic evaluation.** Produce new outputs without mutating source inputs. Favor strict type comparisons and structured errors unless an explicit lenient mode is specified.
- **Keep `$literal` for escaped values.** Preserve a clear way to represent literal strings that begin with `@`.

## Workflow

1. **Check ADRs before proposing or coding semantics.** Consult [`docs/adr/README.md`](docs/adr/README.md) whenever a task touches references, scoping, paths, projection, query operators, missing values, type coercion, error policy, stdlib, custom functions, or execution scope. Surface any new unsettled edge case to the user before locking in semantics.
2. **Persist decisions and specs in the repo.** Save docs, user interviews, specs, and design decisions in version control. Record significant architectural decisions as Markdown ADRs under `docs/adr/`.
3. **Maintain one source of truth.** When a decision changes or a new decision is settled, update or supersede the relevant ADR and sync [`docs/plans/jqt-proposal.md`](docs/plans/jqt-proposal.md) §13.
4. **Practice spec-driven development, then TDD.** Formalize grammar, semantics, and edge cases before writing parser or evaluator code. Target at least 80% test coverage with purposeful, deterministic E2E and regression tests. Avoid tautological or flaky tests.
5. **Ship agent-ready work.** Write detailed, agent-ready GitHub issues, feature branches, and pull requests.
6. **Match repository state.** Check what runtime, language, and tooling files actually exist before running scripts or adding config. Target stack is settled in [ADR-0007](docs/adr/0007-runtime-language-and-tooling.md) (`TypeScript` strict ESM, `pnpm` workspaces, Biome, Vitest ≥80%, zero Lodash runtime dep).
