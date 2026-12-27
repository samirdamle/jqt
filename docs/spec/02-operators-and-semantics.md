# JQT v1 Specification — Operators, Semantics, and Error Registry

- **Status:** Draft (PR for [#4](https://github.com/samirdamle/jqt/issues/4))
- **Normative keywords:** `MUST`, `MUST NOT`, `SHOULD`, `MAY` follow RFC 2119.
- **Authoritative ADRs:** [ADR-0003](../adr/0003-query-operators-and-predicates.md), [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md), [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md), [ADR-0011](../adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md), [ADR-0013](../adr/0013-logical-and-or-symbols.md)
- **Companion spec:** [`01-grammar-and-paths.md`](01-grammar-and-paths.md)

---

## 1. Value Domain

Every runtime value in JQT v1 belongs to one of 7 disjoint kinds:

1. `MISSING` (internal sentinel; never serialized directly into JSON output)
2. `null`
3. `boolean` (`true`, `false`)
4. `number` (finite IEEE-754 double only; `NaN`, `Infinity`, and `-Infinity` are forbidden)
5. `string` (Unicode scalar sequence)
6. `array` (ordered sequence of JSON values)
7. `object` (unordered map from string keys to JSON values; own keys only, no prototype chain)

**Invariant:** `MISSING`, `null`, and `false` are strictly distinct in all contexts. Implementations `MUST NOT` use host-language truthiness.

---

## 2. Equality Operators (`==` and `!=`)

### 2.1 Deep structural equality (`deepEqual(a, b)`)
- **Different JSON types:** `false` (no implicit coercion: `"100" != 100`, `false != 0`, `false != ""`, `null != false`).
- **`null`:** `deepEqual(null, null) === true`.
- **`boolean`:** same boolean value.
- **`number`:** finite IEEE-754 numeric equality (`-0` equals `+0`, `1` equals `1.0`). Non-finite numbers raise `INVALID_NUMBER`.
- **`string`:** identical sequence of Unicode code points (case-sensitive, no implicit Unicode normalization).
- **`array`:** same length and `deepEqual(a[i], b[i])` for every index `i` (order matters).
- **`object`:** identical own-key sets and `deepEqual(a[k], b[k])` for every key `k` (key order does not matter).

### 2.2 Evaluation table

| LHS | RHS | `==` (`strict` / `lenient`) | `!=` (`strict` / `lenient`) |
|---|---|---|---|
| `MISSING` | any JSON value (including `null`) | `false` / `false` | `false` / `false` |
| `null` | `null` | `true` / `true` | `false` / `false` |
| `null` | non-`null` JSON value | `false` / `false` | `true` / `true` |
| same type | same type | `deepEqual(LHS, RHS)` | `!deepEqual(LHS, RHS)` |
| different non-`MISSING` types | different type | `false` / `false` | `true` / `true` |

Note: `{"x": {"==": null}}` matches explicit `null` only. `{"x": {"!=": "ACTIVE"}}` does **not** match documents where `x` is `MISSING`. Use `{"||": [{"x": {"$exists": false}}, {"x": {"!=": "ACTIVE"}}]}` when missing should also match.

---

## 3. Ordering Operators (`>` / `$gt`, `>=` / `$gte`, `<` / `$lt`, `<=` / `$lte`)

Each ordering operator has a symbolic and a named spelling ([ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) §5). Both spellings `MUST` behave identically, including the table below, `strict` / `lenient` behavior and step cost:

```json
{ "?": { "age": { ">=": 18, "<": 65 } } }
```

```json
{ "?": { "age": { "$gte": 18, "$lt": 65 } } }
```

Ordering comparisons are defined strictly for:
- **`number` vs. `number`:** standard numeric order (`-0 === +0`).
- **`string` vs. `string`:** lexical order by Unicode code point (UTF-8 byte order; normalized ISO-8601 dates such as `"2002-01-01"` compare chronologically).

### Evaluation table

| LHS | RHS | `strict` | `lenient` |
|---|---|---|---|
| `MISSING` | any JSON value | `false` | `false` |
| `number` | `number` | numeric compare | numeric compare |
| `string` | `string` | code-point lexical compare | code-point lexical compare |
| `null` | any JSON value | `false` | `false` |
| `boolean` / `array` / `object` | any JSON value | `TYPE_ERROR` (`eval`) | `false` |
| `number` | `string` (or vice versa) | `TYPE_ERROR` (`eval`) | `false` |
| non-`MISSING` | `null` | `false` | `false` |

**Decision locked (closes ADR-0004 follow-up):** Mismatched non-`MISSING`, non-`null` types (such as `number` vs. `string`, or ordering booleans/arrays/objects) raise `TYPE_ERROR` in `strict` mode and return `false` in `lenient` mode.

Rationale:
- `MISSING` and explicit `null` occur normally in sparse JSON records, so they evaluate to `false` without halting queries.
- Comparing `"42"` with `18` or `true` with `false` indicates a schema/data-type defect. Failing loudly in `strict` mode catches pipeline corruption early (ADR-0004).

---

## 4. Pattern Match Operator (`~`)

### Normative rules
1. **Regex flavor:** Implementations `MUST` support the linear-time **RE2-compatible subset** (no backreferences, no lookahead/lookbehind) with Unicode code-point matching. This guarantees immunity to catastrophic backtracking (ReDoS).
2. **Match mode:** Unanchored **substring/partial match** by default, case-sensitive. Authors anchor explicitly with `^` and `$` (for example `"example\\.com$"`).
3. **Pattern validation:** A literal RHS that is not a valid string raises `SCHEMA_ERROR` (`validate`). An invalid regex pattern raises `INVALID_REGEX` (`validate` for static literal patterns, `eval` for dynamically constructed patterns).
4. **Execution limit:** Regex matching still counts against the evaluator's step/timeout budget (`BUDGET_EXCEEDED`).

### Evaluation table

| LHS | RHS | `strict` | `lenient` |
|---|---|---|---|
| `MISSING` | valid pattern string | `false` | `false` |
| `null` | valid pattern string | `false` | `false` |
| `string` | valid pattern string | regex match (`true`/`false`) | regex match (`true`/`false`) |
| `number` / `boolean` / `array` / `object` | valid pattern string | `TYPE_ERROR` (`eval`) | `false` |
| any non-`MISSING` | invalid pattern | `INVALID_REGEX` | `false` |
| any | non-string RHS | `SCHEMA_ERROR` (`validate`) | `SCHEMA_ERROR` (`validate`) |

---

## 5. Membership Operator (`$in`)

Checks whether `LHS` matches any element of array `RHS` using `deepEqual`.

| LHS | RHS | `strict` | `lenient` |
|---|---|---|---|
| `MISSING` | valid array | `false` | `false` |
| any JSON value (incl. `null`) | `[]` | `false` | `false` |
| any JSON value (incl. `null`) | non-empty array | `true` iff any `deepEqual(LHS, el)` | `true` iff any `deepEqual(LHS, el)` |
| any | non-array literal RHS | `SCHEMA_ERROR` (`validate`) | `SCHEMA_ERROR` (`validate`) |

Note: `{"x": {"$in": [null, "N/A"]}}` matches explicit `null` and `"N/A"`, and does **not** match `MISSING`.

---

## 6. Existence Operator (`$exists`)

Checks presence vs. `MISSING` only.

| LHS | RHS | `strict` / `lenient` |
|---|---|---|
| `MISSING` | `true` | `false` |
| `MISSING` | `false` | `true` |
| `null` / `false` / `0` / `""` / `[]` / `{}` / any JSON value | `true` | `true` |
| any JSON value (incl. `null`, `false`) | `false` | `false` |
| any | non-boolean RHS | `SCHEMA_ERROR` (`validate`) |

---

## 7. Containment Operator (`$contains`)

| LHS | RHS | `strict` | `lenient` |
|---|---|---|---|
| `MISSING` | any JSON value | `false` | `false` |
| `null` | any JSON value | `false` | `false` |
| `string` | `string` | case-sensitive substring (`true`/`false`) | case-sensitive substring (`true`/`false`) |
| `string` | non-string | `TYPE_ERROR` (`eval`) | `false` |
| `array` | any JSON value (incl. `null`) | `true` iff any `deepEqual(el, RHS)` | `true` iff any `deepEqual(el, RHS)` |
| `object` | `string` | `true` iff `LHS` has own key `RHS` (no prototype lookup) | `true` iff `LHS` has own key `RHS` |
| `object` | non-string | `TYPE_ERROR` (`eval`) | `false` |
| `number` / `boolean` | any JSON value | `TYPE_ERROR` (`eval`) | `false` |

Note: `""` is contained in every string (`"abc" $contains ""` is `true`).

---

## 8. Array Quantifiers (`$some`, `$every`, `$none`)

Each quantifier takes `{"as"?: <Identifier>, "where": <ExprQuery>}` inside a `ComparisonObj` ([ADR-0008](../adr/0008-spec-v1-hardening-and-api-contract.md)). `as` is optional; without it the element is reachable as the current item ([ADR-0014](../adr/0014-shorthand-operators-and-optional-as.md) §5).

| LHS | `$some` | `$every` | `$none` |
|---|---|---|---|
| `MISSING` | `false` | `false` | `false` |
| `[]` (empty array) | `false` | `true` (vacuous) | `true` |
| non-empty array | `true` on first matching element (short-circuit) | `false` on first non-matching element (short-circuit) | `false` on first matching element (short-circuit) |
| non-array (`strict`) | `TYPE_ERROR` (`eval`) | `TYPE_ERROR` (`eval`) | `TYPE_ERROR` (`eval`) |
| non-array (`lenient`) | `false` | `false` | `false` |

### Field-to-field RHS comparisons
Inside every predicate, comparison RHS values starting with `@` resolve against the active scope (or `@@` root). Wrap literal strings starting with `@` in `{"$literal": "@..."}`. If a field-to-field RHS resolves to `MISSING`, comparisons behave identically to a `MISSING` operand (`false`, never error).

---

## 9. Boolean Composition (`&&`, `||`, `!`)

1. **`&&` (AND):** Evaluates operands **left to right** and **short-circuits** on the first `false`. Returns `true` only if every operand evaluates to `true`.
2. **`||` (OR):** Evaluates operands **left to right** and **short-circuits** on the first `true`. Returns `false` only if every operand evaluates to `false`.
3. **`!` (NOT):** Evaluates its operand and negates `true` ↔ `false`.
4. **Error propagation:** In `strict` mode, if an evaluated operand raises an error, `&&`, `||`, and `!` propagate that error immediately. `!` **never** converts an error into `true`.
5. **Multiple entries in `ImplicitAnd` / `ComparisonObj`:** Evaluated left to right with the same short-circuit semantics as `&&`.
6. **Not a value fallback:** Unlike JavaScript, `||` exists only inside predicates and combines conditions. To fall back between values, use `??` (or `$coalesce`), which skips `MISSING` and `null` but keeps `false`, `0` and `""` (ADR-0004).

Short-circuit guarantee example (safe in `strict` mode even when `age` is a string if guarded by an earlier condition, or when checking `$exists` before downstream comparisons).

---

## 10. Transform & Expression Semantics Summary

1. **Missing field in object output:** If an explicit output expression in an `ObjectExpr` evaluates to `MISSING`, that key is omitted from the output object (ADR-0004).
2. **Missing value inside arrays:** Inside literal `ArrayExpr` (`[a, b]`), an element evaluating to `MISSING` is omitted (consistent with RFC 9535 nodelist behavior).
3. **`$coalesce` / `??`:** Evaluates arguments left to right (short-circuiting on the first value that is neither `MISSING` nor `null`). Returns `MISSING` if every argument is `MISSING` or `null`. Full signature and edge cases are specified in `03-stdlib-v1.md` ([#5](https://github.com/samirdamle/jqt/issues/5)).
4. **Conditional expressions (`{ "?", "=", ":" }`):** Evaluate `?` as a `Query` predicate against the current item. Evaluate **only** the selected branch: `=` (or the current item when `=` is absent) when `true`; `:` when `false`, or `MISSING` if `:` is absent. Unchosen branches do not throw errors or consume step budget. In `lenient` mode a predicate that raises a runtime error is `false`, so `:` is taken ([ADR-0011](../adr/0011-conditional-expressions-and-cases.md)).
5. **`$cases`:** Tests branches in order and evaluates only the first matching branch; later branches are not evaluated. No match without a default yields `MISSING`.
6. **Spread (`...`):** Copies from the current item before explicit sibling keys are evaluated; explicit keys replace spread values at the same key (spec `01` §3.4).
7. **Top-level result:** The top-level document is a conditional over the root. A failed `?` without `:` yields the non-match sentinel. A selected `=` / `:` that evaluates to `MISSING` yields `null`, and the document matches ([ADR-0017](../adr/0017-top-level-missing-result-is-null.md)).
8. **`+`:** Sums all-number operands, joins all-string operands, concatenates all-array operands. Any other mix, including `MISSING` or `null` operands, raises `TYPE_ERROR` (`strict`) or returns `MISSING` (`lenient`); there is no implicit conversion ([ADR-0014](../adr/0014-shorthand-operators-and-optional-as.md) §2).
9. **`|>`:** Evaluates each step with the previous result as the current item and stops with `MISSING` as soon as a value is `MISSING` (spec `01` §3.5).
10. **Number safety:** Arithmetic producing `NaN`, `Infinity`, or `-Infinity` raises `INVALID_NUMBER` (`strict`) or returns `MISSING` (`lenient`). Division by zero raises `DIVISION_BY_ZERO` (`strict`) or returns `MISSING` (`lenient`).

---

## 11. Canonical Error Registry

Every error is a JSON-serializable object:

```json
{
  "code": "TYPE_ERROR",
  "phase": "eval",
  "path": "$.?.age.$gte",
  "message": "Cannot compare number and string with $gte"
}
```

| Field | Type | Description |
|---|---|---|
| `code` | string | Stable machine-readable identifier from the registry below |
| `phase` | `"parse" \| "validate" \| "eval"` | Lifecycle stage where the failure occurred |
| `path` | string | Path inside the JQT query (or document path during `eval`) |
| `message` | string | Concise, actionable human-readable description |

### Complete v1 error code registry

| Code | Phase(s) | Trigger | `strict` | `lenient` |
|---|---|---|---|---|
| `PARSE_ERROR` | `parse`, `validate` | Malformed JSON, invalid `as` identifier, reserved `as` name | Error | Error |
| `INVALID_PATH` | `parse`, `validate` | Malformed reference/spread path, bad escape, negative index, wildcard/index in destination | Error | Error |
| `FORBIDDEN_KEY` | `validate`, `eval` | Prototype-pollution key (`__proto__`, `constructor`, `prototype`) | Error | Error |
| `SCHEMA_ERROR` | `validate` | Top-level `{}` or unknown keys (including `>`), `:` without `?`, invalid `...` shape, mixed `$` and non-`$` keys, extra keys in a conditional or `$cases` branch, misplaced `$cases` default, invalid arg structure or literal operator operand type | Error | Error |
| `INVALID_OPERATOR` | `validate` | Bare `in`/`exists`/`contains`, `=` as a comparison key, `&` or `\|` as a logical key, unknown query operator, empty `&&`/`\|\|` array | Error | Error |
| `COLLISION_ERROR` | `validate` | Duplicate path in a `...` array, duplicate or prefix-overlapping destination in a `...` map | Error | Error |
| `SHADOWED_BINDING` | `validate` | Nested `as` redeclares an active enclosing binding | Error | Error |
| `UNKNOWN_FUNCTION` | `validate` | Unrecognized `$` function (including the removed `$if`) or unregistered `$ext.<ns>.<fn>` | Error | Error |
| `ARITY_ERROR` | `validate`, `eval` | Wrong argument count, missing required named arg for a `$` function, or an empty `$cases` array | Error | Error |
| `INVALID_REGEX` | `validate`, `eval` | Invalid or non-RE2-compatible regex pattern in `~` or in `$replace` with `regex: true` | Error | `false` for `~`, `MISSING` for `$replace` (`eval` only) |
| `INVALID_NUMBER` | `eval` | Non-finite number (`NaN`, `Infinity`, `-Infinity`) in input, comparison, or output | Error | `MISSING` |
| `DIVISION_BY_ZERO` | `eval` | Numeric division or modulo by `0` | Error | `MISSING` |
| `TYPE_ERROR` | `eval` | Incompatible operand type (ordering mismatch, non-string regex LHS, `$contains` on number/bool, `[*]` on non-array, strict stdlib arg mismatch) | Error | `false` (predicates) / `MISSING` (expressions) |
| `BUDGET_EXCEEDED` | `eval` | Recursion depth, step count, regex/eval timeout, or output size exceeded | Error | Error |
| `EXTENSION_ERROR` | `eval` | Unhandled failure raised by a registered `$ext.<ns>.<fn>` handler | Error | Error |

**Invariant:** Static errors (`parse` and `validate`), security errors (`FORBIDDEN_KEY`), resource errors (`BUDGET_EXCEEDED`), and unhandled host extension errors (`EXTENSION_ERROR`) `MUST` always fail even in `lenient` mode.

---

## 12. `strict` vs. `lenient` Summary

- **`strict` (default):** Fail fast with structured errors on type defects, invalid dynamic regexes, division by zero, and missing operands passed to strict functions. Sparse `MISSING` and explicit `null` follow their documented non-error rules in §2–§8.
- **`lenient` (explicit opt-in):** Never coerces types and never bypasses static validation, `FORBIDDEN_KEY`, `BUDGET_EXCEEDED`, or `EXTENSION_ERROR`. Returns `false` for runtime predicate errors and `MISSING` for runtime expression errors.

---

## 13. Formal `maxSteps` Cost Model and Compile Contract

Per [ADR-0008](../adr/0008-spec-v1-hardening-and-api-contract.md), media type is **`application/jqt+json`**.

1. **Deterministic `maxSteps` accounting:** Increment the step counter by `1` for each:
   - AST node evaluation (query operator, comparison, expression, literal, object field).
   - Path segment hop (dot, index, wildcard step), and each value visited by a `..` descendant segment ([ADR-0015](../adr/0015-recursive-descent.md)).
   - Loop iteration (`$map`, `$filter`, `$reduce`, `$some`, `$every`, `$none`, `$groupBy`, `$keyBy`, `$countBy`, `$uniqBy`, `$sortBy`, `$orderBy`, `$find`), and each `$cases` branch tested.
   - A conditional expression is one AST node; only its selected branch adds further steps.
   - An operator expression (`+`, `??`, `|>`) is one AST node plus the steps of the operands it evaluates.
   - Regex match attempt (`~`, and `$replace` with `regex: true`).
   - Each code point or element added by `$split`, `$join`, `$padStart`, `$padEnd`, `$keys`, `$values`, `$entries`, `$reverse` and `$slice`, charged before it is built ([ADR-0016](../adr/0016-text-number-date-and-collection-functions.md) §5).
2. **Compile-once API contract:**
   - `compile(query, options?) -> CompiledQuery` runs `parse` + `validate` + path parsing + RE2 regex compilation once and returns an immutable plan.
   - `evaluate(compiled, doc)` runs single-document execution against the frozen plan.
   - `evaluateMany(compiled, docs)` runs batch array execution.
   - Streaming adapters expose `AsyncIterable<JsonValue>` and Web Standard `TransformStream` over the same pure kernel.
