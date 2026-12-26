# ADR-0014: Shorthand Operators `+`, `??`, `|>` and Optional `as`

- **Status:** Proposed
- **Date:** 2026-12-26
- **Related ADRs:** [ADR-0001](0001-references-scoping-and-path-grammar.md), [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0005](0005-stdlib-extensions-and-execution-model.md), [ADR-0010](0010-typed-contracts-and-shapes.md), [ADR-0011](0011-conditional-expressions-and-cases.md), [ADR-0012](0012-transform-equality-and-spread-symbols.md)

## Context

ADR-0011 to ADR-0013 moved JQT's structural symbols to conventions developers already know (`=`, `==`, `...`, `&&`, `||`). Three common operations are still spelled only as named functions, and every loop must name its element even when nothing refers to the name:

| Task | Today |
|---|---|
| Add numbers or join strings | `{"$add": ["@price", "@tax"]}`, `{"$concat": ["@first", " ", "@last"]}` |
| First present value | `{"$coalesce": ["@nick", "@first", "Unknown"]}` |
| Several steps in a row | Nested calls, read inside out: `{"$map": {"input": {"$filter": {"input": "@orders", ...}}, ...}}` |
| Loop with no need for a name | `{"$map": {"input": "@orders", "as": "o", "value": {"...": ["id"]}}}` |

Since ADR-0011 §3, bare predicate keys and `...` already read the current element, so the `as` name in the last row is never used.

## Decision

### 1. Operator keys

`+`, `??` and `|>` are **operator keys** in expression position. An operator object has exactly one key, and its value is a non-empty array of operands. The discrimination order of ADR-0012 §4 gains one step:

1. Contains a key starting with `$` → `LiteralExpr` or `FunctionExpr` (exactly one key).
2. Contains `+`, `??` or `|>` → **operator expression** (exactly one key, otherwise `SCHEMA_ERROR`).
3. Contains `?`, `=` or `:` → conditional expression.
4. Otherwise → object literal, which may contain `...`.

A literal output key named `+`, `??` or `|>` requires `$object` or `$literal`, as for `?`, `=`, `:` and `...`.

Each operator is an `Expression` form, not a function: it does not appear in the stdlib manifest and does not change the `Core` / `Standard` counts.

### 2. `+` adds numbers or joins strings

```json
{ "total": { "+": ["@price", "@tax"] }, "name": { "+": ["@first", " ", "@last"] } }
```

1. Takes 2 or more operands (`ARITY_ERROR` otherwise), evaluated left to right.
2. If every operand is a number, the result is their sum, with the semantics of `$add`.
3. If every operand is a string, the result is their concatenation, with the semantics of `$concat`.
4. **No coercion.** Any other combination, including number with string (`1 + "a"`), `null`, booleans, arrays, objects or `MISSING`, raises `TYPE_ERROR` in `strict` mode and returns `MISSING` in `lenient` mode. JavaScript's `1 + "a" === "1a"` is the failure mode this rule exists to prevent; convert explicitly with `$string` or `$number`.
5. `$add` and `$concat` remain; `+` is the short spelling of whichever one the operand types select.

### 3. `??` returns the first present value

```json
{ "display": { "??": ["@nick", "@first", "Unknown"] } }
```

`??` is the short spelling of `$coalesce` with identical semantics: operands are evaluated left to right, the first value that is neither `MISSING` nor `null` is returned without evaluating the rest, and the result is `MISSING` if none qualifies. As in JavaScript, `false`, `0` and `""` are values and are returned. An empty array raises `ARITY_ERROR`.

### 4. `|>` pipes a value through steps

```json
{
  "top": {
    "|>": [
      "@orders",
      { "$filter": { "input": "@", "where": { "status": { "==": "PAID" } } } },
      { "$orderBy": { "input": "@", "key": "@amount", "direction": "desc" } },
      { "$map": { "input": "@", "value": "@id" } }
    ]
  }
}
```

1. The first operand is evaluated in the enclosing scope. Each following operand (a **step**) is evaluated with the previous result as its **current item**, so `@`, bare predicate keys and `...` refer to that value. At least one step is required (`ARITY_ERROR` with fewer than 2 operands).
2. Inside a step, `@@` still refers to the root and active `as` bindings remain visible. Steps introduce no binding.
3. If any operand evaluates to `MISSING`, the pipeline stops and returns `MISSING`; later steps are not evaluated.
4. Any expression can be a step, including a conditional, a `$cases`, an object literal with `...`, or another pipeline.
5. Steps (ADR-0008): a pipeline is 1 AST node plus the cost of the steps it evaluates.

### 5. `as` is optional in loops

```json
{ "$map": { "input": "@orders", "value": { "...": ["id", "amount"] } } }
```

1. `as` becomes optional in `$map`, `$filter`, `$find`, `$groupBy`, `$keyBy`, `$countBy`, `$uniqBy`, `$sortBy`, `$orderBy`, and in the `$some`, `$every` and `$none` quantifiers. In `$reduce`, `as` is optional and `acc` stays required.
2. Without `as`, no binding is introduced. The element is still the current item, so it is reachable as `@`, through `@field` references, bare predicate keys and `...`, exactly as it is today.
3. `as` stays necessary when an inner expression must refer to an outer element, for example in nested loops. The non-shadowing rule (ADR-0001) applies unchanged to every `as` that is given.

### 6. Typed contracts (ADR-0010)

- `+` infers `number` when every operand is proven a number, `string` when every operand is proven a string, and otherwise `number|string`, optional in `lenient` mode. Mixing a proven number with a proven string raises `CONTRACT_ERROR` at compile time.
- `??` infers as `$coalesce` does today.
- `|>` infers each step with the previous step's type as the current item; the result is the last step's type, optional if any step is.
- A loop without `as` infers exactly as with one.

### 7. Errors

No new error codes. Static failures use `SCHEMA_ERROR` (extra keys in an operator object, a value that is not an array) and `ARITY_ERROR` (too few operands).

## Not Decided Here: Recursive Descent (`..`)

JSONPath's `..` ("search at any depth") was considered and is deferred to its own ADR. It needs its own decisions:

- **Result order.** RFC 9535 leaves the order of object members unspecified, which conflicts with JQT's determinism.
- **Cost.** It walks the whole subtree, so budgets need to account for it.
- **Accidental matches.** It also finds same-named fields in unrelated parts of a document.

## Open Questions for the Reviewer

1. Should `+` also concatenate arrays (`{"+": [[1], [2]]}` → `[1, 2]`), as Python does? This ADR says no; arrays would raise `TYPE_ERROR`.
2. Should a pipeline step that is a loop default its `input` to `@`, so a step can be written `{"$filter": {"where": ...}}`? This ADR keeps `input` required.

## Alternatives Considered

- **`#` for `$map`:** Rejected. In mainstream languages `#` means a comment, a length (Lua, Bash) or an index (JSONata), not map, and a symbol alone does not shorten the named arguments.
- **Positional loop arguments** (`{"$map": ["@orders", "o", value]}`): Rejected; named arguments are clearer and are what LLMs generate most reliably.
- **`+` with JavaScript-style coercion:** Rejected by ADR-0004's strict typing.
- **`$add` / `$concat` only:** Keeps one spelling, but leaves the most common arithmetic and string operations as the most verbose.
- **Implicit name for the element when `as` is omitted** (for example `@it`): Rejected because it would reserve a name that could shadow a real field.

## Consequences

- **Positive:**
  - Common expressions get shorter.
  - Pipelines read top to bottom instead of inside out.
  - Most loops lose an unused name.
- **Negative / tradeoffs:**
  - Two spellings for addition, concatenation and coalescing.
  - Three more reserved keys in expression position.
  - `+` picks its meaning from runtime types, so a statically unknown type is checked only at evaluation, unless contracts prove it.
- **Follow-up, kept in sync per the change checklist:**
  - Spec `01` (Expression grammar and discrimination), spec `02` §10, spec `03` (cross-references from `$add`, `$concat`, `$coalesce`, and the loops' optional `as`).
  - `jqt-v1.schema.json`, conformance cases, `@jqt/core` compiler, evaluator and contracts, playground gallery, README, and proposal §13.
