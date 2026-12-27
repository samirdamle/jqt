# JQT v1 Specification — Grammar and Reference Paths

- **Status:** Draft (PR for [#3](https://github.com/samirdamle/jqt/issues/3))
- **Normative keywords:** `MUST`, `MUST NOT`, `SHOULD`, `MAY` follow RFC 2119.
- **Authoritative ADRs:** [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md), [ADR-0002](../adr/0002-projection-renaming-and-collisions.md), [ADR-0003](../adr/0003-query-operators-and-predicates.md), [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md), [ADR-0011](../adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md), [ADR-0013](../adr/0013-logical-and-or-symbols.md)
- **Companion schema:** [`jqt-v1.schema.json`](jqt-v1.schema.json) (JSON Schema Draft 2020-12)

---

## 1. Top-Level Document Grammar

A JQT v1 document `MUST` be a JSON object containing `?`, `=`, or both, plus an optional `:` ([ADR-0011](../adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md)). The top-level grammar equals the conditional-expression grammar of §3, plus `"$version"`.

```ebnf
Document       ::= "{" VersionMember? TopMember ("," TopMember)* "}"   (* at least one of "?" or "=" *)
VersionMember  ::= '"$version"' ":" '"1.0"'
TopMember      ::= QueryMember | TransformMember | ElseMember
QueryMember    ::= '"?"' ":" Query
TransformMember::= '"="' ":" Expression
ElseMember     ::= '":"' ":" Expression                              (* requires "?" *)
```

### Normative rules
1. Optional top-level `"$version"` defaults to `"1.0"` when omitted. Unsupported version values `MUST` raise `SCHEMA_ERROR` (`phase: "validate"`). Media type: `application/jqt+json` ([ADR-0008](../adr/0008-spec-v1-hardening-and-api-contract.md)).
2. Unknown top-level keys `MUST` be rejected with `SCHEMA_ERROR` (`phase: "validate"`). This includes `">"`, the transform key before ADR-0012; implementations `SHOULD` suggest `"="` in the message.
3. An empty document `{}` or version-only `{"$version": "1.0"}` `MUST` be rejected with `SCHEMA_ERROR` (`phase: "validate"`).
4. `":"` without `"?"` `MUST` be rejected with `SCHEMA_ERROR` (`phase: "validate"`), because it can never be reached.
5. Omitting `?` matches every input document.
6. Omitting `=` returns matched documents unchanged (immutable deep copy).
7. The value of `=` is any `Expression` (§3): an object, array, string, number, boolean or `null`.
8. The evaluator runs `?` first. If `?` returns `true`, the result is `=` (or the input when `=` is absent). If `?` returns `false`, the result is `:` when present; otherwise `=` `MUST NOT` execute and evaluation returns the non-match sentinel (see [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md)).
9. At the top level, only a failed `?` without `:` gives the non-match sentinel, which batch and stream adapters drop. If the selected `=` or `:` expression evaluates to `MISSING` (ADR-0004), the result is `null` and the document matches ([ADR-0017](../adr/0017-top-level-missing-result-is-null.md)).

---

## 2. Query Grammar (`?` and embedded predicates)

The same `Query` grammar governs every predicate: top-level `?`, the `?` of a conditional expression or `$cases` branch, `$filter.where`, `$find.where`, and the `where` of `$some`, `$every` and `$none`.

```ebnf
Query          ::= AndExpr | OrExpr | NotExpr | ImplicitAnd

AndExpr        ::= "{" '"&&"' ":" "[" Query ("," Query)* "]" "}"   (* min 1 item *)
OrExpr         ::= "{" '"||"' ":" "[" Query ("," Query)* "]" "}"   (* min 1 item *)
NotExpr        ::= "{" '"!"' ":" Query "}"

ImplicitAnd    ::= "{" FieldCond ("," FieldCond)* "}"              (* min 1 entry *)
FieldCond      ::= PathKey ":" ComparisonObj
PathKey        ::= PathString | Reference                          (* bare path or "@" reference *)

ComparisonObj  ::= "{" CompEntry ("," CompEntry)* "}"              (* min 1 entry *)
CompEntry      ::= '"=="' ":" CompRhs
                 | '"!="' ":" CompRhs
                 | '"~"' ":" (String | Reference | LiteralExpr)
                 | ('">"'  | '"$gt"')  ":" CompRhs
                 | ('">="' | '"$gte"') ":" CompRhs
                 | ('"<"'  | '"$lt"')  ":" CompRhs
                 | ('"<="' | '"$lte"') ":" CompRhs
                 | '"$in"' ":" (Array | Reference | LiteralExpr)
                 | '"$exists"' ":" Boolean
                 | '"$contains"' ":" CompRhs
                 | '"$some"' ":" QuantifierObj
                 | '"$every"' ":" QuantifierObj
                 | '"$none"' ":" QuantifierObj

CompRhs        ::= LiteralJsonValue | Reference | LiteralExpr
QuantifierObj  ::= "{" '"as"' ":" Identifier "," '"where"' ":" Query "}"
```

The ordering operators have a symbolic and a named spelling ([ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) §5). Each pair is the same operator:

| Symbolic | Named | Meaning |
|---|---|---|
| `">"` | `"$gt"` | greater than |
| `">="` | `"$gte"` | greater than or equal |
| `"<"` | `"$lt"` | less than |
| `"<="` | `"$lte"` | less than or equal |

```json
{ "?": { "age": { ">=": 18, "<": 65 }, "status": { "!=": "INACTIVE" } } }
```

```json
{ "?": { "age": { "$gte": 18, "$lt": 65 }, "status": { "!=": "INACTIVE" } } }
```

### Normative rules
1. Logical operator objects (`&&`, `||`, `!`) `MUST NOT` contain sibling keys. Unknown sibling keys `MUST` raise `SCHEMA_ERROR`.
2. Empty arrays in `&&` (`{"&&": []}`) and `||` (`{"||": []}`) `MUST` be rejected during static validation with `INVALID_OPERATOR` (`phase: "validate"`).
3. The single-character keys `"&"` and `"|"` `MUST` be rejected with `INVALID_OPERATOR` (`phase: "validate"`); implementations `SHOULD` suggest `"&&"` / `"||"` ([ADR-0013](../adr/0013-logical-and-or-symbols.md)).
4. Empty predicate objects (`{}`) and empty comparison objects (`{"dept": {}}`) `MUST` be rejected with `SCHEMA_ERROR`.
5. Multiple entries inside `ImplicitAnd` are logically ANDed. Multiple entries inside `ComparisonObj` (for example `{"age": {">=": 18, "<": 65}}`) are also logically ANDed, whichever spelling each entry uses.
6. Equality is `"=="`. A `"="` comparison key `MUST` be rejected with `INVALID_OPERATOR`; implementations `SHOULD` suggest `"=="`.
7. Bare operator names `in`, `exists`, and `contains` `MUST` be rejected with `INVALID_OPERATOR` (use `$in`, `$exists`, `$contains` per ADR-0003).
8. **One path rule** ([ADR-0011](../adr/0011-conditional-expressions-and-cases.md) §3): in every predicate, a bare `PathKey` (for example `"dept"` or `"profile.id"`) reads a field of the **current item**, which is the root at the top level and the element inside a loop. A bare `PathKey` never resolves an `as` binding. An `@`-prefixed `PathKey` (for example `"@age"`, `"@order.amount"` or `"@@.limit"`) is a `Reference` with its §5 meaning. Both forms are valid in every predicate.
9. A `PathKey` `MUST` parse under the path grammar in §4: `PathString` for a bare key, `Reference` for an `@` key.
10. Comparison operator keys outside the allowed set `MUST` raise `INVALID_OPERATOR`.
11. `$exists` requires a boolean value (`true` or `false`); `$in` requires a JSON array or `@` reference; `~` requires a JSON string or `@` reference. Violations raise `SCHEMA_ERROR` or `TYPE_ERROR`.
12. Comparison RHS values starting with `@` are parsed as references (field-to-field comparison). Wrap literal strings starting with `@` in `{"$literal": "@..."}` ([ADR-0008](../adr/0008-spec-v1-hardening-and-api-contract.md)).
13. `$some`, `$every`, and `$none` take `{"as"?: <Identifier>, "where": <Query>}` (`as` optional, ADR-0014 §5) and obey lexical non-shadowing rules (§5).
14. Error `path` values name an operator key as the author wrote it (for example `$.?.age.>=`).
15. Full operator evaluation semantics live in `docs/spec/02-operators-and-semantics.md` ([#4](https://github.com/samirdamle/jqt/issues/4)).

---

## 3. Expressions, Conditionals, Spread and Operators (`=`, `:`, `...`, `+`, `??`, `|>`)

```ebnf
Expression     ::= Null | Boolean | Number
                 | LiteralString                                   (* does NOT start with "@" *)
                 | Reference                                       (* starts with "@" *)
                 | ArrayExpr
                 | LiteralExpr
                 | OperatorExpr
                 | ConditionalExpr
                 | CasesExpr
                 | MapExpr
                 | FilterExpr
                 | FunctionExpr
                 | ObjectExpr

ArrayExpr      ::= "[" (Expression ("," Expression)*)? "]"
LiteralExpr    ::= "{" '"$literal"' ":" JsonValue "}"

OperatorExpr   ::= "{" OperatorKey ":" "[" Expression ("," Expression)* "]" "}"
OperatorKey    ::= '"+"' | '"??"' | '"|>"'                        (* "+", "|>": min 2 operands *)

ConditionalExpr::= "{" CondMember ("," CondMember)* "}"           (* keys from "?", "=", ":" only *)
CondMember     ::= '"?"' ":" Query | '"="' ":" Expression | '":"' ":" Expression
CasesExpr      ::= "{" '"$cases"' ":" "[" Branch ("," Branch)* "]" "}"  (* min 1 *)
Branch         ::= "{" BranchMember ("," BranchMember)* "}"       (* keys from "?", "=" only *)
BranchMember   ::= '"?"' ":" Query | '"="' ":" Expression

MapExpr        ::= "{" '"$map"' ":" "{"
                      ('"input"' ":" Expression ",")?             (* default "@" *)
                      ('"as"' ":" Identifier ",")?                (* optional *)
                      '"value"' ":" Expression
                   "}" "}"                                        (* members in any order *)
FilterExpr     ::= "{" '"$filter"' ":" "{"
                      ('"input"' ":" Expression ",")?
                      ('"as"' ":" Identifier ",")?
                      '"where"' ":" Query
                   "}" "}"
FunctionExpr   ::= "{" FuncName ":" Expression "}"
FuncName       ::= "$" CoreStdName | "$ext." ExtNamespace "." ExtName

ObjectExpr     ::= "{" (ObjectEntry ("," ObjectEntry)*)? "}"
ObjectEntry    ::= '"..."' ":" Spread | OutputKey ":" Expression
                   (* no key may start with "$"; no key may be "?", "=", ":", "+", "??" or "|>";
                      at most one "..." *)
Spread         ::= "true"
                 | "[" PathString ("," PathString)* "]"            (* min 1, unique *)
                 | "{" (PathString ":" PathString) ("," PathString ":" PathString)* "}"  (* min 1 *)
```

### 3.1 Discriminating objects in expression position

An object in expression position is classified in this order ([ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) §4):

1. It contains any key starting with `$` → `LiteralExpr`, `CasesExpr`, `MapExpr`, `FilterExpr` or `FunctionExpr`. It `MUST` have **exactly one** key; mixing `$` keys with other keys `MUST` raise `SCHEMA_ERROR`.
2. It contains any of `"+"`, `"??"`, `"|>"` → `OperatorExpr` ([ADR-0014](../adr/0014-shorthand-operators-and-optional-as.md) §1). It `MUST` have exactly one key (`SCHEMA_ERROR` otherwise) and its value `MUST` be an array (`SCHEMA_ERROR`).
3. It contains any of `"?"`, `"="`, `":"` → `ConditionalExpr`. Any other key alongside them `MUST` raise `SCHEMA_ERROR`.
4. Otherwise → `ObjectExpr`, which may contain one `"..."` key.

Producing a literal output key named `"?"`, `"="`, `":"`, `"..."`, `"+"`, `"??"` or `"|>"` requires `$object` or `$literal`.

### 3.2 Conditional expressions

A conditional is evaluated against the **current item** (`@`): the root at the top level, the element inside a loop ([ADR-0011](../adr/0011-conditional-expressions-and-cases.md) §1).

| Form | Result when `?` matches | Result when `?` does not match |
|---|---|---|
| `{ "?": Q, "=": E, ":": F }` | `E` | `F` |
| `{ "?": Q, "=": E }` | `E` | `MISSING` |
| `{ "?": Q, ":": F }` | current item (deep copy) | `F` |
| `{ "?": Q }` | current item (deep copy) | `MISSING` |
| `{ "=": E }` | `E` (always) | n/a |

1. `":"` without `"?"` `MUST` raise `SCHEMA_ERROR` (`phase: "validate"`).
2. Only the selected branch is evaluated. Unchosen branches neither raise errors nor consume steps.
3. A conditional introduces no binding and does not change the current item.
4. `{ "?": Q }` returns the current item, not a boolean. A boolean is written `{ "?": Q, "=": true, ":": false }`.

### 3.3 `$cases`

```json
{
  "$cases": [
    { "?": { "age": { ">=": 65 } }, "=": "Senior" },
    { "?": { "age": { "$gte": 18 } }, "=": "Adult" },
    { "=": "Minor" }
  ]
}
```

1. The argument `MUST` be an array (`SCHEMA_ERROR`) with at least one branch (`ARITY_ERROR`).
2. Each branch is a conditional without `":"`. A branch with `":"` or any key other than `"?"` and `"="` `MUST` raise `SCHEMA_ERROR`.
3. Branches are tested in order. The first matching branch's result is returned, and later branches are not evaluated. A matching branch without `"="` returns the current item.
4. A branch without `"?"` always matches. It is the default and `MUST` be the last branch; a default anywhere else `MUST` raise `SCHEMA_ERROR`.
5. If no branch matches, the result is `MISSING`.

### 3.4 Spread (`...`)

`"..."` copies fields from the **current item** into the object literal that contains it ([ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) §3). It is valid in any `ObjectExpr`, at any depth, including inside `$map` and other loops.

| Form | Meaning |
|---|---|
| `"...": true` | Deep-copy every field of the current item |
| `"...": ["a", "profile.id"]` | Copy the listed paths, preserving nesting |
| `"...": { "profile.id": "userId" }` | Copy and rename, source path → destination path |

1. **Empty objects:** `{ "=": {} }` is valid and produces `{}`.
2. **Invalid `...` values:** Values other than `true`, a non-empty array of valid unique path strings, or a non-empty object mapping valid source path strings to valid destination path strings `MUST` raise `SCHEMA_ERROR` (`phase: "validate"`).
3. **Copy-list uniqueness:** Duplicate entries in `"...": ["a", "a"]` `MUST` raise `COLLISION_ERROR` (`phase: "validate"`).
4. **Copy-map collision detection:** In `"...": { "<src>": "<dest>" }`, two entries whose normalized destination paths collide `MUST` raise `COLLISION_ERROR` (`phase: "validate"`). Two entries where one destination is a strict prefix of another (for example `"a"` and `"a.b"`) `MUST` also raise `COLLISION_ERROR`.
5. **Missing sources:** Missing source paths are omitted; explicit `null` is preserved (ADR-0004).
6. **Spread vs. explicit keys:** Explicit sibling keys override values produced by `...` at the same destination path (ADR-0002).
   - **Deep override rule:** When `"...": true` (or a path copy) produces an object at key `k`, and the object explicitly sets `k` to a new value, the explicit value **replaces** the entire value at `k`. It does **not** deep-merge. Use `$merge` for deep merging.
7. **Non-object current item:** `"...": true` on a current item that is not an object raises `TYPE_ERROR` in `strict` mode and copies nothing in `lenient` mode.

### 3.5 Operators (`+`, `??`, `|>`)

Operators are expression forms, not functions: they are not in the stdlib manifest and do not change the function counts ([ADR-0014](../adr/0014-shorthand-operators-and-optional-as.md)). Operands are evaluated left to right. Error paths name the operator in brackets, for example `$.=.total["+"]`.

| Operator | Example | Result |
|---|---|---|
| `+` | `{"+": ["@price", "@tax"]}` | Sum when every operand is a number |
| | `{"+": ["@first", " ", "@last"]}` | Concatenation when every operand is a string |
| | `{"+": ["@tags", ["new"]]}` | Concatenation when every operand is an array |
| `??` | `{"??": ["@nick", "@first", "Unknown"]}` | First operand that is neither `MISSING` nor `null` |
| `\|>` | `{"\|>": ["@orders", {"$filter": {"where": Q}}, {"$map": {"value": "@id"}}]}` | Each step evaluated with the previous result as the current item |

1. **`+` arity and types:** `+` `MUST` have at least 2 operands (`ARITY_ERROR`, `phase: "validate"`). If the operands are not all numbers, all strings or all arrays, including any `MISSING`, `null`, boolean or object operand, `+` raises `TYPE_ERROR` in `strict` mode and returns `MISSING` in `lenient` mode. There is no implicit conversion: `{"+": [1, "a"]}` is an error, not `"1a"`.
2. **`+` numbers:** follow `$add`, including `INVALID_NUMBER` on a non-finite result and `-0` normalized to `0`. Array concatenation keeps order and duplicates.
3. **`??`** has the semantics of `$coalesce`: it `MUST` have at least 1 operand (`ARITY_ERROR`), stops at the first operand that is neither `MISSING` nor `null` without evaluating the rest, and returns `MISSING` if none qualifies. `false`, `0` and `""` are values.
4. **`|>`** `MUST` have a value and at least one step (`ARITY_ERROR` with fewer than 2 operands). The first operand is evaluated in the enclosing scope. Each step is evaluated with the previous result as its current item, so `@`, bare predicate keys and `...` refer to that value. `@@` still refers to the root and active `as` bindings stay visible. Steps introduce no binding.
5. **`|>` and `MISSING`:** if the value or any step evaluates to `MISSING`, the pipeline returns `MISSING` and later steps are not evaluated.

### 3.6 Other expression rules

1. **Plain strings vs. references:** In expression position, any JSON string beginning with `@` is parsed as a `Reference`. A literal string beginning with `@` `MUST` be wrapped in `{"$literal": "@..."}`. Backslash escaping (`\@`) is **not** recognized (ADR-0001).
2. **Inside `$literal`:** The value of `$literal` is returned verbatim without reference parsing or function evaluation.
3. **`$if` is removed** ([ADR-0011](../adr/0011-conditional-expressions-and-cases.md) §7). `{"$if": ...}` `MUST` raise `UNKNOWN_FUNCTION`; implementations `SHOULD` suggest the conditional form.
4. **Constructed output key restrictions:** Output keys in `ObjectExpr` `MUST NOT` be forbidden prototype keys (§6).

---

## 4. Reference Path Grammar (RFC 9535 Subset)

```ebnf
Reference      ::= RootRef | CurrentRef | PathRef
RootRef        ::= "@@" SubPath?
CurrentRef     ::= "@"
PathRef        ::= "@" FirstSegment SubPath?

FirstSegment   ::= UnquotedName | BracketKey | IndexSegment | WildcardSegment
                 | DescendantSegment
SubPath        ::= Segment+
Segment        ::= "." UnquotedName | BracketKey | IndexSegment | WildcardSegment
                 | DescendantSegment
DescendantSegment ::= ".." (UnquotedName | BracketKey | IndexSegment | WildcardSegment)

UnquotedName   ::= NameStart NameChar*
NameStart      ::= [A-Za-z_]
NameChar       ::= [A-Za-z0-9_-]

BracketKey     ::= "[" '"' JsonStringChars '"' "]"
IndexSegment   ::= "[" NonNegInt "]"
WildcardSegment::= "[*]"

NonNegInt      ::= "0" | [1-9] [0-9]*
Identifier     ::= [A-Za-z_] [A-Za-z0-9_]*
```

Note on `UnquotedName`: in `FirstSegment`, `@` is followed by `UnquotedName` (for example `@first_name` or `@order.id`), `BracketKey` (for example `@["first.name"]`), `IndexSegment` (for example `@[0]` when the current item is an array), or `WildcardSegment` (for example `@[*]` when the current item is an array). In `RootRef`, `@@` may stand alone or be followed by `SubPath` (for example `@@.currency` or `@@["default.currency"]`).

Note on `PathString` inside `...` and bare predicate keys: uses the same segment grammar **without** the leading `@` (`FirstSegment SubPath?`). `DescendantSegment` is allowed in references and in bare predicate keys only, never in spread paths, rename destinations or `$get` paths (rule 8).

### Normative rules
1. **Valid JSON escaping in `BracketKey`:** Double-quoted keys inside `[...]` use standard JSON string escaping rules (`\"`, `\\`, `\/`, `\b`, `\f`, `\n`, `\r`, `\t`, `\uXXXX`). Malformed escapes `MUST` raise `INVALID_PATH` (`phase: "parse"`).
2. **Leading/trailing dots and empty segments:** Paths such as `@.`, `@a.`, `@.a`, `@a..`, `@a...b`, and `@[]` `MUST` raise `INVALID_PATH` (`phase: "parse"`). `@a..b` is a descendant segment (rule 8).
3. **Negative or non-numeric indexes:** Paths such as `@orders[-1]`, `@orders[01]` (leading zero), and `@orders[foo]` `MUST` raise `INVALID_PATH` (`phase: "parse"`).
4. **Wildcard semantics (`[*]`):**
   - Applying `[*]` to an array produces a JSON array of the selected values in index order.
   - Missing child fields inside wildcarded elements are omitted from the resulting array (matching RFC 9535 nodelist behavior; if no element matches, the result is `[]`).
   - **Nested wildcards** (for example `@orders[*].items[*].sku`) **flatten** one level per wildcard into a single array of matched values (matching RFC 9535). Use nested `$map` expressions to preserve multi-dimensional array structure.
   - Applying `[*]` to a non-array (except `MISSING`, which yields `MISSING`) raises `TYPE_ERROR` in strict mode.
5. **Single-element bracket keys with special characters:** Property names containing `.`, `[`, `]`, `"`, `\`, whitespace, leading `@`, or leading `$` `MUST` be referenced with `BracketKey` (for example `@@["user.name"]`, `@["$id"]`).
6. **Destination paths in `...`:** Destination paths in `...` object maps `MUST` contain only `UnquotedName` and `BracketKey` segments (array indexes and wildcards are forbidden as destination paths and raise `INVALID_PATH`).
7. **Output keys are not paths:** Output keys in an `ObjectExpr` are literal JSON property names, not paths. Only keys and values inside `...` are parsed as paths.
8. **Recursive descent (`..`)** ([ADR-0015](../adr/0015-recursive-descent.md)):
   - `X..name`, `X..["key"]`, `X..[n]` and `X..[*]` visit `X` and every value nested in it in a pre-order, depth-first walk, and collect what the selector picks from each visited value: the named field of each object, element `n` of each array, or every child of each value.
   - Array elements are visited in index order; object members in **input order**, as presented by the host's JSON parser. Implementations whose parser reorders integer-like keys (for example JavaScript) can therefore differ on such keys; conformance cases avoid them.
   - The result is an array (`[]` when nothing matches, or when `X` is a scalar or `null`). A `MISSING` `X` gives `MISSING`, as for `[*]`. Segments after the descendant segment apply to each match and flatten, as after `[*]` (rule 4). `..` never raises `TYPE_ERROR`.
   - Each visited value costs one step (spec `02` §13). The walk `MUST NOT` use host recursion proportional to input depth.
   - `..` in a spread path or rename destination `MUST` raise `INVALID_PATH` (`phase: "parse"`); in a `$get` path, `INVALID_PATH` (`phase: "eval"`).

---

## 5. Lexical Scoping Rules (`as` Bindings)

```ebnf
Identifier     ::= [A-Za-z_] [A-Za-z0-9_]*
```

### Normative rules
1. **Valid identifiers:** `as` values `MUST` match `^[A-Za-z_][A-Za-z0-9_]*$`. Invalid names raise `PARSE_ERROR` (`phase: "validate"`).
2. **Reserved identifiers:** `as` `MUST NOT` equal `"true"`, `"false"`, or `"null"`. Violations raise `PARSE_ERROR` (`phase: "validate"`).
3. **No shadowing:** An `as` binding `MUST NOT` reuse the name of an active `as` binding in any enclosing scope. Violations raise `SHADOWED_BINDING` (`phase: "validate"`).
4. **Resolution order for `@name...`** (bare predicate keys skip step 1, see §2 rule 8):
   1. Check active `as` bindings (only one match is possible because shadowing is forbidden).
   2. Otherwise, read property `name` from the current item (`@`).
   3. Note: `@@` always resolves to the root source document regardless of active `as` bindings.
5. **Optional `as` and `input`** ([ADR-0014](../adr/0014-shorthand-operators-and-optional-as.md) §5): in every loop (`$map`, `$filter`, `$find`, `$reduce`, `$groupBy`, `$keyBy`, `$countBy`, `$uniqBy`, `$sortBy`, `$orderBy`) and in the `$some` / `$every` / `$none` quantifiers, `as` is optional. Without `as`, no binding is introduced and the element is reachable only as the current item (`@`, `@field`, bare predicate keys, `...`). In loops, `input` is optional and defaults to `"@"`. `$reduce` still requires `acc`, `initial` and `value`.
6. **Scope lifetime:** A binding introduced by `$map`, `$filter` or another loop is visible only inside that operator's `value` or `where` subtree (not inside `input`, and not in sibling keys).

---

## 6. Security: Forbidden Keys

To prevent prototype-pollution vulnerabilities across JavaScript and JSON-object runtimes:
1. The property names `"__proto__"`, `"constructor"`, and `"prototype"` `MUST` be rejected with `FORBIDDEN_KEY` (`phase: "validate"`) when used in:
   - Any reference path segment (`@__proto__`, `@a["constructor"]`, `@@.prototype`).
   - Any source or destination path inside `...`.
   - Any field key in a predicate.
   - Any output key in an `ObjectExpr`.
2. Implementations `MAY` also guard dynamically constructed keys (such as `$object` or `$set` keys) at runtime with `FORBIDDEN_KEY` (`phase: "eval"`).

---

## 7. Static Validation Error Codes

All static errors emit the structured format defined in [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md):

| Code | Phase | Trigger |
|---|---|---|
| `PARSE_ERROR` | `parse` / `validate` | Invalid JSON syntax, invalid `as` identifier, or reserved `as` name |
| `INVALID_PATH` | `parse` / `validate` | Malformed reference or projection path (empty segment, bad escape, negative index, wildcard in destination) |
| `FORBIDDEN_KEY` | `validate` / `eval` | Use of `__proto__`, `constructor`, or `prototype` |
| `SCHEMA_ERROR` | `validate` | Top-level `{}` or unknown keys (including `>`), `:` without `?`, invalid `...` shape, mixed `$` and non-`$` keys, extra keys in a conditional, misplaced `$cases` default, invalid arg structure |
| `INVALID_OPERATOR` | `validate` | Bare `in`/`exists`/`contains`, `=` as a comparison key, `&` or `\|` as a logical key, unknown query operator, empty `&&`/`\|\|` array |
| `COLLISION_ERROR` | `validate` | Duplicate path in a `...` array, duplicate or prefix-overlapping destination paths in a `...` map |
| `SHADOWED_BINDING` | `validate` | Nested `as` redeclares an enclosing active binding |
| `UNKNOWN_FUNCTION` | `validate` | Unrecognized `$` function (including the removed `$if`) or unregistered `$ext.<ns>.<fn>` |
| `ARITY_ERROR` | `validate` | Missing required argument, or an empty `$cases` array |

Runtime error codes (`TYPE_ERROR`, `BUDGET_EXCEEDED`, etc.) are cataloged in `docs/spec/02-operators-and-semantics.md` ([#4](https://github.com/samirdamle/jqt/issues/4)).
