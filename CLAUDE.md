@AGENTS.md

# Claude Code notes for JQT

`AGENTS.md` (imported above) is the source of truth for design invariants and workflow. This file adds a map of the implementation, the commands, and known doc drift. Keep it short and keep it in sync.

## Mental model in one paragraph

A JQT document is a JSON object with `?` (a predicate that picks which documents match) and/or `=` (the transform: any expression), plus an optional `:` (the result for non-matching documents). The same `{?, =, :}` object is a conditional expression anywhere a value is expected, evaluated against the current item; `$cases` picks the first matching branch. In object literals, `"..."` spreads fields from the current item. Operator keys `+` (numbers, strings or arrays; no coercion), `??` (= `$coalesce`) and `|>` (pipeline: each step gets the previous result as `@`) are one-key objects with an array of operands. Loop `as` is optional and loop `input` defaults to `@`. In references and predicate keys, `..name` / `..["k"]` / `..[n]` / `..[*]` search at any depth and return a list in input order. Predicates use `==`, `!=`, `>`/`$gt` (and the other ordering pairs), `&&`, `||`, `!`; a bare predicate key reads the current item, an `@` key is a reference. Strings starting with `@` are references (`@` current item, `@@` root, `@alias` an `as` binding). Keys starting with `$` are functions (one `$` key per object). `{"$literal": x}` is the only escape. Evaluation is per document: if `?` is false the result is `:` or else `noMatch`; otherwise `=` runs, and a top-level `MISSING` result from `=` or `:` becomes `null` (ADR-0017). Batch and stream modes are thin wrappers around that. `MISSING` is a sentinel separate from `null` and `false`: missing values are dropped from outputs and make comparisons false. Strict mode (the default) throws structured errors `{code, phase, path, message}`. Lenient mode is opt-in.

## Repository map

| Path | What it holds |
|---|---|
| `docs/plans/jqt-proposal.md` | Original vision; §13 holds the decision table |
| `docs/plans/roadmap.md` | Proposed next steps after v1 (1.0 freeze, parameters, AI-agent tooling, performance, editors, more implementations); each item needs an ADR before it is built |
| `docs/adr/0001`–`0017` | Accepted decisions (0006 playground, 0007 TS tooling, 0008 v1 hardening and compile API, 0009 `$stats` pack, 0010 typed contracts, 0011 conditionals and `$cases`, 0012 `=` / `==` / `...` symbols, 0013 `&&` / `\|\|`, 0014 `+` / `??` / `\|>` and optional loop `as` / `input`, 0015 `..` recursive descent, 0016 text / number / date / collection functions, 0017 missing top-level result is `null`) |
| `docs/spec/01`–`04` + `*.json` | Normative grammar, truth tables, stdlib (17 Core + 53 Standard = 70), stats pack (12); JSON Schema and machine-readable manifests |
| `conformance/cases/*.json` | 197 language-agnostic cases (188 core + 9 stats; `08-conditionals-symbols.json` covers ADR-0011–0013, `09-shorthand-operators.json` covers ADR-0014, `10-recursive-descent.json` covers ADR-0015, `11-everyday-functions.json` covers ADR-0016); also feed the playground gallery |
| `packages/core/src` | Engine, zero Lodash. `path.ts` path parser/evaluator → `compiler.ts` parse+validate into a frozen AST (`types.ts`; the document compiles to `query` / `transform` / `fallback`) → `evaluator.ts` (`evaluate`, `evaluateMany`, `evaluateStream`, `createJqtTransformStream`). Also `stdlib.ts` (built-ins + extension registry), `packs/stats.ts`, `values.ts` (`MISSING`, `deepEqual`, safe keys), `budget.ts` (steps/depth/timeout/output size), `regex.ts` (re2js), `errors.ts` (`JqtError`), `contracts.ts` / `shapes.ts` (ADR-0010 contracts and output inference) |
| `packages/cli` | `jqt` CLI: `-q`/`-f` query, `-i` input, `--batch`, `--ndjson`, `--validate-only`, `--packs`; exit codes 0 match / 1 noMatch / 2 error |
| `packages/playground` | Vite site for GitHub Pages; evaluation runs in a Web Worker; `helpers.ts` holds the testable logic (error explanations, quick fixes including the legacy-syntax upgrade, URL-hash state, case export) |
| `benchmarks/` | Comparisons against jq, jsonata, jmespath (separate lockfile) |

## Commands

- `pnpm install --frozen-lockfile`
- `pnpm check`: Biome lint, build, `tsc` typecheck, then Vitest with V8 coverage (80% gate on lines, branches, functions, statements)
- `pnpm test`: runs the conformance runner, engine unit tests, fast-check fuzz tests, stats tests, CLI tests, and playground helper tests
- CI (`.github/workflows/ci.yml`) also validates `docs/spec/*.json` and `conformance/cases/*.json` with Python `jsonschema`
- `develop` is the integration branch; PRs target `develop`/`main`

## Change checklist

When semantics change, update all of these together: the ADR, `docs/spec/*.md`, `jqt-v1.schema.json`, `stdlib-v1.json` / `pack-stats-v1.json`, `conformance/cases`, the engine, and proposal §13.

## Known doc drift (as of 2026-12-26)

- Proposal §13 has no rows for ADR-0006 to ADR-0010.
- Spec headers in `docs/spec/01`–`03` still say "Draft".
- ADR-0001 to ADR-0010 and the typed-contracts plan docs use the symbols of their time (`>`, `=` projection and equality, `&` / `|`, `$if`); ADR-0012 and ADR-0013 and the plan docs' syntax notes say how to read them.
- ADR-0010's `$in` / `$out` contract names collide with the `$in` membership operator.
