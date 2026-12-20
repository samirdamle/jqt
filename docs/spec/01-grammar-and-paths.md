# JQT v1 Specification — Grammar and Reference Paths

- **Status:** Draft (PR for [#3](https://github.com/samirdamle/jqt/issues/3))
- **Normative keywords:** `MUST`, `MUST NOT`, `SHOULD`, `MAY` follow RFC 2119.
- **Authoritative ADRs:** [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md), [ADR-0002](../adr/0002-projection-renaming-and-collisions.md), [ADR-0003](../adr/0003-query-operators-and-predicates.md), [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md)
- **Companion schema:** [`jqt-v1.schema.json`](jqt-v1.schema.json) (JSON Schema Draft 2020-12)

---

## 1. Top-Level Document Grammar

A JQT v1 document `MUST` be a JSON object containing `?`, `>`, or both.

```ebnf
Document       ::= "{" VersionMember? TopMember ("," TopMember)* "}"   (* at least one of "?" or ">" *)
VersionMember  ::= '"$version"' ":" '"1.0"'
TopMember      ::= QueryMember | AdaptMember
QueryMember    ::= '"?"' ":" Query
AdaptMember    ::= '">"' ":" Adaptation
```

### Normative rules
1. Optional top-level `"$version"` defaults to `"1.0"` when omitted. Unsupported version values `MUST` raise `SCHEMA_ERROR` (`phase: "validate"`). Media type: `application/jqt+json` ([ADR-0008](../adr/0008-spec-v1-hardening-and-api-contract.md)).
2. Unknown top-level keys `MUST` be rejected with `SCHEMA_ERROR` (`phase: "validate"`).
3. An empty document `{}` or version-only `{"$version": "1.0"}` `MUST` be rejected with `SCHEMA_ERROR` (`phase: "validate"`).
4. Omitting `?` matches every input document.
5. Omitting `>` returns matched documents unchanged (immutable deep copy).
6. When both `?` and `>` are present, the evaluator runs `?` first. If `?` returns `false`, `>` `MUST NOT` execute and evaluation returns the non-match sentinel (see [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md)).

---

## 2. Query Grammar (`?` and embedded predicates)

The same `Query` grammar governs top-level `?` and embedded predicates inside `$if.when` and `$filter.where`.

```ebnf
Query          ::= AndExpr | OrExpr | NotExpr | ImplicitAnd

AndExpr        ::= "{" '"&"' ":" "[" Query ("," Query)* "]" "}"    (* min 1 item *)
OrExpr         ::= "{" '"|"' ":" "[" Query ("," Query)* "]" "}"    (* min 1 item *)
NotExpr        ::= "{" '"!"' ":" Query "}"

ImplicitAnd    ::= "{" FieldCond ("," FieldCond)* "}"              (* min 1 entry *)
FieldCond      ::= PathKey ":" ComparisonObj

ComparisonObj  ::= "{" CompEntry ("," CompEntry)* "}"              (* min 1 entry *)
CompEntry      ::= '"="' ":" CompRhs
                 | '"!="' ":" CompRhs
                 | '"~"' ":" (String | Reference | LiteralExpr)
                 | '"$gt"' ":" CompRhs
                 | '"$gte"' ":" CompRhs
                 | '"$lt"' ":" CompRhs
                 | '"$lte"' ":" CompRhs
                 | '"$in"' ":" (Array | Reference | LiteralExpr)
                 | '"$exists"' ":" Boolean
                 | '"$contains"' ":" CompRhs
                 | '"$some"' ":" QuantifierObj
                 | '"$every"' ":" QuantifierObj
                 | '"$none"' ":" QuantifierObj

CompRhs        ::= LiteralJsonValue | Reference | LiteralExpr
QuantifierObj  ::= "{" '"as"' ":" Identifier "," '"where"' ":" ExprQuery "}"
```

### Normative rules
1. Logical operator objects (`&`, `|`, `!`) `MUST NOT` contain sibling keys. Unknown sibling keys `MUST` raise `SCHEMA_ERROR`.
2. Empty arrays in `&` (`{"&": []}`) and `|` (`{"|": []}`) `MUST` be rejected during static validation with `INVALID_OPERATOR` (`phase: "validate"`).
3. Empty predicate objects (`{}`) and empty comparison objects (`{"dept": {}}`) `MUST` be rejected with `SCHEMA_ERROR`.
4. Multiple entries inside `ImplicitAnd` are logically ANDed. Multiple entries inside `ComparisonObj` (for example `{"age": {"$gte": 18, "$lt": 65}}`) are also logically ANDed.
5. Bare operator names `in`, `exists`, and `contains` `MUST` be rejected with `INVALID_OPERATOR` (use `$in`, `$exists`, `$contains` per ADR-0003).
6. In top-level `?`, a `PathKey` is a source path without a required leading `@` (for example `"dept"` or `"profile.id"`). Inside expression predicates (`$if.when`, `$filter.where`), a `PathKey` `MUST` be a valid reference starting with `@` (for example `"@age"` or `"@order.amount"`).
7. A `PathKey` `MUST` parse under the path grammar in §4 (without the leading `@` when in top-level `?`, or with the leading `@` when in expression predicates).
8. Comparison operator keys starting with `$` outside the allowed set `MUST` raise `INVALID_OPERATOR`.
9. `$exists` requires a boolean value (`true` or `false`); `$in` requires a JSON array or `@` reference; `~` requires a JSON string or `@` reference. Violations raise `SCHEMA_ERROR` or `TYPE_ERROR`.
10. Comparison RHS values starting with `@` are parsed as references (field-to-field comparison). Wrap literal strings starting with `@` in `{"$literal": "@..."}` ([ADR-0008](../adr/0008-spec-v1-hardening-and-api-contract.md)).
11. `$some`, `$every`, and `$none` take `{"as": <Identifier>, "where": <ExprQuery>}` and obey lexical non-shadowing rules (§5).
12. Full operator evaluation semantics live in `docs/spec/02-operators-and-semantics.md` ([#4](https://github.com/samirdamle/jqt/issues/4)).

---

## 3. Adaptation Grammar (`>`) and Expressions

```ebnf
Adaptation     ::= "{" (AdaptEntry ("," AdaptEntry)*)? "}"
AdaptEntry     ::= '"="' ":" Projection | OutputKey ":" Expression

Projection     ::= "true"
                 | "[" PathString ("," PathString)* "]"            (* min 1, unique *)
                 | "{" (PathString ":" PathString) ("," PathString ":" PathString)* "}"  (* min 1 *)

Expression     ::= Null | Boolean | Number
                 | LiteralString                                   (* does NOT start with "@" *)
                 | Reference                                       (* starts with "@" *)
                 | ArrayExpr
                 | LiteralExpr
                 | IfExpr
                 | MapExpr
                 | FilterExpr
                 | FunctionExpr
                 | ObjectExpr

ArrayExpr      ::= "[" (Expression ("," Expression)*)? "]"
LiteralExpr    ::= "{" '"$literal"' ":" JsonValue "}"
IfExpr         ::= "{" '"$if"' ":" "{"
                      '"when"' ":" Query ","
                      '"then"' ":" Expression
                      ("," '"else"' ":" Expression)?
                   "}" "}"
MapExpr        ::= "{" '"$map"' ":" "{"
                      '"input"' ":" Expression ","
                      '"as"' ":" Identifier ","
                      '"value"' ":" Expression
                   "}" "}"
FilterExpr     ::= "{" '"$filter"' ":" "{"
                      '"input"' ":" Expression ","
                      '"as"' ":" Identifier ","
                      '"where"' ":" Query
                   "}" "}"
FunctionExpr   ::= "{" FuncName ":" Expression "}"
FuncName       ::= "$" CoreStdName | "$ext." ExtNamespace "." ExtName
ObjectExpr     ::= "{" (OutputKey ":" Expression ("," OutputKey ":" Expression)*)? "}"
                   (* NO key in ObjectExpr may start with "$" *)
```

### Normative rules
1. **Empty `>`:** `{ ">": {} }` is valid and produces `{}`.
2. **`=` projection placement:** `"="` is a projection operator only as a direct property of the top-level `>` object. Inside nested `ObjectExpr` values, `"="` is a normal output key.
3. **Invalid `=` values:** Values other than `true`, a non-empty array of valid unique path strings, or a non-empty object mapping valid source path strings to valid destination path strings `MUST` raise `SCHEMA_ERROR` (`phase: "validate"`).
4. **Copy-list uniqueness:** Duplicate entries in `"=": ["a", "a"]` `MUST` raise `COLLISION_ERROR` (`phase: "validate"`).
5. **Copy-map collision detection:** In `"=": { "<src>": "<dest>" }`, two entries whose normalized destination paths collide `MUST` raise `COLLISION_ERROR` (`phase: "validate"`). Two entries where one destination is a strict prefix of another (for example `"a"` and `"a.b"`) `MUST` also raise `COLLISION_ERROR`.
6. **`=` vs. explicit `>` override:** Explicit sibling output keys in `>` override values produced by `=` at the same destination path (ADR-0002).
   - **Deep override rule:** When `"=": true` (or a nested `=` copy) produces an object at key `k`, and `>` explicitly sets `k` to a new value, the explicit value **replaces** the entire value at `k`. It does **not** deep-merge. Use `$merge` for deep merging.
7. **Object vs. function discrimination:** During static parsing, any object expression containing a key starting with `$` is parsed as a `LiteralExpr`, `IfExpr`, `MapExpr`, `FilterExpr`, or `FunctionExpr`. It `MUST` have **exactly one** key. Mixing `$` keys with non-`$` keys in the same object `MUST` raise `SCHEMA_ERROR`.
8. **Plain strings vs. references:** In expression position, any JSON string beginning with `@` is parsed as a `Reference`. A literal string beginning with `@` `MUST` be wrapped in `{"$literal": "@..."}`. Backslash escaping (`\@`) is **not** recognized (ADR-0001).
9. **Inside `$literal`:** The value of `$literal` is returned verbatim without reference parsing or function evaluation.
10. **Optional `$if.else`:** If `else` is omitted in `$if` and `when` evaluates to `false`, `$if` evaluates to `MISSING` (omitted when assigned to an object field; see ADR-0004).
11. **Constructed output key restrictions:** Output keys in `>` and `ObjectExpr` `MUST NOT` be forbidden prototype keys (§6).

---

## 4. Reference Path Grammar (RFC 9535 Subset)

```ebnf
Reference      ::= RootRef | CurrentRef | PathRef
RootRef        ::= "@@" SubPath?
CurrentRef     ::= "@"
PathRef        ::= "@" FirstSegment SubPath?

FirstSegment   ::= UnquotedName | BracketKey | IndexSegment | WildcardSegment
SubPath        ::= Segment+
Segment        ::= "." UnquotedName | BracketKey | IndexSegment | WildcardSegment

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

Note on `PathString` inside `=` and top-level `?`: uses the same segment grammar **without** the leading `@` (`FirstSegment SubPath?`).

### Normative rules
1. **Valid JSON escaping in `BracketKey`:** Double-quoted keys inside `[...]` use standard JSON string escaping rules (`\"`, `\\`, `\/`, `\b`, `\f`, `\n`, `\r`, `\t`, `\uXXXX`). Malformed escapes `MUST` raise `INVALID_PATH` (`phase: "parse"`).
2. **Leading/trailing dots and empty segments:** Paths such as `@.`, `@a.`, `@.a`, `@a..b`, and `@[]` `MUST` raise `INVALID_PATH` (`phase: "parse"`).
3. **Negative or non-numeric indexes:** Paths such as `@orders[-1]`, `@orders[01]` (leading zero), and `@orders[foo]` `MUST` raise `INVALID_PATH` (`phase: "parse"`).
4. **Wildcard semantics (`[*]`):**
   - Applying `[*]` to an array produces a JSON array of the selected values in index order.
   - Missing child fields inside wildcarded elements are omitted from the resulting array (matching RFC 9535 nodelist behavior; if no element matches, the result is `[]`).
   - **Nested wildcards** (for example `@orders[*].items[*].sku`) **flatten** one level per wildcard into a single array of matched values (matching RFC 9535). Use nested `$map` expressions to preserve multi-dimensional array structure.
   - Applying `[*]` to a non-array (except `MISSING`, which yields `MISSING`) raises `TYPE_ERROR` in strict mode.
5. **Single-element bracket keys with special characters:** Property names containing `.`, `[`, `]`, `"`, `\`, whitespace, leading `@`, or leading `$` `MUST` be referenced with `BracketKey` (for example `@@["user.name"]`, `@["$id"]`).
6. **Destination paths in `=`:** Destination paths in `=` object maps `MUST` contain only `UnquotedName` and `BracketKey` segments (array indexes and wildcards are forbidden as destination paths and raise `INVALID_PATH`).
7. **Unquoted key `=` note:** Output keys in `>` outside `=` are literal JSON property names, not paths. Only keys/values inside `=` are parsed as paths.

---

## 5. Lexical Scoping Rules (`as` Bindings)

```ebnf
Identifier     ::= [A-Za-z_] [A-Za-z0-9_]*
```

### Normative rules
1. **Valid identifiers:** `as` values `MUST` match `^[A-Za-z_][A-Za-z0-9_]*$`. Invalid names raise `PARSE_ERROR` (`phase: "validate"`).
2. **Reserved identifiers:** `as` `MUST NOT` equal `"true"`, `"false"`, or `"null"`. Violations raise `PARSE_ERROR` (`phase: "validate"`).
3. **No shadowing:** An `as` binding `MUST NOT` reuse the name of an active `as` binding in any enclosing scope. Violations raise `SHADOWED_BINDING` (`phase: "validate"`).
4. **Resolution order for `@name...`:**
   1. Check active `as` bindings (only one match is possible because shadowing is forbidden).
   2. Otherwise, read property `name` from the current item (`@`).
   3. Note: `@@` always resolves to the root source document regardless of active `as` bindings.
5. **Scope lifetime:** A binding introduced by `$map` or `$filter` is visible only inside that operator's `value` or `where` subtree (not inside `input`, and not in sibling keys).

---

## 6. Security: Forbidden Keys

To prevent prototype-pollution vulnerabilities across JavaScript and JSON-object runtimes:
1. The property names `"__proto__"`, `"constructor"`, and `"prototype"` `MUST` be rejected with `FORBIDDEN_KEY` (`phase: "validate"`) when used in:
   - Any reference path segment (`@__proto__`, `@a["constructor"]`, `@@.prototype`).
   - Any source or destination path inside `=`.
   - Any field key in `?`.
   - Any output key in `>` or `ObjectExpr`.
2. Implementations `MAY` also guard dynamically constructed keys (such as `$object` or `$set` keys) at runtime with `FORBIDDEN_KEY` (`phase: "eval"`).

---

## 7. Static Validation Error Codes

All static errors emit the structured format defined in [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md):

| Code | Phase | Trigger |
|---|---|---|
| `PARSE_ERROR` | `parse` / `validate` | Invalid JSON syntax, invalid `as` identifier, or reserved `as` name |
| `INVALID_PATH` | `parse` / `validate` | Malformed reference or projection path (empty segment, bad escape, negative index, wildcard in destination) |
| `FORBIDDEN_KEY` | `validate` / `eval` | Use of `__proto__`, `constructor`, or `prototype` |
| `SCHEMA_ERROR` | `validate` | Top-level `{}` or unknown keys, invalid `=` shape, mixed `$` and non-`$` keys, invalid arg structure |
| `INVALID_OPERATOR` | `validate` | Bare `in`/`exists`/`contains`, unknown `$` query operator, empty `&`/`|` array |
| `COLLISION_ERROR` | `validate` | Duplicate path in `=` array, duplicate or prefix-overlapping destination paths in `=` map |
| `SHADOWED_BINDING` | `validate` | Nested `as` redeclares an enclosing active binding |
| `UNKNOWN_FUNCTION` | `validate` | Unrecognized `$` function or unregistered `$ext.<ns>.<fn>` |

Runtime error codes (`TYPE_ERROR`, `BUDGET_EXCEEDED`, etc.) are cataloged in `docs/spec/02-operators-and-semantics.md` ([#4](https://github.com/samirdamle/jqt/issues/4)).
