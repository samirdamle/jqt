# Phase 3 Spec & TDD Plan — CLI Contract Flags & Playground Output Type

- **Status:** Ready for TDD implementation
- **Date:** 2026-12-20
- **Authoritative ADR:** [ADR-0010](../adr/0010-typed-contracts-and-shapes.md)
- **Prerequisites:** [Phase 1 (`shapes.ts`)](typed-contracts-phase1-spec.md) (PR #35), [Phase 2 (`contracts.ts`)](typed-contracts-phase2-spec.md) (PR #36)
- **Scope:** `@jqt/cli` and `@jqt/playground` only (zero changes to `@jqt/core` public API or `docs/spec/jqt-v1.schema.json`)

---

## 1. Objective

Deliver **Phase 3** developer ergonomics on top of Phases 1–2:

1. Add contract flags (`--in-schema`, `--out-schema`, `--validate-input`, `--validate-output`, `--emit-shape`, `--emit-schema`) to `@jqt/cli`.
2. Show the live **inferred output type** (`Shape` / `JSON Schema` Draft 2020-12) inside the playground's **Check** tab with zero user annotations required.

---

## 2. Files to Modify

| File | Action | Purpose |
|---|---|---|
| `packages/cli/src/cli.ts` | Edit | Parse new contract flags, pass `in`/`out`/`validateInput`/`validateOutput` to `compile()`, emit inferred shape/schema, surface `diagnostics` |
| `packages/cli/tests/cli.test.ts` | Edit | TDD tests for all new CLI flags, warnings, exit codes, and error cases |
| `packages/playground/src/worker.ts` | Edit | Attach `inferredShape` and `inferredSchema` from `inferOutput` / `inferOutputSchema` to `match` and `noMatch` responses |
| `packages/playground/src/main.ts` | Edit | Render **Output type** panel (`Shape` / `JSON Schema` pill toggle) inside the existing `Check` (`validator`) tab |
| `packages/playground/src/helpers.ts` | Edit | Add pure helper `formatInferredType(shape, schema, view)` for deterministic unit testing |
| `packages/playground/tests/helpers.test.ts` | Edit | Unit tests for `formatInferredType` and `batch` vs. `document` label handling |

No changes to `packages/core/src/`, `docs/spec/jqt-v1.schema.json`, or `stdlib-v1.json`.

---

## 3. CLI Specification (`packages/cli/src/cli.ts`)

### New Flags (Additive, Backwards Compatible)

| Flag | Value | Behavior |
|---|---|---|
| `--in-schema <path>` | Path to JSON file | Parses JQT Shape or Draft 2020-12 JSON Schema; passes as `compile(..., { in })` |
| `--out-schema <path>` | Path to JSON file | Parses JQT Shape or Draft 2020-12 JSON Schema; passes as `compile(..., { out })` |
| `--validate-input` | Boolean flag | Sets `validateInput: true` on `compile()` |
| `--validate-output` | Boolean flag | Sets `validateOutput: true` on `compile()` |
| `--emit-shape` | Boolean flag | Writes `inferOutput(compiled, inShape)` JSON to `stdout` and exits `0` (skips reading input) |
| `--emit-schema` | Boolean flag | Writes `inferOutputSchema(compiled, inShape)` JSON to `stdout` and exits `0` (skips reading input) |

### Validation & Exit-Code Rules

- `--emit-shape` and `--emit-schema` together → `PARSE_ERROR` (exit `2`).
- `--in-schema` / `--out-schema` with invalid JSON → `PARSE_ERROR` (exit `2`, `path: "$inSchema"` / `"$outSchema"`).
- `--validate-input` without `--in-schema` or `--validate-output` without `--out-schema` → `SCHEMA_ERROR` from `compile()` (exit `2`).
- Proven input mismatch or `$out` mismatch → `CONTRACT_ERROR` JSON on `stderr` (exit `2`).
- Non-fatal warnings (`compiled.diagnostics.length > 0`):
  - With `--validate-only`: include `diagnostics: compiled.diagnostics` in the JSON object written to `stdout` (keep `valid: true` and `version` unchanged; omit `diagnostics` when empty so existing output stays unchanged).
  - During normal evaluation: keep `stdout` strictly pure result JSON, and write each diagnostic JSON line to `stderr`. Do **not** change exit code (`0` on match, `1` on noMatch).

---

## 4. Playground Specification (`packages/playground/src/`)

### 4.1 Worker (`worker.ts`)

Compute both inferred representations once after `compile()` succeeds:

- `inferredShape = inferOutput(compiled)`
- `inferredSchema = inferOutputSchema(compiled)`

Attach both as optional fields on `match` and `noMatch` variants of `WorkerResponse`:

```ts
readonly inferredShape?: unknown;
readonly inferredSchema?: unknown;
```

*(Works in both `document` and `batch` modes, and even when `input` evaluates to `noMatch`.)*

### 4.2 Helper (`helpers.ts`)

Add a pure helper for easy Vitest coverage:

```ts
export type SchemaView = "shape" | "jsonSchema";

export function formatInferredType(
  inferredShape: unknown,
  inferredSchema: unknown,
  view: SchemaView,
): string;
```

- Returns `JSON.stringify(view === "shape" ? inferredShape : inferredSchema, null, 2)`.

### 4.3 Check Tab UI (`main.ts`)

Inside the existing `if (activeTab === "validator")` block, right beneath the 4 status rows:

- Add a compact heading row labeled **`Output type`** (or **`Output type (per item)`** when `execution === "batch"`).
- Add a pill toggle matching the existing `.segmented` / `.seg-btn` styling (`Shape` | `JSON Schema`).
- Render the formatted output inside `<pre class="code-block">` with `escapeHtml(...)` (XSS-safe).
- Default toggle view: **`Shape`** (minimal JQT Shape first, full Draft 2020-12 JSON Schema one click away).

No new top-level tabs, no changes to hero or toolbar layout.

---

## 5. TDD Execution Plan

1. **Red → Green 1: CLI contract flags (`packages/cli/tests/cli.test.ts`)**
   - `--validate-only` with `--in-schema` and `--out-schema` (valid pass + `UNKNOWN_INPUT_PATH` diagnostic array).
   - `--in-schema` + `--out-schema` mismatch returns exit `2` with `CONTRACT_ERROR` on `stderr`.
   - `--emit-shape` and `--emit-schema` print inferred output without reading input (both with and without `--in-schema`).
   - `--emit-shape` + `--emit-schema` conflict returns exit `2` (`PARSE_ERROR`).
   - `--validate-input` / `--validate-output` reject invalid runtime payloads with exit `2` (`CONTRACT_ERROR`).
   - Normal evaluation with `UNKNOWN_INPUT_PATH` keeps `stdout` clean and emits warning JSON on `stderr` with exit `0`.
   - Invalid JSON in schema file returns exit `2` (`PARSE_ERROR`).
2. **Red → Green 2: Playground helper & worker (`packages/playground/tests/helpers.test.ts`)**
   - `formatInferredType` returns formatted `Shape` and `JSON Schema` strings deterministically.
   - Verify `worker.ts` attaches `inferredShape` and `inferredSchema` and `main.ts` renders the toggle safely with `escapeHtml`.
3. **Gate:** Run `pnpm format && pnpm check` (Biome lint, build, typecheck, Vitest coverage ≥80% across lines, branches, functions, statements).

---

## 6. Deferred (Future v1.1 / v2 Spec)

- Embedded `$in` / `$out` keys inside `application/jqt+json` files (requires `jqt-v1.schema.json` bump)
- Optional structured `returnsShape` fields in `docs/spec/stdlib-v1.json` and `pack-stats-v1.json`
- Interactive `$in` / `$out` editor pane inside the playground
