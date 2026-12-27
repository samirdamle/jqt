# ADR-0016: Text, Number Formatting, Date and Collection Functions

- **Status:** Accepted
- **Date:** 2026-12-27
- **Related ADRs:** [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0005](0005-stdlib-extensions-and-execution-model.md), [ADR-0008](0008-spec-v1-hardening-and-api-contract.md), [ADR-0010](0010-typed-contracts-and-shapes.md), [ADR-0014](0014-shorthand-operators-and-optional-as.md), [ADR-0015](0015-recursive-descent.md)

## Context

The v1 library (17 `Core` + 31 `Standard` functions) covers selection, arithmetic, case conversion, substring, replace and rounding. It lacks transformations that people reach for in almost every data-mapping task, and that jq, JSONata and Lodash all provide:

| Need | Typical example | v1 |
|---|---|---|
| Split and join text | `"a,b,c"` → `["a","b","c"]` and back | missing |
| Trim and pad | `"  Ada "` → `"Ada"`; `7` → `"007"` | missing |
| Prefix and suffix tests in values | `"INV-12"` starts with `"INV-"` | predicates only (`~`) |
| Floor, ceil, fixed decimals | `2.5` → `"2.50"`; `1234567.8` → `"1,234,567.80"` | `$round` only, number result |
| Date and time formatting | `"2026-12-27T09:05:00Z"` → `"27 Dec 2026, 09:05:00"` | ISO normalization only (`$date`) |
| Parse non-ISO dates | `"27/12/2026"` → ISO | missing |
| Date arithmetic | due date = invoice date + 30 days; age in years | missing |
| Object keys, values, entries | iterate over a map's keys | missing |
| Reverse, slice, last | last 3 events; newest first | missing (`[n]` only) |
| Regex replace | strip non-digits from a phone number | literal `$replace` only |

## Decision

Add 22 `Standard` functions and one option to `$replace`. Each function is pure and deterministic, never coerces types implicitly (ADR-0004), follows the usual `strict` / `lenient` rule (invalid input raises `TYPE_ERROR` in `strict` mode and returns `MISSING` in `lenient` mode), and is listed in `stdlib-v1.json`. Counts become 17 `Core` + 53 `Standard` = 70.

### 1. Text

| Function | Argument | Returns | Behavior |
|---|---|---|---|
| `$split` | `{ value, separator }` | `string[]` | Splits on every occurrence of `separator`; `""` splits into code points. |
| `$join` | `{ input, separator? }` | `string` | Joins an array of strings; `separator` defaults to `""`. Non-string elements are a `TYPE_ERROR` (use `$string` first). |
| `$trim`, `$trimStart`, `$trimEnd` | `string` | `string` | Removes leading and/or trailing white space (ECMAScript `WhiteSpace` and `LineTerminator`). |
| `$padStart`, `$padEnd` | `{ value, length, fill? }` | `string` | Pads to `length` code points with `fill` (default `" "`, non-empty, repeated and cut to fit). A longer value is returned unchanged. |
| `$startsWith`, `$endsWith` | `{ value, search }` | `boolean` | Case-sensitive prefix or suffix test. |

`$replace` gains `regex?: boolean` (default `false`). With `regex: true`, `search` is an RE2 pattern (the same engine as `~`, linear time); `$1`–`$9` in `replace` insert capture groups and `$$` inserts `$`. As for `~`, an invalid literal pattern raises `INVALID_REGEX` when the query compiles; a pattern computed at run time raises it then (`MISSING` in `lenient` mode). Compiled patterns are cached, and each regex replacement costs one step, as a `~` match does. `all` keeps its meaning.

### 2. Numbers

| Function | Argument | Returns | Behavior |
|---|---|---|---|
| `$floor`, `$ceil` | `number` | `number` | Round down or up to an integer; `-0` becomes `0`. |
| `$formatNumber` | `{ value, decimals?, thousands?, decimal? }` | `string` | Plain decimal notation, never exponent form. |

`$formatNumber`:

1. `decimals` (integer 0–20): round half away from zero, as `$round` does, then show exactly that many digits. Without `decimals`, the shortest representation that round-trips is shown, in plain notation (`1e21` → `"1000000000000000000000"`, `1e-7` → `"0.0000001"`).
2. `thousands` (default `""`) separates groups of three integer digits; `decimal` (default `"."`) separates the fraction. `{"value": 1234567.8, "decimals": 2, "thousands": ","}` → `"1,234,567.80"`; with `"thousands": ".", "decimal": ","` → `"1.234.567,80"`.
3. A result that rounds to zero has no minus sign (`-0.001` with 2 decimals → `"0.00"`).
4. Locales are not looked up: the caller passes separators, so output is identical everywhere.

### 3. Dates and times

All date functions accept what `$date` accepts (an RFC 3339 / ISO 8601 string or epoch milliseconds), work on the proleptic Gregorian calendar, and support years `0000`–`9999`; a result outside that range raises `TYPE_ERROR`. Functions that return an instant return the canonical UTC string of `$date` (`YYYY-MM-DDTHH:mm:ss.sssZ`).

**Offsets, not time zones.** An optional `offset` is `"Z"` or `"±HH:MM"`. Named time zones (`"Europe/Paris"`) are not supported: their rules change with each tz database release, which would make results depend on the host. Callers that know the offset of a record pass it in.

| Function | Argument | Returns | Behavior |
|---|---|---|---|
| `$formatDate` | `{ value, format, offset? }` | `string` | Formats the instant at `offset` (default `"Z"`) with the tokens below. |
| `$parseDate` | `{ value, format, offset? }` | `string` | Parses `value` with `format` and returns the canonical UTC string. Without a `Z` / `ZZ` token, the text is read at `offset` (default `"Z"`). |
| `$dateAdd` | `{ value, amount, unit }` | `string` | Adds an integer `amount` (may be negative) of `unit`. |
| `$dateDiff` | `{ start, end, unit }` | `number` | Whole `unit`s from `start` to `end`, truncated toward zero (negative when `end` is earlier). |

Units: `"millisecond"`, `"second"`, `"minute"`, `"hour"`, `"day"`, `"week"`, `"month"`, `"year"`. Days and weeks are exact multiples of 24 hours (UTC has no daylight saving time). Adding months or years keeps the day of month and clamps it to the last day of a shorter month (`2026-01-31` + 1 month → `2026-02-28`). `$dateDiff` in months or years counts complete calendar months, so `$dateDiff` and `$dateAdd` agree: adding the difference never passes `end`.

**Format tokens** (case-sensitive; names are English):

| Token | Output | Token | Output |
|---|---|---|---|
| `YYYY` | `2026` | `HH` / `H` | `09` / `9` (00–23) |
| `YY` | `26` (formatting only) | `hh` / `h` | `09` / `9` (01–12) |
| `MMMM` / `MMM` | `December` / `Dec` | `mm` / `m` | `05` / `5` |
| `MM` / `M` | `12` / `12` | `ss` / `s` | `00` / `0` |
| `DD` / `D` | `07` / `7` | `SSS` | `042` (milliseconds) |
| `dddd` / `ddd` | `Sunday` / `Sun` (formatting only) | `A` / `a` | `AM` / `am` |
| `Z` / `ZZ` | `+05:30` / `+0530` | `X` / `x` | Unix seconds / milliseconds (formatting only) |

1. Text in square brackets is literal: `"[Due on] DD MMM"`. Characters other than ASCII letters are literal. The letter `T` is also literal, so ISO-style formats such as `"YYYY-MM-DDTHH:mm"` work.
2. Any other unbracketed letter raises `TYPE_ERROR`, so typos such as `yyyy` or `mi` fail loudly instead of printing letters.
3. `$parseDate` requires the whole value to match. Missing parts default to January, the 1st and midnight. `hh` / `h` require `A` / `a`. Tokens marked "formatting only" raise `TYPE_ERROR` in a parse format. Invalid dates such as `"31/02/2026"` raise `TYPE_ERROR`.

There is no `$now`: the current time would make evaluation non-deterministic (ADR-0005). Hosts pass the time in the input document.

### 4. Objects and arrays

| Function | Argument | Returns | Behavior |
|---|---|---|---|
| `$keys` | `object` | `string[]` | Own keys in input order (as ADR-0015). |
| `$values` | `object` | `array` | Values in the same order. |
| `$entries` | `object` | `[string, any][]` | `[key, value]` pairs; `{"$object": {"$entries": X}}` rebuilds `X`. |
| `$reverse` | `array` | `array` | Elements in reverse order. |
| `$slice` | `{ input, start, end? }` | `array` | Elements `[start, end)`. Negative integers count from the end (`-3` = the last three), and out-of-range bounds clamp. |
| `$last` | `array` | `any \| MISSING` | The last element, or `MISSING` for `[]`. |

`$first` is not added: `@items[0]` already reads the first element.

### 5. Cost

Functions that build strings or arrays charge one step (ADR-0008) per element or code point they produce, before allocating it, so `{"$padStart": {"value": "", "length": 1e9}}` fails with `BUDGET_EXCEEDED` instead of exhausting memory. This applies to `$split`, `$join`, `$padStart`, `$padEnd`, `$keys`, `$values`, `$entries`, `$reverse` and `$slice`.

### 6. Argument checks

For the new functions and `$replace`, an argument object written as a literal is checked when the query compiles: unknown keys raise `SCHEMA_ERROR`, missing required keys raise `ARITY_ERROR`, and invalid literal date formats, offsets, units and regex patterns are reported then. Values read from the document are checked when they are used.

`$date` changes at the edges: it now accepts years 0000–0099, which it used to reject, and rejects instants after 9999, which it used to print in the six-digit extended form (`+275760-...`).

### 7. Typed contracts (ADR-0010)

Each new function declares its argument and return types next to its implementation. The compiler raises `CONTRACT_ERROR` when an argument's type is proven wrong (for example `$trim` of a proven number), and output inference uses the declared return type (`$keys` → `["string"]`, `$reverse` → the input's array type, `$last` → the element type, optional).

## Alternatives Considered

- **IANA time zones via `Intl`:** Rejected for v1: results would depend on the host's tz database. Revisit with a versioned zone table if needed.
- **Locale-aware number formatting (`Intl.NumberFormat`):** Rejected for the same reason; explicit separators cover the common formats.
- **One `$trim` with a `side` argument:** Rejected for a uniform scalar form; three names match Lodash and JavaScript.
- **`$entries` as `{key, value}` objects (jq):** Rejected so that `$object` round-trips without a new function.
- **`$first`:** Rejected as redundant with `[0]`.
- **Moment.js-style lenient formats (unknown letters printed as-is):** Rejected; silent typos are a common source of wrong output.

## Consequences

- **Positive:** The everyday transformations are built in, deterministic and typed. Number and date output is identical in every implementation.
- **Negative / tradeoffs:** The library grows from 48 to 70 functions. No named time zones or locales. `$slice` accepts negative indexes, unlike path indexes and `$substring`.
- **Implementation note:** New functions live in focused modules (`packages/core/src/builtins/`) that pair each implementation with its type information, instead of growing the single `switch` in `stdlib.ts`.
- **Follow-up:** spec `03` (tables, contracts, counts), `stdlib-v1.json`, conformance cases, contracts and inference, README, proposal §13, AGENTS.md and CLAUDE.md.
