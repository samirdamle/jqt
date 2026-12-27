# JQT v1 Specification — Standard Library and Extensions

- **Status:** Draft (PR for [#5](https://github.com/samirdamle/jqt/issues/5))
- **Normative keywords:** `MUST`, `MUST NOT`, `SHOULD`, `MAY` follow RFC 2119.
- **Authoritative ADRs:** [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md), [ADR-0003](../adr/0003-query-operators-and-predicates.md), [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md), [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md), [ADR-0011](../adr/0011-conditional-expressions-and-cases.md)
- **Companion specs:** [`01-grammar-and-paths.md`](01-grammar-and-paths.md), [`02-operators-and-semantics.md`](02-operators-and-semantics.md)

---

## 1. Global Function Rules

1. **Categories:** Built-in functions belong to **`Core`** (17 language primitives) or **`Standard`** (53 curated utilities: text, numbers, dates, collections and objects; [ADR-0016](../adr/0016-text-number-date-and-collection-functions.md) added 22 of them). Host extensions use **`Extensions`** (`$ext.<namespace>.<name>`). Machine-readable manifest: [`stdlib-v1.json`](stdlib-v1.json).
2. **Purity and determinism:** Every `Core` and `Standard` function `MUST` be pure and deterministic. Source inputs `MUST NOT` be mutated.
3. **JSON domain only:** Functions accept and return only the 7 value kinds defined in [`02-operators-and-semantics.md`](02-operators-and-semantics.md) §1 (`MISSING`, `null`, `boolean`, finite `number`, `string`, `array`, `object`). No `undefined`, `NaN`, `Infinity`, functions, symbols, or prototype-chain lookups are allowed.
4. **Error mode contract:** Unless noted otherwise in a function entry, runtime type/input errors raise the listed error code in `strict` mode and return `MISSING` in `lenient` mode. Static errors (`SCHEMA_ERROR`, `ARITY_ERROR`, `INVALID_PATH`, `SHADOWED_BINDING`, `FORBIDDEN_KEY`, `UNKNOWN_FUNCTION`) and resource/host errors (`BUDGET_EXCEEDED`, `EXTENSION_ERROR`) always fail in both modes.
5. **Security:** Any function that reads or writes object keys (`$get`, `$has`, `$set`, `$pick`, `$omit`, `$merge`, `$object`) `MUST` reject `"__proto__"`, `"constructor"`, and `"prototype"` with `FORBIDDEN_KEY`.
6. **Unicode indexing:** String length, slicing, and masking operate on **Unicode code points** (not UTF-16 code units and not locale-dependent grapheme clusters) for deterministic cross-runtime parity.

---

## 2. `Core` Functions (17)

| Function | Parameter form | Return type | Purpose |
|---|---|---|---|
| `$literal` | `<json>` | `<json>` | Return value verbatim without `@` or `$` evaluation |
| `$cases` | `Branch[]` (min 1) | `any \| MISSING` | First matching `{ "?", "=" }` branch; a final branch without `?` is the default |
| `$coalesce` | `Expression[]` (min 1) | `any \| MISSING` | First value that is neither `MISSING` nor `null`; short form `??` |
| `$get` | `{ input, path, default? }` | `any \| MISSING` | Read a path dynamically with optional fallback |
| `$has` | `{ input, path }` | `boolean` | Test whether a path exists (distinguishes `MISSING` vs. `null`) |
| `$set` | `{ input, path, value }` | `object` | Immutably return a copy with `path` set to `value` |
| `$map` | `{ input?, as?, value }` | `array` | Transform each element of an array |
| `$filter` | `{ input?, as?, where }` | `array` | Retain array elements matching predicate `where` |
| `$reduce` | `{ input?, as?, acc, initial, value }` | `any` | Left-fold an array from `initial` into one value |
| `$concat` | `Expression[]` (min 1) | `string` | Concatenate string values; see also `+` |
| `$date` | `string \| number` | `string` | Parse ISO-8601/RFC-3339 string or epoch ms into UTC RFC 3339 |
| `$number` | `number \| string \| boolean` | `number` | Explicitly convert to a finite JSON number |
| `$string` | `any` | `string` | Explicitly convert a JSON value to a string |
| `$boolean` | `any` | `boolean` | Explicitly convert a JSON value to a boolean |
| `$array` | `Expression[] \| Expression` | `array` | Wrap value(s) into an array (omitting `MISSING`) |
| `$object` | `[string, any][]` | `object` | Construct an object from `[key, value]` pairs |
| `$mask` | `{ value, keepStart, keepEnd, mask? }` | `string` | Redact the middle of a string while keeping prefix/suffix |

### Detailed `Core` contracts and edge cases

**Loop arguments** ([ADR-0014](../adr/0014-shorthand-operators-and-optional-as.md) §5): in `$map`, `$filter`, `$reduce`, `$find`, `$groupBy`, `$keyBy`, `$countBy`, `$uniqBy`, `$sortBy` and `$orderBy`, `input` is optional and defaults to `"@"`, and `as` is optional. Without `as`, the element is reachable as the current item. A non-array `input`, including a defaulted `@`, raises `TYPE_ERROR` (`strict`) or returns `MISSING` (`lenient`).

**Operator short forms** (spec `01` §3.5): `??` is `$coalesce`; `+` covers `$add` (all numbers) and `$concat` (all strings) and also concatenates arrays. They are expression forms, not functions, and are not counted here.

1. **`$literal`**: Returns its argument verbatim. No `@` reference parsing, no `$` dispatch, and no `MISSING` omission inside its payload. Always succeeds.
2. **`$cases`** ([ADR-0011](../adr/0011-conditional-expressions-and-cases.md) §6):
   - Required: a non-empty array of branches (`SCHEMA_ERROR` if not an array, `ARITY_ERROR` if empty). Each branch is a conditional expression with `"?"` and/or `"="` and no `":"` (`SCHEMA_ERROR` otherwise).
   - Tests branches in order and returns the first match; later branches are not evaluated. A matching branch without `"="` returns the current item.
   - A branch without `"?"` is the default and `MUST` be last (`SCHEMA_ERROR` otherwise). With no match and no default, returns `MISSING`.
   - Example: `{"$cases": [{"?": {"age": {">=": 65}}, "=": "Senior"}, {"?": {"age": {"$gte": 18}}, "=": "Adult"}, {"=": "Minor"}]}`.
   - Two-way conditionals are written as a conditional expression, `{"?": Q, "=": E, ":": F}` (spec `01` §3.2). `$if` was removed before v1.0.
3. **`$coalesce`**:
   - Required: non-empty array of expressions (`ARITY_ERROR` if empty).
   - Evaluates left to right and short-circuits on the first value that is neither `MISSING` nor `null`.
   - Returns `MISSING` if every argument is `MISSING` or `null`.
   - Example: `{"$coalesce": ["@nick", "@first", "Unknown"]}` → `"Unknown"` when both `@nick` and `@first` are `MISSING` or `null`.
4. **`$get`**:
   - Required: `input`, `path` (string following `PathString` grammar in `01-grammar-and-paths.md` §4). Optional: `default`.
   - Returns `default` (or `MISSING` if omitted) when the path is missing. Preserves explicit `null` (does **not** trigger `default` for `null`).
   - Invalid `path` raises `INVALID_PATH`; forbidden key raises `FORBIDDEN_KEY`.
   - Deviation from Lodash `_.get`: Lodash returns `default` for `undefined`; JQT uses `MISSING` and never treats `null` as missing.
5. **`$has`**:
   - Required: `input`, `path` (valid `PathString`).
   - Returns `true` if `path` resolves to any present value (including `null`, `false`, `0`, `""`); `false` if `MISSING` or if `input` is `MISSING`/`null`/primitive.
   - Deviation from Lodash `_.has`: Own keys only; rejects `FORBIDDEN_KEY`.
6. **`$set`**:
   - Required: `input` (object), `path` (valid `DestinationPathString` — no indexes/wildcards), `value`.
   - Returns a **new deep-copied object** with `path` set to `value`. Never mutates `input`.
   - If `value` evaluates to `MISSING`, omits/deletes the target key from the returned copy.
   - Non-object `input` raises `TYPE_ERROR` (`strict`) or returns `MISSING` (`lenient`).
   - Deviation from Lodash `_.set`: Immutable instead of mutating in place.
7. **`$map`**:
   - Required: `input` (array), `as` (valid `Identifier`), `value` (`Expression`).
   - Returns array of evaluated `value` results in order. Elements evaluating to `MISSING` are omitted.
   - Empty array returns `[]`. `MISSING` or non-array `input` raises `TYPE_ERROR` (`strict`) or returns `MISSING` (`lenient`).
   - Cost: `O(n)` calls; each iteration counts against the step budget.
8. **`$filter`**:
   - Required: `input` (array), `as` (valid `Identifier`), `where` (expression query predicate).
   - Returns a new array containing deep-copied elements for which `where` returns `true`.
   - Empty array returns `[]`. `MISSING` or non-array `input` raises `TYPE_ERROR` (`strict`) or returns `MISSING` (`lenient`).
   - Cost: `O(n)` predicate evaluations.
9. **`$reduce`**:
   - Required: `input` (array), `as` (item `Identifier`), `acc` (accumulator `Identifier`), `initial` (`Expression`), `value` (`Expression`). Missing any required arg raises `ARITY_ERROR`.
   - Both `as` and `acc` follow non-shadowing rules (`SHADOWED_BINDING`) and `as != acc`.
   - Empty array returns `initial` without evaluating `value`.
   - Example: `{"$reduce": {"input": "@items", "as": "it", "acc": "sum", "initial": 0, "value": {"$add": ["@sum", "@it.price"]}}}` → sum of item prices.
10. **`$concat`**:
    - Required: non-empty array of strings (`ARITY_ERROR` if empty).
    - `MISSING`, `null`, or non-string elements raise `TYPE_ERROR` (`strict`). In `lenient`, returns `MISSING` if any element is invalid.
    - No implicit conversion of numbers/booleans (use `$string`).
    - Example: `{"$concat": ["@first", " ", "@last"]}` → `"Ada Lovelace"`.
11. **`$date`**:
    - Accepts:
      - **ISO-8601 / RFC 3339 date or datetime string** (date-only `"YYYY-MM-DD"` normalizes to `"YYYY-MM-DDT00:00:00.000Z"`; datetimes with offset like `"+02:00"` normalize to UTC `"YYYY-MM-DDTHH:mm:ss.sssZ"`).
      - **Finite number** interpreted as Unix epoch milliseconds.
    - Returns canonical UTC RFC 3339 string (`YYYY-MM-DDTHH:mm:ss.sssZ`) so lexical `$gt`/`$gte`/`$lt`/`$lte` compares instants accurately across timezones.
    - Rejects ambiguous/locale formats (e.g., `"01/02/2026"`), invalid calendar dates (e.g., `"2026-02-30"`), and non-finite numbers with `TYPE_ERROR` (`INVALID_NUMBER` for `NaN`/`Infinity`).
    - Rejects `MISSING`/`null` with `TYPE_ERROR` (`strict`).
    - Supports years `0000`–`9999`, including `0000`–`0099` ([ADR-0016](../adr/0016-text-number-date-and-collection-functions.md) §3). An instant outside that range, from a string or an epoch number, → `TYPE_ERROR`.
12. **`$number`**:
    - Accepts finite `number` (pass-through), decimal numeric `string` (trimmed, no hex/octal/binary/leading `+`, must parse to a finite IEEE-754 double), or `boolean` (`true` → `1`, `false` → `0`).
    - Rejects `""`, `"NaN"`, `"Infinity"`, non-numeric strings, objects, arrays, `null`, and `MISSING` with `TYPE_ERROR` (or `INVALID_NUMBER` if overflow yields `Infinity`).
13. **`$string`**:
    - `string` → unchanged; `number` → shortest decimal representation (`-0` → `"0"`); `boolean` → `"true"` / `"false"`; `null` → `"null"`.
    - `array` / `object` → canonical JSON string serialization.
    - `MISSING` → `TYPE_ERROR` (`strict`) / `MISSING` (`lenient`).
14. **`$boolean`**:
    - `boolean` → unchanged; `number` → `false` for `0` / `-0`, `true` otherwise; `string` → `false` for `""`, `true` otherwise; `null` → `false`; `array`/`object` → `true`.
    - `MISSING` → `TYPE_ERROR` (`strict`) / `MISSING` (`lenient`).
    - Note: `$boolean` is an explicit conversion only; JQT queries never apply truthiness implicitly.
15. **`$array`**:
    - If given an array literal/expression, returns a new array omitting any `MISSING` elements.
    - If given a scalar/object, returns a 1-element array `[val]` (or `[]` if `val` is `MISSING`).
16. **`$object`**:
    - Accepts an array of 2-element `[key, value]` pairs where `key` is a string (`TYPE_ERROR` otherwise).
    - Rejects forbidden prototype keys with `FORBIDDEN_KEY`.
    - Entries whose `value` is `MISSING` are omitted. Duplicate keys keep the last pair in array order.
17. **`$mask`**:
    - Required: `value` (`string`), `keepStart` (non-negative integer), `keepEnd` (non-negative integer). Optional: `mask` (`string`, default `"***"`).
    - Operates on Unicode code points.
    - Negative or non-integer `keepStart`/`keepEnd` raises `TYPE_ERROR` (`strict`).
    - **Short-string rule:** If `codePointLength(value) <= keepStart + keepEnd`, returns `mask` verbatim (never exposes the entire secret string by overlap).
    - Otherwise returns `prefix(keepStart) + mask + suffix(keepEnd)`.
    - Example: `{"$mask": {"value": "alice@example.com", "keepStart": 2, "keepEnd": 4, "mask": "***"}}` → `"al***.com"`.
    - `MISSING`/`null`/non-string `value` raises `TYPE_ERROR` (`strict`) / `MISSING` (`lenient`).

---

## 3. `Standard` Functions (53 — Curated Allowlist & Arithmetic)

Functions marked † were added by [ADR-0016](../adr/0016-text-number-date-and-collection-functions.md). For them, every argument written as a literal is checked when the query compiles: an unknown argument key → `SCHEMA_ERROR`, a missing required key → `ARITY_ERROR` (both at the key's path), and an invalid literal date `format`, `offset` or `unit` → `TYPE_ERROR` (`phase: "validate"`). An argument computed at run time gets the same checks then. Functions that build a string or array charge one `maxSteps` step per code point or element they add, before building it.

### 3.1 Strings (13)

| Function | Parameter form | Return | Edge cases & Lodash deviations |
|---|---|---|---|
| `$uppercase` | `string` | `string` | Locale-independent Unicode uppercase. Non-string / `MISSING` → `TYPE_ERROR`. |
| `$lowercase` | `string` | `string` | Locale-independent Unicode lowercase. Non-string / `MISSING` → `TYPE_ERROR`. |
| `$substring` | `{ value, start, end? }` | `string` | Code-point slice `[start, end)`. Non-negative ints only (negative index → `TYPE_ERROR`). Out-of-bounds `end` clamps to length. |
| `$replace` | `{ value, search, replace, all?, regex? }` | `string` | **Literal substring** replacement by default (`all` defaults to `false`). With `regex: true` †, `search` is an RE2 pattern (linear time, as `~`): `$1`–`$9` in `replace` insert capture groups and `$$` inserts `$`; an invalid pattern → `INVALID_REGEX` (`validate` for a literal pattern, `eval` for one computed at run time, which is `MISSING` in `lenient` mode). Non-string args or non-boolean flags → `TYPE_ERROR`. |
| `$split` † | `{ value, separator }` | `string[]` | Splits on every occurrence of `separator`, keeping empty parts (`"a,,b"` → `["a", "", "b"]`). `""` splits into code points. |
| `$join` † | `{ input, separator? }` | `string` | Joins an array of strings (`separator` default `""`). Non-string elements → `TYPE_ERROR` (convert with `$string`). |
| `$trim` † | `string` | `string` | Removes leading and trailing ECMAScript white space and line terminators. |
| `$trimStart` † | `string` | `string` | Removes leading white space only. |
| `$trimEnd` † | `string` | `string` | Removes trailing white space only. |
| `$padStart` † | `{ value, length, fill? }` | `string` | Pads on the left to `length` code points (non-negative integer) with `fill` (default `" "`), repeated and cut to fit. A value already at or past `length` is unchanged. `fill: ""` → `TYPE_ERROR`. |
| `$padEnd` † | `{ value, length, fill? }` | `string` | Same as `$padStart`, on the right. |
| `$startsWith` † | `{ value, search }` | `boolean` | Case-sensitive prefix test. |
| `$endsWith` † | `{ value, search }` | `boolean` | Case-sensitive suffix test. |

### 3.2 Numbers (14)

| Function | Parameter form | Return | Edge cases & Lodash deviations |
|---|---|---|---|
| `$add` | `number[]` (min 2) | `number` | Left-to-right sum; non-finite overflow → `INVALID_NUMBER`. Empty/1-item → `ARITY_ERROR`. |
| `$subtract` | `[number, number]` | `number` | Returns `a - b`; non-finite overflow → `INVALID_NUMBER`. Wrong length → `ARITY_ERROR`. |
| `$multiply` | `number[]` (min 2) | `number` | Left-to-right product; non-finite overflow → `INVALID_NUMBER`. Empty/1-item → `ARITY_ERROR`. |
| `$divide` | `[number, number]` | `number` | Returns `a / b`. `b === 0` → `DIVISION_BY_ZERO` (`strict`) / `MISSING` (`lenient`). Overflow → `INVALID_NUMBER`. |
| `$modulo` | `[number, number]` | `number` | Returns remainder `a % b`. `b === 0` → `DIVISION_BY_ZERO` (`strict`) / `MISSING` (`lenient`). |
| `$abs` | `number` | `number` | Returns absolute value (`-0` → `0`). Non-number / `MISSING` → `TYPE_ERROR`. |
| `$round` | `{ value, precision? }` | `number` | Half-away-from-zero decimal rounding (`precision` default `0`, non-negative integer). Non-finite → `INVALID_NUMBER`. |
| `$sum` | `number[]` | `number` | Returns `0` for `[]`. Non-number elements → `TYPE_ERROR`. (Lodash `_.sum` concatenates strings on mixed types; JQT rejects them.) |
| `$mean` | `number[]` | `number \| MISSING` | Returns `MISSING` for `[]` (Lodash returns `NaN`, forbidden in JQT). Non-number elements → `TYPE_ERROR`. |
| `$min` | `number[] \| string[]` | `number \| string \| MISSING` | Returns `MISSING` for `[]`. Homogeneous finite numbers or code-point strings only; mixed types → `TYPE_ERROR`. |
| `$max` | `number[] \| string[]` | `number \| string \| MISSING` | Same rules as `$min`. |
| `$floor` † | `number` | `number` | Largest integer not above the value (`-0` → `0`). |
| `$ceil` † | `number` | `number` | Smallest integer not below the value (`-0` → `0`). |
| `$formatNumber` † | `{ value, decimals?, thousands?, decimal? }` | `string` | See §3.2.1. |

#### 3.2.1 `$formatNumber`

1. `decimals` (integer `0`–`20`, larger → `TYPE_ERROR`) rounds half away from zero exactly as `$round` does, then shows exactly that many fraction digits (`2.5` → `"2.50"`). Without `decimals`, the shortest digits that read back as the same number are shown.
2. Output is always plain decimal notation, never exponent form (`1e21` → `"1000000000000000000000"`, `1.5e-7` → `"0.00000015"`). Values at or above 2^53 are integers and are not rounded further.
3. `thousands` (default `""`) separates groups of three integer digits; `decimal` (default `"."`) separates the fraction. No locale is consulted, so `{"value": 1234567.891, "decimals": 2, "thousands": ".", "decimal": ","}` → `"1.234.567,89"` everywhere.
4. A result that rounds to zero has no minus sign (`-0.001` with `decimals: 2` → `"0.00"`).

### 3.3 Collections and Arrays (14)

| Function | Parameter form | Return | Edge cases & Lodash deviations |
|---|---|---|---|
| `$groupBy` | `{ input?, as?, key }` | `object` | Groups elements into arrays keyed by string `key` expression (non-string `key` → `TYPE_ERROR`; `FORBIDDEN_KEY` guarded). Empty `input` → `{}`. |
| `$keyBy` | `{ input?, as?, key }` | `object` | Maps string `key` → last matching element (own-key safe, `FORBIDDEN_KEY` guarded). Empty `input` → `{}`. |
| `$uniq` | `array` | `array` | Deduplicates preserving first occurrence using `deepEqual` (Lodash `_.uniq` uses SameValueZero reference equality for objects). |
| `$uniqBy` | `{ input?, as?, key }` | `array` | Deduplicates by `deepEqual` on evaluated `key` expression, keeping first occurrence. |
| `$sortBy` | `{ input?, as?, key }` | `array` | **Stable** ascending sort by homogeneous `number` or `string` `key`. Mixed types → `TYPE_ERROR` (`strict`) or deterministic rank `number < string < null < MISSING` (`lenient`). |
| `$orderBy` | `{ input?, as?, key, direction? }` | `array` | Same as `$sortBy`, with `direction`: `"asc"` (default) or `"desc"`. Invalid direction → `SCHEMA_ERROR`. |
| `$flatten` | `{ input, depth? }` | `array` | Flattens arrays up to `depth` (default `1`, non-negative integer). Does not recursively unroll unbounded depth by default to prevent DoS. |
| `$chunk` | `{ input, size }` | `array` | Splits array into chunks of positive integer `size` (`size <= 0` → `TYPE_ERROR`). Empty `input` → `[]`. |
| `$compact` | `array` | `array` | **Major Lodash deviation:** Removes **`MISSING` and `null` only**. Preserves `false`, `0`, `""`, `[]`, and `{}`. |
| `$find` | `{ input?, as?, where }` | `any \| MISSING` | Returns deep copy of first element matching `where`, or `MISSING` if none match. Short-circuits on match. |
| `$includes` | `{ input, value }` | `boolean` | For arrays: `deepEqual` membership. For strings: case-sensitive substring (`value` must be string). Other types → `TYPE_ERROR`. |
| `$reverse` † | `array` | `array` | Elements in reverse order (deep copies). |
| `$slice` † | `{ input, start, end? }` | `array` | Elements `[start, end)`; `end` defaults to the length. Negative integers count from the end (`-3` = the last three); out-of-range positions clamp; `start` past `end` → `[]`. Non-integer positions → `TYPE_ERROR`. |
| `$last` † | `array` | `any \| MISSING` | The last element, or `MISSING` for `[]`. Use `[0]` in a path for the first element. |

### 3.4 Objects and Sizing (8)

| Function | Parameter form | Return | Edge cases & Lodash deviations |
|---|---|---|---|
| `$pick` | `{ input, keys }` | `object` | Returns new object containing only listed own keys present in `input` (omits `MISSING`, preserves `null`). Enforces `FORBIDDEN_KEY`. |
| `$omit` | `{ input, keys }` | `object` | Returns new object excluding listed own keys. Enforces `FORBIDDEN_KEY`. |
| `$merge` | `object[]` (min 1) | `object` | **Immutable deep merge** left to right. Nested objects merge recursively; **arrays replace** (not merged by index, diverging from Lodash `_.merge`); `MISSING` values are skipped. Enforces `FORBIDDEN_KEY`. |
| `$size` | `array \| object \| string` | `number` | Array length, own-key count, or Unicode code-point count. Other types / `MISSING` → `TYPE_ERROR`. |
| `$countBy` | `{ input?, as?, key }` | `object` | Counts elements grouped by string `key` expression (own-key safe, `FORBIDDEN_KEY` guarded). Empty `input` → `{}`. |
| `$keys` † | `object` | `string[]` | Own keys in input order. |
| `$values` † | `object` | `array` | Values in input key order. |
| `$entries` † | `object` | `[string, any][]` | `[key, value]` pairs in input key order; `{"$object": {"$entries": x}}` rebuilds `x`. |

### 3.5 Dates and Times (4) †

All four accept what `$date` accepts (an RFC 3339 / ISO 8601 string or epoch milliseconds), use the proleptic Gregorian calendar, and support years `0000`–`9999`: a value or result outside that range → `TYPE_ERROR`. Results that are instants use the canonical `$date` form `YYYY-MM-DDTHH:mm:ss.sssZ`. An `offset` is `"Z"` or `"±HH:MM"` (hours `00`–`23`, minutes `00`–`59`); named time zones are not supported, because their rules change with each tz database release. There is no function for the current time; hosts pass it in the input.

| Function | Parameter form | Return | Rules |
|---|---|---|---|
| `$formatDate` | `{ value, format, offset? }` | `string` | Formats the instant as wall-clock time at `offset` (default `"Z"`). A local date outside `0000`–`9999` → `TYPE_ERROR`. |
| `$parseDate` | `{ value, format, offset? }` | `string` | Reads `value` (a string) with `format`. The whole value must match. Unset fields default to January, day 1, `00:00:00.000`. Without a `Z` / `ZZ` token the text is read at `offset` (default `"Z"`). An impossible date (`31/02/2026`), a 12-hour hour outside `1`–`12`, or a mismatch → `TYPE_ERROR`. |
| `$dateAdd` | `{ value, amount, unit }` | `string` | Adds an integer `amount` (may be negative) of `unit`. `day` and `week` are exact multiples of 24 hours. `month` and `year` keep the time and the day of month, clamped to the target month's last day (`2026-01-31` + 1 month → `2026-02-28`). |
| `$dateDiff` | `{ start, end, unit }` | `number` | Whole units from `start` to `end`, truncated toward zero (negative when `end` is earlier). `month` and `year` count complete calendar months by the `$dateAdd` rule, so adding the result to `start` never passes `end`. |

Units: `"millisecond"`, `"second"`, `"minute"`, `"hour"`, `"day"`, `"week"`, `"month"`, `"year"`. Any other unit → `TYPE_ERROR`.

**Format tokens** (case-sensitive, matched longest first; names are English):

| Token | Meaning | Example | Parse |
|---|---|---|---|
| `YYYY` | 4-digit year | `2026` | yes |
| `YY` | 2-digit year | `26` | no |
| `MMMM` / `MMM` | Month name / first 3 letters | `December` / `Dec` | yes |
| `MM` / `M` | Month, 2-digit / no padding | `07` / `7` | yes |
| `DD` / `D` | Day of month, 2-digit / no padding | `07` / `7` | yes |
| `dddd` / `ddd` | Weekday name / first 3 letters | `Sunday` / `Sun` | no |
| `HH` / `H` | Hour `0`–`23`, 2-digit / no padding | `09` / `9` | yes |
| `hh` / `h` | Hour `1`–`12`, 2-digit / no padding | `09` / `9` | yes, with `A` / `a` |
| `mm` / `m` | Minute, 2-digit / no padding | `05` / `5` | yes |
| `ss` / `s` | Second, 2-digit / no padding | `03` / `3` | yes |
| `SSS` | Millisecond, 3-digit | `042` | yes |
| `A` / `a` | `AM`/`PM` / `am`/`pm` | `PM` / `pm` | yes, with `hh` / `h` |
| `Z` / `ZZ` | Offset `±HH:MM` / `±HHMM` (parse also accepts `Z`) | `+05:30` / `+0530` | yes |
| `X` / `x` | Unix seconds (rounded down) / milliseconds | `1798405509` | no |

1. Text in square brackets is literal (`"[Due] DD MMM"`); `[` without a closing `]` is an error. Characters that are not ASCII letters are literal, and so is `T`, so `"YYYY-MM-DDTHH:mm"` works.
2. Any other unbracketed letter → `TYPE_ERROR`, so typos such as `yyyy` fail instead of printing letters.
3. In `$parseDate`, tokens marked "no" → `TYPE_ERROR`, each field (year, month, day, hour, minute, second, millisecond, AM/PM, offset) may be set once, and `hh` / `h` require `A` / `a` (and the reverse).

---

## 4. Proposal §6–§7 Name Reconciliation

Every function name mentioned in [`docs/plans/jqt-proposal.md`](../plans/jqt-proposal.md) §6 and §7 is accounted for below:

| Proposal name | v1 status | Resolution |
|---|---|---|
| `$avg` (§6) | Standardized | Use `$mean` (avoids duplicate names for the same operation) |
| `$sort` (§6) | Standardized | Use `$sortBy` / `$orderBy` |
| `$group` (§6) | Standardized | Use `$groupBy` |
| `$count` (§6) | Standardized | Use `$size` (for length) or `$countBy` (for grouped counts) |
| All other names in §6–§7 | Included | Specified in §2 (`Core`) and §3 (`Standard`) above |

---

## 5. Lodash Exclusion List (Rejected from v1)

| Lodash family | Examples | Reason excluded |
|---|---|---|
| Mutating functions | `_.set`, `_.unset`, `_.pull`, `_.remove`, `_.assign`, `_.merge` (in-place) | Violates purity invariant (ADR-0005); JQT exposes immutable equivalents only where listed |
| JS runtime / prototype helpers | `_.bind`, `_.wrap`, `_.memoize`, `_.create`, `_.clone` of class instances, `_.functions`, `_.isRegExp`, `_.isSymbol` | Non-JSON runtime concepts |
| Non-deterministic functions | `_.random`, `_.now`, `_.uniqueId`, `_.shuffle`, `_.sample` | Breaks deterministic evaluation (ADR-0005) |
| Arbitrary code / template execution | `_.template`, `_.attempt`, `_.cond` with JS functions | Security/RCE surface and non-JSON arguments |
| Falsey-coercing utilities | Lodash `_.compact` behavior (`false`/`0`/`""` stripped) | Violates JQT's distinct `MISSING`/`null`/`false` rule |
| Deep unbounded utilities | `_.flattenDeep` | Unbounded recursion/DoS risk; use `$flatten` with explicit `depth` |

---

## 6. Host Extension Registration Contract (`Extensions`)

Per [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md):

1. **Namespace:** Extensions `MUST` be registered as `$ext.<namespace>.<name>` matching `^\$ext\.[a-z][A-Za-z0-9_]*\.[a-z][A-Za-z0-9_]*$`.
2. **No built-in overrides:** Registrations colliding with `Core` or `Standard` names `MUST` be rejected at registration time.
3. **Metadata descriptor:** Every extension `MUST` supply:

```json
{
  "name": "$ext.billing.taxRate",
  "version": "1.0.0",
  "inputSchema": { "type": "string" },
  "outputType": "number",
  "pure": true,
  "deterministic": true
}
```

| Field | Type | Default / Rule |
|---|---|---|
| `name` | string | Required namespaced ID (`$ext.<ns>.<name>`) |
| `version` | string | Required semver string |
| `inputSchema` | object | JSON Schema Draft 2020-12 validating the evaluated argument |
| `outputType` | string | One of `"null" \| "boolean" \| "number" \| "string" \| "array" \| "object" \| "any"` |
| `pure` | boolean | Default `true`; non-pure extensions should require explicit host opt-in |
| `deterministic` | boolean | Default `true`; non-deterministic extensions should require explicit host opt-in |

4. **Error handling:** Any uncaught exception or invalid non-JSON return value (for example `NaN`, `undefined`, function) from an extension handler `MUST` be wrapped as `EXTENSION_ERROR` (`phase: "eval"`). It never silently passes through, even in `lenient` mode.

### Recommended Default Resource Budgets

Implementations `SHOULD` enforce these configurable defaults (violations raise `BUDGET_EXCEEDED`):

| Budget | Recommended default |
|---|---|
| `maxDepth` | `64` nested AST / recursion frames |
| `maxSteps` | `100_000` evaluation steps per document |
| `maxTimeoutMs` | `100` ms per document (Web Worker / host timer) |
| `maxOutputBytes` | `10_485_760` bytes (10 MiB serialized JSON) |

---

## 7. Schema Note for Issue #6

When writing the conformance test suite ([#6](https://github.com/samirdamle/jqt/issues/6)), tighten `docs/spec/jqt-v1.schema.json` to add explicit structural validation for `$reduce`'s named arguments (`input`, `as`, `acc`, `initial`, `value`) alongside `$cases`, `$map`, and `$filter`.
