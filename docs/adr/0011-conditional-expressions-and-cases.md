# ADR-0011: Conditional Expressions with `?` / `>` / `:` and `$cases`

- **Status:** Proposed
- **Date:** 2026-12-20
- **Supersedes (in part):** [ADR-0003](0003-query-operators-and-predicates.md) §2 (the `$if` form of embedded predicates)
- **Related ADRs:** [ADR-0001](0001-references-scoping-and-path-grammar.md), [ADR-0002](0002-projection-renaming-and-collisions.md), [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0005](0005-stdlib-extensions-and-execution-model.md), [ADR-0010](0010-typed-contracts-and-shapes.md)

## Context

A JQT document already means "if `?` matches the input, produce `>`." Inside expressions, though, the same idea is written differently:

```json
{ "$if": { "when": { "@age": { "$gte": 18 } }, "then": "Adult", "else": "Minor" } }
```

This leaves two ways to express one concept, and two sets of rules for the same predicate grammar:

1. **Two path rules.** Top-level `?` takes bare paths (`"dept"`); embedded predicates (`$if.when`, `$filter.where`) require `@` paths (`"@age"`).
2. **Projection only at the top level.** `=` works only directly under the top-level `>`. Reshaping each element inside `$map` takes a hand-written object.
3. **Objects only.** `>` must be an object (ADR-0002 grammar), so a query cannot return a bare value, array or boolean.
4. **A field can be hidden by a loop variable.** Inside `$map` with `"as": "x"`, both `@x` and `@["x"]` resolve to the binding, so an item field named `x` is unreachable (verified against `@jqt/core` on 2026-12-20).

## Decision

### 1. A JQT document is also an expression

In any expression position, an object whose keys are drawn from `"?"`, `">"` and `":"` is a **conditional expression**. It is evaluated against the **current item** (`@`) with the same meaning as a top-level document is evaluated against the root:

| Form | Result when `?` matches | Result when `?` does not match |
|---|---|---|
| `{ "?": Q, ">": E, ":": F }` | `E` | `F` |
| `{ "?": Q, ">": E }` | `E` | `MISSING` |
| `{ "?": Q, ":": F }` | current item (deep copy) | `F` |
| `{ "?": Q }` | current item (deep copy) | `MISSING` |
| `{ ">": E }` | `E` (always; no condition) | n/a |

Example:

```json
{ "tier": { "?": { "age": { "$gte": 18 } }, ">": "Adult", ":": "Minor" } }
```

Rules:

1. `":"` without `"?"` is unreachable and `MUST` raise `SCHEMA_ERROR` (`validate`).
2. Only the selected branch is evaluated (short-circuit), matching today's `$if`. Unchosen branches neither raise errors nor consume steps.
3. A conditional introduces no binding and does not change the current item.
4. `{ "?": Q }` returns the current item, **not** a boolean, so that a nested conditional and a top-level document behave identically. A boolean is written `{ "?": Q, ">": true, ":": false }`.
5. `MISSING` follows ADR-0004 unchanged: it is omitted from objects and arrays and skipped by `$coalesce`.

### 2. Top-level documents accept `":"`

For self-similarity, the top-level document grammar equals the conditional grammar (plus the optional `"$version"`):

- Without `":"`, a non-matching document returns the non-match sentinel as today (ADR-0005). Batch and stream adapters drop it.
- With `":"`, a non-matching document returns the value of `":"` instead, so no record is dropped.

The only difference between the two levels is what "no result" means: the **non-match sentinel** at the top level, and **`MISSING`** inside an expression.

### 3. One path rule for predicates

Inside every predicate (top-level `?`, nested `?`, `$filter.where`, `$find.where`, `$some` / `$every` / `$none` `where`, and `$cases` branches):

- A **bare** `PathKey` (for example `"age"` or `"profile.id"`) reads a field of the **current item**: the root at the top level, and the element inside a loop.
- An **`@`-prefixed** key keeps its ADR-0001 meaning: `@` the current item, `@alias...` an `as` binding, `@@...` the root.

Both forms are valid at every level. Existing `@`-prefixed embedded predicates keep working unchanged. Because a bare key always reads the current item, a field whose name equals an active binding (Context item 4) is reachable as a bare key inside predicates. (Disambiguating references in `>` expressions is out of scope here and needs its own ADR.)

### 4. `>` accepts any expression; projection follows the current item

1. The value of `>` (at the top level or nested) is any `Expression`, so a query can return a scalar, array, boolean or `null`.
2. When that value is an object, `"="` keeps its projection meaning (ADR-0002) as a **direct** key of that object, and copies from the **current item**. `"=": true` deep-copies the current item. Collision rules from ADR-0002 apply unchanged.
3. Inside other nested objects, `"="` remains an ordinary output key, as today.

Example: filter and reshape in one step, since a non-matching element yields `MISSING` and `$map` omits it:

```json
{
  ">": {
    "paid": {
      "$map": {
        "input": "@orders",
        "as": "o",
        "value": { "?": { "status": { "=": "PAID" } }, ">": { "=": ["id", "amount"] } }
      }
    }
  }
}
```

### 5. Discriminating objects in expression position

During static parsing, an object in expression position is classified in this order:

1. Contains any key starting with `$` → `LiteralExpr` or `FunctionExpr`, with exactly one key (unchanged).
2. Contains any of `"?"`, `">"`, `":"` → conditional expression. Any other key alongside them `MUST` raise `SCHEMA_ERROR`.
3. Otherwise → `ObjectExpr`.

Producing a literal output key named `"?"`, `">"` or `":"` requires `$object` or `$literal`.

### 6. `$cases` for three or more branches

```json
{
  "$cases": [
    { "?": { "age": { "$gte": 65 } }, ">": "Senior" },
    { "?": { "age": { "$gte": 18 } }, ">": "Adult" },
    { ">": "Minor" }
  ]
}
```

1. The argument is a non-empty array of branches (`ARITY_ERROR` if empty). Each branch is a conditional expression **without** `":"` (`SCHEMA_ERROR` if present).
2. Branches are tested in order. The first matching branch's result is returned, and later branches are not evaluated.
3. A branch without `"?"` always matches, as a top-level document without `?` does. It is the default and `MUST` be the last branch; a default anywhere else makes later branches unreachable and `MUST` raise `SCHEMA_ERROR`.
4. If no branch matches and there is no default, the result is `MISSING`.
5. `$cases` is a `Core` function.

### 7. Remove `$if`

`$if` is removed from `Core` before v1.0 is published. No alias is kept: v1.0 is unreleased and one way to write a conditional is clearer.

| Before | After |
|---|---|
| `{"$if": {"when": W, "then": A, "else": B}}` | `{"?": W, ">": A, ":": B}` |
| `{"$if": {"when": W, "then": A}}` | `{"?": W, ">": A}` |
| Nested `$if` in `else` | `{"$cases": [...]}` |

`Core` stays at 17 functions (`$if` removed, `$cases` added), and the total stays at 48.

### 8. Budgets, modes and errors

- **Steps (ADR-0008):** a conditional is 1 AST node. Each `$cases` branch tested counts as 1 loop iteration.
- **Lenient mode:** a predicate that raises a runtime error evaluates to `false` (ADR-0004), so the `":"` branch, or the next `$cases` branch, is taken. This matches today's `$if`.
- **No new error codes.** New static failures use `SCHEMA_ERROR` and `ARITY_ERROR`.

### 9. Typed contracts (ADR-0010)

Inference rules carry over from `$if`:

- `{?, >, :}` infers the join of the `>` and `:` types.
- Without `":"` (or a `$cases` without a default), the result is optional (`?`). Assigning it to a required `$out` key raises `CONTRACT_ERROR`.
- `$cases` infers the join of all branch types.
- The ADR-0010 `?` → `>` flow narrowing applies to nested conditionals the same way it applies at the top level.

## Points for the reviewer to confirm

1. **Top-level `":"` (Decision §2).** This follows from self-similarity, but it changes batch and stream results for documents that use it: non-matching records produce a value instead of being dropped.
2. **`{ "?": Q }` returns the current item rather than a boolean (Decision §1, rule 4).** This keeps nested and top-level behavior identical, at the cost of a longer boolean form.

## Alternatives Considered

- **Keep `$if` / `when` / `then` / `else`:** Rejected because it duplicates the document's own if/then concept and keeps two predicate path rules.
- **`"!>"` as else:** Built from JQT's own `!` and `>`, so it is self-describing. Rejected in favor of `":"` for familiarity from `cond ? a : b`.
- **`"<"`, `"_"`, `"else"` as else:** `"<"` reads as "input" or "less than"; `"_"` is obscure and a valid field-name character; `"else"` mixes a word into symbolic syntax and is a plausible output key.
- **`"|"` or `"*"` as else:** Rejected because `|` already means OR and `*` is the path wildcard.
- **`{ "?": Q }` returns a boolean:** Rejected because a nested conditional would then differ from a top-level document.
- **Nesting only, no `$cases`:** Rejected because chains of three or more outcomes become deeply nested and hard to read.

## Consequences

- **Positive:**
  - One concept for selection and branching, and one predicate path rule.
  - Projection inside loops; filter and map in one step.
  - Queries can return any JSON value.
  - Groundwork for composing and reusing documents, since a document is an expression.
- **Negative / tradeoffs:**
  - Breaking change for `$if` and for output keys literally named `"?"`, `">"` or `":"`.
  - `{?, >, :}` is terser but less self-explanatory to newcomers than `$if`.
- **Follow-up (when accepted), kept in sync per the change checklist:**
  - `docs/spec/01-grammar-and-paths.md`: document grammar, `Query` path rule, `Expression` grammar, discrimination rules.
  - `docs/spec/02-operators-and-semantics.md`: §10 adaptation semantics.
  - `docs/spec/03-stdlib-v1.md`, `stdlib-v1.json`: remove `$if`, add `$cases`.
  - `docs/spec/jqt-v1.schema.json`: conditional objects, non-object `>`, `$cases`.
  - `conformance/cases`: migrate the 2 cases that use `$if` (`missing-expression-omitted`, `query-embedded-if-and-filter`); add cases for each form in §1, top-level `":"`, bare paths inside loops, nested projection, a non-object `>`, `$cases` ordering, default placement, no-match, and short-circuit step counts.
  - `@jqt/core`: compiler, evaluator, contract inference (`contracts.ts` / `shapes.ts`).
  - `@jqt/playground`: quick-fixes and gallery.
  - `docs/plans/jqt-proposal.md` §6.1 and §13; typed-contracts plan docs that mention `$if`.
