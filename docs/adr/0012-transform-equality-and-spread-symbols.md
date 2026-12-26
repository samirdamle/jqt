# ADR-0012: `=` for Transform, `==` for Equality, `...` for Spread

- **Status:** Proposed
- **Date:** 2026-12-26
- **Supersedes (in part):** [ADR-0002](0002-projection-renaming-and-collisions.md) (the `>` adaptation root and the `=` projection symbol; semantics unchanged), [ADR-0003](0003-query-operators-and-predicates.md) §1 (the `=` equality symbol)
- **Related ADRs:** [ADR-0001](0001-references-scoping-and-path-grammar.md), [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0010](0010-typed-contracts-and-shapes.md), [ADR-0011](0011-conditional-expressions-and-cases.md)

## Context

Through ADR-0011, JQT used three symbols for output and equality:

| Symbol | Meaning | Where |
|---|---|---|
| `>` | Transform (adaptation root) | Top-level document, and conditionals in ADR-0011 |
| `=` | Copy fields (projection) | Directly inside the transform object |
| `=` | Equality | Comparison objects in predicates |

Two problems:

1. **`=` has two unrelated meanings**, copying and equality, distinguished only by where it appears.
2. **The symbols don't match what developers already know.** In nearly every mainstream language `=` is assignment and `==` is equality, and in JavaScript and TypeScript `...` spreads an object's fields into another. A transform is an assignment of the output, and copying fields is a spread.

## Decision

### 1. `=` is the transform

`=` replaces `>` as the transform key, at the top level and in ADR-0011 conditionals.

```json
{ "?": { "dept": { "==": "DEV" } }, "=": { "...": ["first_name", "last_name"] } }
```

- The document grammar becomes: optional `"$version"`, then at least one of `"?"` and `"="`, plus the optional `":"` from ADR-0011.
- A top-level `">"` key is now unknown and `MUST` raise `SCHEMA_ERROR` (`validate`). Implementations `SHOULD` suggest `"="` in the message.
- The value of `=` is any expression (ADR-0011 §4).

### 2. `==` is equality

`==` replaces `=` inside comparison objects. `!=` is unchanged.

```json
{ "?": { "status": { "==": "ACTIVE" }, "role": { "!=": "GUEST" } } }
```

- `"="` as a comparison key `MUST` raise `INVALID_OPERATOR` (`validate`), handled the same way as the bare `in` / `exists` / `contains` names. Implementations `SHOULD` suggest `"=="`.
- Truth tables (spec `02` §2) are unchanged; only the key is renamed.
- Typing `=` for `==` in a predicate can never be silently misread: comparison objects appear only as values of field keys inside predicates, where `"="` is rejected.

### 3. `...` is spread (copy fields)

`...` replaces the `=` projection key. Its value forms and semantics are those of ADR-0002, unchanged:

| Form | Meaning |
|---|---|
| `"...": true` | Deep-copy every field of the current item |
| `"...": ["a", "profile.id"]` | Copy the listed paths, preserving nesting |
| `"...": { "profile.id": "userId" }` | Copy and rename, source path → destination path |

- Missing source paths are omitted and explicit `null` is preserved (ADR-0004).
- Explicit sibling keys override spread values at the same destination, replacing rather than deep-merging (ADR-0002, spec `01` §3 rule 6).
- Duplicate or prefix-overlapping destinations inside one `...` raise `COLLISION_ERROR` (`validate`), as before.

**Placement.** `"..."` is valid as a key of **any object literal in expression position**, and copies from the **current item**: the root at the top level, the element inside `$map`, `$filter` and other loops. (Under ADR-0002 the projection key was valid only directly inside the top-level transform object; ADR-0011 extended it to the object under any `>`.) For example, inside a loop:

```json
{
  "=": {
    "orders": {
      "$map": {
        "input": "@orders",
        "as": "o",
        "value": { "...": ["id", "amount"], "paid": { "?": { "status": { "==": "PAID" } }, "=": true, ":": false } }
      }
    }
  }
}
```

### 4. Discriminating objects in expression position

Replaces ADR-0011 §5. An object in expression position is classified in this order:

1. Contains any key starting with `$` → `LiteralExpr` or `FunctionExpr`, with exactly one key.
2. Contains any of `"?"`, `"="`, `":"` → conditional expression (ADR-0011). Any other key alongside them `MUST` raise `SCHEMA_ERROR`.
3. Otherwise → object literal, which may contain one `"..."` key.

Producing a literal output key named `"?"`, `"="`, `":"` or `"..."` requires `$object` or `$literal`.

### 5. Symbolic comparison operators as aliases

With `>` no longer the transform, comparison objects accept symbolic spellings alongside the named operators. Each pair is the same operator:

| Symbolic | Named | Meaning |
|---|---|---|
| `">"` | `"$gt"` | greater than |
| `">="` | `"$gte"` | greater than or equal |
| `"<"` | `"$lt"` | less than |
| `"<="` | `"$lte"` | less than or equal |

The same query in each spelling:

```json
{ "?": { "age": { ">=": 18, "<": 65 }, "status": { "!=": "INACTIVE" } } }
```

```json
{ "?": { "age": { "$gte": 18, "$lt": 65 }, "status": { "!=": "INACTIVE" } } }
```

1. Both spellings are valid everywhere a comparison is allowed and `MUST` behave identically: same truth tables (spec `02` §3), same `strict` / `lenient` behavior, same step cost, same right-hand-side rules (literal, `@` reference or `$literal`).
2. As with any comparison object, several entries are ANDed, whichever spelling each uses. `{ ">": 1, "$gt": 1 }` is redundant but valid.
3. Error `path` values name the key as the author wrote it.
4. ADR-0010 flow narrowing for ordering comparisons covers both spellings.
5. Only these four operators gain aliases. Equality stays `==` / `!=` (no `$eq` / `$ne`), and `$in`, `$exists`, `$contains`, `$some`, `$every` and `$none` keep their named form only.
6. **Documentation shows both spellings.** Wherever the spec, README, playground gallery or other examples teach an ordering comparison, they show the symbolic and named forms side by side, as above, so readers know both are valid and equivalent. The operator reference tables list both spellings in one row.
7. Tools that rewrite queries, such as formatters, `MUST` preserve the spelling the author used.

### 6. Unchanged

`?`, `:`, `@`, `@@`, `$`, `$literal`, `&`, `|`, `!`, `!=`, `~`, the named comparison operators, every function, and all semantics other than the symbols above.

### 7. Errors, budgets and typed contracts

- **No new error codes.**
- **Budgets:** step accounting (ADR-0008) is unchanged.
- **Typed contracts (ADR-0010):** inference rules are unchanged. The `?` → `>` flow narrowing reads as `?` → `=`. Shape syntax is a separate grammar and is unaffected; its `"key?"` optional suffix appears only inside shape objects.

## Migration

| Before | After |
|---|---|
| `{"?": Q, ">": E}` | `{"?": Q, "=": E}` |
| `{"x": {"=": v}}` (in a predicate) | `{"x": {"==": v}}` |
| `{">": {"=": ["a", "b"]}}` | `{"=": {"...": ["a", "b"]}}` |
| `{">": {"=": true, "email": E}}` | `{"=": {"...": true, "email": E}}` |
| `{">": {"=": {"a": "b"}}}` | `{"=": {"...": {"a": "b"}}}` |
| `{"?": Q, ">": A, ":": B}` (ADR-0011) | `{"?": Q, "=": A, ":": B}` |

The README example becomes:

```json
{
  "$version": "1.0",
  "?": { "&": [{ "dept": { "==": "DEV" } }, { "price": { "$gt": "@cost" } }] },
  "=": {
    "...": ["first_name", "last_name"],
    "email": { "$mask": { "value": "@email", "keepStart": 2, "keepEnd": 4, "mask": "***" } },
    "margin": { "$subtract": ["@price", "@cost"] }
  }
}
```

## Points for the reviewer to confirm

1. **`...` in any object literal (Decision §3).** This matches JavaScript, where spread works in any object literal, and removes the special rule about where projection is allowed. The narrower alternative is to allow `...` only directly inside the object under `=`.

## Alternatives Considered

- **Keep `>` for transform and `=` for copy and equality:** Avoids a breaking change, and `>` reads as "produces." Rejected because `=` stays overloaded and the symbols don't match the assignment and spread conventions developers already know.
- **`<` for copy ("pull from the input"):** Rejected because it also reads as "less than" and would block `<` as a comparison operator.
- **`+` for copy:** Rejected because it suggests arithmetic.
- **`*` for copy:** Rejected because `[*]` is already the path wildcard.
- **Symbols only, replacing `$gt` / `$gte` / `$lt` / `$lte`:** One spelling per operator would keep implementations, tests and generated queries uniform. Rejected by the reviewer in favor of accepting both, so that existing named-operator queries keep working and authors can choose.
- **`===` or `$eq` for equality:** `===` adds nothing, since JQT never coerces types (ADR-0004). `$eq` is longer and breaks the symbolic `==` / `!=` pair.

## Consequences

- **Positive:**
  - Each symbol has one meaning: `=` assigns the output, `==` compares, `...` copies.
  - Matches the assignment, equality and spread conventions of mainstream languages.
  - Ordering comparisons can read like code (`">="`), while queries using `$gte` keep working.
- **Negative / tradeoffs:**
  - Two spellings for four operators: every implementation and the conformance suite must cover both, and queries may mix styles.
  - Breaking change for nearly every existing query, including every conformance case and gallery example. It must land before v1.0 is published.
  - Output keys literally named `"="` or `"..."` now require `$object` or `$literal`.
- **Follow-up (when accepted), kept in sync per the change checklist:**
  - `docs/spec/01-grammar-and-paths.md`: document grammar, adaptation grammar, comparison keys, discrimination rules, forbidden-key list wording.
  - `docs/spec/02-operators-and-semantics.md`: `==` in §2 and all examples.
  - `docs/spec/03-stdlib-v1.md`, `docs/spec/04-pack-stats-v1.md`: examples.
  - `docs/spec/jqt-v1.schema.json`: `"="` root, `"=="` comparison key, `"..."` in object literals.
  - `conformance/cases`: rewrite every case; add cases for `"="` rejected as a comparison key, `">"` rejected as the root key, each symbolic comparison matching its named twin (including `strict` / `lenient` type errors and `@` right-hand sides), `...` inside loops, and literal `"="` / `"..."` keys via `$object`.
  - `@jqt/core`: compiler and error messages; `@jqt/cli` examples; `@jqt/playground` gallery and quick-fixes (`>` → `=`, comparison `=` → `==`).
  - Docs and examples: show both comparison spellings side by side (Decision §5, rule 6) in the spec operator tables, `README.md`, and the playground gallery.
  - `README.md`, `benchmarks/`, typed-contracts plan docs, `docs/plans/jqt-proposal.md` §2–§4, §11, §13.
