# ADR-0015: Recursive Descent (`..`) in Reference Paths

- **Status:** Accepted
- **Date:** 2026-12-27
- **Related ADRs:** [ADR-0001](0001-references-scoping-and-path-grammar.md), [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0008](0008-spec-v1-hardening-and-api-contract.md), [ADR-0010](0010-typed-contracts-and-shapes.md), [ADR-0011](0011-conditional-expressions-and-cases.md), [ADR-0014](0014-shorthand-operators-and-optional-as.md)

## Context

JQT paths follow a subset of RFC 9535 (JSONPath): names, quoted keys, indexes and `[*]` (spec `01` §4). RFC 9535 also defines a **descendant segment**, `..`, which finds a field at any depth. jq offers the same with `..`, and JSONata with `**`. Today, `@a..b` is an `INVALID_PATH`.

ADR-0014 deferred `..` because three things need a decision first:

1. **Result order.** RFC 9535 leaves the order of object members unspecified, and JSON parsers in different languages do not all keep file order. The conformance suite makes no assumptions about key order.
2. **Cost.** `..` walks the whole subtree, so the step budget must count that walk.
3. **Accidental matches.** `..price` also finds fields that share the name in unrelated parts of the document.

```json
{
  "store": {
    "books": [{ "title": "Dune", "price": 10 }, { "title": "Emma", "price": 8 }],
    "bike": { "color": "red", "price": 20 }
  },
  "fees": { "shipping": { "price": 5 } }
}
```

Here `@..price` would return the three product prices and also the shipping fee.

## Decision

### 1. Syntax

A **descendant segment** is `..` followed by a name, a quoted key, an index or a wildcard:

```ebnf
Segment        ::= "." UnquotedName | BracketKey | IndexSegment | WildcardSegment
                 | DescendantSegment
DescendantSegment ::= ".." UnquotedName | ".." BracketKey | ".." IndexSegment | ".." WildcardSegment
```

| Path | Meaning |
|---|---|
| `@..price` | Every `price` field at any depth under the current item |
| `@store..price` | Every `price` under `store` |
| `@@..id` | Every `id` anywhere in the root document |
| `@..["unit.price"]` | Every field named `unit.price` |
| `@store..books[*].title` | The titles of every `books` array under `store` |
| `@..[0]` | Element 0 of every array at any depth |
| `@store..[*]` | Every value at any depth under `store` |

1. `..` may appear anywhere a segment may, including first (`@..price`) and more than once (`@..order..sku`).
2. `..[*]` and `..[n]` follow RFC 9535. `X..[n]` takes element `n` of every array visited. `X..[*]` takes every child of every visited value, so it lists every value nested in `X`: the children of `X` first, then the children of its first child, and so on (§3). `n` follows the index rules of spec `01` §4: no negative indexes or leading zeros. `..*` without brackets is not accepted, because JQT spells the wildcard `[*]`.
3. `..` is valid in references (`@`, `@@`, `@alias`) in expressions and in bare and `@` predicate keys (`"..price"`, `"@store..price"`).
4. `..` is **not** valid in `PathString`s that address a fixed location: spread paths in `"..."` and their rename destinations (`INVALID_PATH`, `phase: "parse"`), and `$get`'s `path` (`INVALID_PATH`, `phase: "eval"`).
5. Three or more consecutive dots in a path (`@a...b`), and a path ending in `..`, raise `INVALID_PATH`. The `"..."` spread key in object literals is not a path and is unaffected (ADR-0012).

### 2. What it selects

`X..name` visits `X` and every value nested inside it, and collects the `name` field of each visited object that has one. `..["key"]`, `..[n]` and `..[*]` work the same way with their selector. This is RFC 9535's descendant segment.

1. **The starting value counts:** `@..price` includes the current item's own `price`.
2. **Matches can nest:** in `{"a": {"a": 1}}`, `@..a` returns `[{"a": 1}, 1]`. An outer match comes before the matches inside it.
3. **Only objects have fields:** arrays are walked through but never matched by name. Scalars and `null` end the walk on that branch.
4. **The result is an array**, like `[*]`: `[]` when nothing matches, including when the starting value is a scalar or `null`. As with `[*]`, a `MISSING` starting value (for example `@nothing..price`) gives `MISSING`, so an output key is omitted. `..` never raises `TYPE_ERROR`.
5. **Segments after `..name` apply to each match and flatten**, as after `[*]` (spec `01` §4 rule 4): `@..book.title` drops books without a `title`.

### 3. Order: input order, as in jq

Matches are returned in a **pre-order, depth-first** walk:

1. Visit a value, then its children.
2. Array elements are visited in index order.
3. **Object members are visited in input order**: the order in which the host's JSON parser presents them, as jq does.

With the example input above, `@..price` returns `[10, 8, 20, 5]`: the books, then the bike, then the shipping fee, as they appear in the file.

**Portability caveat:** input order is fixed for a given implementation and input, but JSON parsers do not all present members in file order. JavaScript, for example, moves integer-like keys such as `"10"` and `"2"` to the front of an object, ascending. Results from `..` can therefore differ between implementations for objects with integer-like keys. The spec states this caveat, and conformance cases for `..` avoid integer-like keys so that they hold in every implementation.

An option to visit keys in sorted (code point) order, which would be identical everywhere, is deferred to a later decision.

### 4. Cost

1. Each value visited during the walk costs **1 step** (ADR-0008), whether or not it matches. A walk over a large document can therefore fail with `BUDGET_EXCEEDED` instead of running unbounded.
2. The walk is iterative, so deep input cannot overflow the host stack, and it does not count against `maxDepth` (nested AST and recursion frames).

### 5. Typed contracts (ADR-0010)

1. With an input shape, `X..name` infers an array of the join of every `name` field reachable in the shape of `X`, for example `["number"]`.
2. If no reachable object shape declares `name` and none is open (`"*"` or `any`), the compiler emits an `UNKNOWN_INPUT_PATH` warning, as for an unknown plain path.
3. `..[n]` and `..[*]` infer an array of the join of every reachable array element, or of every reachable value, respectively. Open shapes make the element `any`.
4. If more than one reachable field is named `name`, the compiler emits a new **`AMBIGUOUS_DESCENT`** warning listing their paths, so accidental matches like the shipping fee are visible at compile time. Warnings never block evaluation.

### 6. Guidance

The spec and README recommend starting the search from the narrowest known path (`@store..price`, not `@..price`) and using `..` when the depth genuinely varies, such as nested categories or trees. When the structure is known, a plain path is faster and cannot match by accident.

## Questions Resolved in Review

1. **Order (§3):** input order is the default, as in jq. A sorted-order option is deferred.
2. **Scope (§1 rule 2):** `..[*]` and `..[n]` are included, with RFC 9535 semantics.



## Alternatives Considered

- **Sorted key order by default:** Identical in every implementation, but differs from jq and from the order users see in their file. Not chosen as the default; a sorted-order option is deferred to a later decision.
- **A `$descendants` function** (`{"$descendants": {"input": "@store", "key": "price"}}`): No new path syntax, but much longer than `@store..price`, and it does not compose with following segments such as `.title`.
- **A `maxDepth` argument on `..`:** Not needed for safety, because the step budget already bounds the walk, and it adds syntax.
- **JSONata's `**`:** `..` is the RFC 9535 and jq spelling, and JQT paths already follow RFC 9535.

## Consequences

- **Positive:**
  - Variable-depth data (trees, nested categories, configuration) can be queried in one path.
  - The result order matches the input file and jq.
  - The budget, the type checker and the new warning make cost and accidental matches visible.
- **Negative / tradeoffs:**
  - Implementations can disagree on the order for objects with integer-like keys (§3 caveat).
  - `..` is easy to over-use on large documents.
  - The path grammar becomes more complex, and spread and `$get` paths accept less than references do.
- **Follow-up, kept in sync per the change checklist:**
  - Spec `01` §4 (grammar, rule 2's `@a..b` example, new rules), spec `02` §13 (step model), the `AMBIGUOUS_DESCENT` warning code.
  - The path parser and evaluator, contracts and shape inference, conformance cases, the JSON Schema's reference pattern if any, the README, and proposal §13.
