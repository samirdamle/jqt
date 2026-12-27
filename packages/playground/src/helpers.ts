import type { Mode, StructuredError } from "@jqt/core";

export interface PlaygroundState {
  readonly input: string;
  readonly query: string;
  readonly mode: Mode;
  readonly execution: "document" | "batch";
}

export interface QuickFix {
  readonly label: string;
  readonly updatedQuery: string;
}

export interface GalleryCase {
  readonly id: string;
  readonly title?: string;
  readonly summary?: string;
  readonly description: string;
  readonly category: string;
  readonly specRef: string;
  readonly mode: Mode;
  readonly execution: "document" | "batch";
  readonly galleryFeatured?: boolean;
  readonly query: unknown;
  readonly input: unknown;
  readonly expected:
    | { readonly kind: "match"; readonly output: unknown }
    | { readonly kind: "noMatch" }
    | { readonly kind: "error"; readonly code: string; readonly phase: string };
}

export const MAX_SHARE_HASH_LENGTH = 16_000;

export function explainError(err: StructuredError): string {
  switch (err.code) {
    case "PARSE_ERROR":
      return "Check your JSON syntax or binding identifier (letters, digits, underscores only).";
    case "INVALID_PATH":
      return 'Paths use dot notation, [0] indexes, [*] wildcards, or ["quoted.keys"] without leading zeros or negative indexes.';
    case "FORBIDDEN_KEY":
      return 'Keys "__proto__", "constructor", and "prototype" are blocked to prevent prototype pollution.';
    case "SCHEMA_ERROR":
      return 'A query needs "?" (filter) and/or "=" (transform), optionally ":" (else) and "$version": "1.0". Conditionals use only "?", "=", ":".';
    case "INVALID_OPERATOR":
      return 'Use "==" / "!=" for equality, > >= < <= (or $gt $gte $lt $lte), $-prefixed operators ($in, $exists, $contains, $some, $every, $none), and non-empty && / || arrays.';
    case "COLLISION_ERROR":
      return 'Two "..." spread entries write to the same or overlapping destination path.';
    case "SHADOWED_BINDING":
      return "Rename the nested `as` or `acc` binding so it does not reuse an active outer name.";
    case "UNKNOWN_FUNCTION":
      return "Check the function name in the Functions list below or register host extensions under $ext.<ns>.<name>.";
    case "ARITY_ERROR":
      return "Supply all required named arguments or the minimum number of array items for this function.";
    case "INVALID_REGEX":
      return "Use the linear-time RE2 subset (no backreferences or lookaround) and close all character classes.";
    case "INVALID_NUMBER":
      return "JQT allows finite JSON numbers only (no NaN or Infinity).";
    case "DIVISION_BY_ZERO":
      return 'Guard the divisor with a conditional { "?": ..., "=": ..., ":": ... } or switch mode to lenient to omit invalid results.';
    case "TYPE_ERROR":
      return "Operand types do not match strict mode rules. Cast explicitly with $number, $string, $boolean, or $date.";
    case "BUDGET_EXCEEDED":
      return "The query hit a safety budget (maxSteps, maxDepth, maxTimeoutMs, or maxOutputBytes).";
    case "EXTENSION_ERROR":
      return "Host extension threw an error or returned a non-JSON value.";
    case "CONTRACT_ERROR":
      return "The query or payload does not match the declared input or output contract.";
  }
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isObj(v: Json): v is { [key: string]: Json } {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function upgradePredicate(q: Json): Json {
  if (!isObj(q)) return q;
  const out: { [key: string]: Json } = {};
  for (const [k, v] of Object.entries(q)) {
    if ((k === "&" || k === "|") && Array.isArray(v)) {
      out[k + k] = v.map(upgradePredicate);
    } else if (k === "!") {
      out[k] = upgradePredicate(v);
    } else if (isObj(v)) {
      const comp: { [key: string]: Json } = {};
      for (const [op, rhs] of Object.entries(v)) {
        const quantified =
          (op === "$some" || op === "$every" || op === "$none") && isObj(rhs) && "where" in rhs;
        comp[op === "=" ? "==" : op] = quantified
          ? { ...rhs, where: upgradePredicate(rhs.where as Json) }
          : rhs;
      }
      out[k] = comp;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function upgradeExpression(e: Json): Json {
  if (Array.isArray(e)) return e.map(upgradeExpression);
  if (!isObj(e)) return e;
  const keys = Object.keys(e);
  const fn = keys.length === 1 && keys[0]?.startsWith("$") ? keys[0] : undefined;
  if (fn === "$literal") return e;
  if (fn !== undefined) {
    const arg = e[fn] as Json;
    if (fn === "$if" && isObj(arg) && "when" in arg) {
      const out: { [key: string]: Json } = { "?": upgradePredicate(arg.when as Json) };
      if ("then" in arg) out["="] = upgradeExpression(arg.then as Json);
      if ("else" in arg) out[":"] = upgradeExpression(arg.else as Json);
      return out;
    }
    if ((fn === "$filter" || fn === "$find") && isObj(arg)) {
      const out: { [key: string]: Json } = {};
      for (const [k, v] of Object.entries(arg)) {
        out[k] = k === "where" ? upgradePredicate(v) : upgradeExpression(v);
      }
      return { [fn]: out };
    }
    return { [fn]: upgradeExpression(arg) };
  }
  const out: { [key: string]: Json } = {};
  for (const [k, v] of Object.entries(e)) out[k] = upgradeExpression(v);
  return out;
}

/**
 * Rewrites a query written in the symbols used before ADR-0011/0012/0013 (`>` transform, `=`
 * projection and equality, `&` / `|`, `$if`) to the current syntax. Current-syntax input is
 * returned unchanged, so old shared links keep working with one click.
 */
export function upgradeLegacyQuery(query: unknown): unknown {
  if (!isObj(query as Json)) return query;
  const out: { [key: string]: Json } = {};
  for (const [k, v] of Object.entries(query as { [key: string]: Json })) {
    if (k === ">") {
      if (isObj(v)) {
        const transform: { [key: string]: Json } = {};
        for (const [tk, tv] of Object.entries(v)) {
          if (tk === "=") transform["..."] = tv;
          else transform[tk] = upgradeExpression(tv);
        }
        out["="] = transform;
      } else {
        out["="] = upgradeExpression(v);
      }
    } else if (k === "?") {
      out[k] = upgradePredicate(v);
    } else if (k === "=" || k === ":") {
      out[k] = upgradeExpression(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function isLegacySyntaxError(err: StructuredError): boolean {
  return (
    (err.code === "SCHEMA_ERROR" && err.path === "$.>") ||
    (err.code === "INVALID_OPERATOR" && /"(=|&|\|)" is invalid/.test(err.message)) ||
    (err.code === "UNKNOWN_FUNCTION" && err.message.includes('"$if"'))
  );
}

export function suggestQuickFixes(queryText: string, err: StructuredError): QuickFix[] {
  const fixes: QuickFix[] = [];

  if (isLegacySyntaxError(err)) {
    try {
      const upgraded = JSON.stringify(upgradeLegacyQuery(JSON.parse(queryText)), null, 2);
      fixes.push({
        label: "Upgrade to current syntax (=, ==, ..., &&, ||)",
        updatedQuery: upgraded,
      });
    } catch {
      // Not valid JSON: no structural upgrade is possible.
    }
  }

  if (err.code === "INVALID_OPERATOR") {
    for (const bare of ["in", "exists", "contains"] as const) {
      const needle = `"${bare}"`;
      if (queryText.includes(needle) && err.message.includes(`"${bare}"`)) {
        fixes.push({
          label: `Replace "${bare}" with "$${bare}"`,
          updatedQuery: queryText.replaceAll(`"${bare}"`, `"$${bare}"`),
        });
      }
    }
  }

  if (err.code === "INVALID_PATH" && err.message.includes("start with")) {
    const match = /"(@[^"]+)"/.exec(err.message);
    if (match?.[1]) {
      const raw = match[1];
      fixes.push({
        label: `Escape "${raw}" with $literal`,
        updatedQuery: queryText.replace(JSON.stringify(raw), JSON.stringify({ $literal: raw })),
      });
    }
  }

  if (err.code === "SCHEMA_ERROR" && queryText.trim() === "{}") {
    fixes.push({
      label: 'Insert starter {"=": {"...": true}} query',
      updatedQuery: JSON.stringify({ "=": { "...": true } }, null, 2),
    });
  }

  if (err.code === "SCHEMA_ERROR" && err.path === "$.$version") {
    fixes.push({
      label: 'Set "$version" to "1.0"',
      updatedQuery: queryText.replace(/"\$version"\s*:\s*"[^"]*"/, '"$version": "1.0"'),
    });
  }

  return fixes;
}

export function buildConformanceCase(
  state: PlaygroundState,
  expected:
    | { readonly kind: "match"; readonly output: unknown }
    | { readonly kind: "noMatch" }
    | { readonly kind: "error"; readonly code: string; readonly phase: string },
): string {
  const payload = {
    id: "playground-case",
    description: "Exported from JQT Playground",
    category: "stdlib",
    specRef: "playground-export",
    mode: state.mode,
    execution: state.execution,
    query: JSON.parse(state.query),
    input: JSON.parse(state.input),
    expected,
  };
  return JSON.stringify(payload, null, 2);
}

export const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  "references-paths": "Fields & Paths",
  projection: "Copy & Rename",
  "query-operators": "Filters",
  "missing-types-errors": "Missing & Types",
  stdlib: "Functions",
  "stats-pack": "Stats",
  "extensions-budgets": "Extensions & Limits",
  "conditionals-symbols": "Conditionals",
  "shorthand-operators": "Shorthand",
  "recursive-descent": "Deep search",
  "everyday-functions": "Text, numbers & dates",
};

export const SHORT_LABELS: Readonly<Record<string, string>> = {
  "ref-dot-and-index": "Nested fields",
  "ref-literal-at-string-and-object": "Escape @",
  "ref-quoted-bracket-keys": "Special keys",
  "ref-nested-wildcard-flatten": "Flatten lists",
  "ref-lexical-as-and-root": "Looping",
  "ref-shadowed-binding-error": "Duplicate loop name",
  "ref-invalid-negative-index": "No negative index",
  "ref-forbidden-proto-key": "Block __proto__",
  "ref-forbidden-proto-key-lenient": "__proto__ (lenient)",

  "proj-nested-path-preserves-shape": "Keep shape",
  "proj-rename-source-to-dest": "Rename fields",
  "proj-copy-all-with-override": "Copy all, change one",
  "proj-deep-override-replaces-key": "Replace object",
  "proj-collision-duplicate-dest-error": "Duplicate output",
  "proj-collision-prefix-overlap-error": "Overlapping paths",
  "proj-empty-adaptation-valid": "Empty output",
  "proj-empty-document-error": "Empty query",

  "query-logical-and-or-not": "Combine filters",
  "query-no-match-sentinel": "No match",
  "query-batch-filter-and-adapt": "Filter list",
  "query-regex-match-and-invalid": "Pattern match",
  "query-regex-invalid-pattern-error": "Bad pattern",
  "query-contains-string-array-object": "Contains check",
  "query-embedded-if-and-filter": "Conditional + filter",
  "query-bare-in-rejected": "Require $ prefix",
  "query-empty-and-rejected": "Empty AND",
  "query-field-to-field-rhs": "Compare fields",
  "query-literal-at-string-rhs": "Filter literal @",
  "query-array-quantifiers": "Some / every / none",
  "query-unsupported-version-error": "Bad $version",

  "missing-not-equal-to-null": "Missing vs null",
  "exists-distinguishes-missing-null-false": "Field exists",
  "missing-expression-omitted": "Skip missing",
  "strict-no-type-coercion-eq": "No type mixing",
  "strict-mismatched-ordering-error": "Strict type check",
  "lenient-mismatched-ordering-false": "Lenient compare",
  "not-does-not-swallow-error": "Error inside NOT",
  "short-circuit-avoids-error": "AND short-circuit",

  "stdlib-coalesce-skips-missing-and-null": "First non-null",
  "stdlib-compact-preserves-falsy": "Remove empty",
  "stdlib-set-immutable": "Update copy",
  "stdlib-merge-replaces-arrays": "Merge objects",
  "stdlib-mask-short-string-safety": "Mask short text",
  "stdlib-date-normalizes-utc": "UTC dates",
  "stdlib-reduce-sum-and-empty": "Sum list",
  "stdlib-mean-empty-missing": "Mean (empty)",
  "stdlib-number-rejects-nan-string": "Reject NaN text",
  "stdlib-uniq-deep-equal": "Remove duplicates",
  "stdlib-arithmetic-ops": "Math ops",
  "stdlib-divide-by-zero-strict": "Divide by 0 (strict)",
  "stdlib-divide-by-zero-lenient": "Divide by 0 (lenient)",

  "ext-namespaced-call-succeeds": "Custom $ext",
  "ext-unregistered-error": "Unknown $ext",
  "ext-handler-throw-lenient-still-fails": "$ext error",
  "ext-invalid-return-nan-error": "$ext returns NaN",
  "budget-max-steps-exceeded": "Max steps",
  "budget-max-output-bytes-exceeded": "Max output size",

  "stats-opt-in-required": "Stats opt-in",
  "stats-median-and-mode-ties": "Median & mode",
  "stats-percentile-quantile-iqr-range": "Percentiles & IQR",
  "stats-variance-stddev-sample-vs-pop": "Variance & std dev",
  "stats-cov-corr-zscore": "Correlation & z-score",
  "stats-describe-summary": "Stats summary",
  "stats-empty-and-zero-var-return-missing": "Empty stats",
  "stats-percentile-out-of-range-error": "Percentile > 100",
  "stats-cov-length-mismatch-error": "Unequal lists",

  "cond-if-then-else": "If / else",
  "cond-query-only-filters-in-map": "Filter in a loop",
  "top-else-batch-keeps-all": "Fallback record",
  "top-transform-scalar": "Return one value",
  "spread-in-map": "Spread in a loop",
  "cmp-symbolic-ordering": ">= and <",
  "cmp-named-ordering": "$gte and $lt",
  "cases-first-match-wins": "$cases",
  "if-removed": "$if removed",

  "plus-numbers": "+ numbers",
  "plus-strings": "+ strings",
  "plus-arrays": "+ arrays",
  "plus-mixed-number-string-error": "No coercion",
  "coalesce-skips-null-and-missing": "?? fallback",
  "pipe-filter-sort-map": "|> pipeline",
  "loop-without-as": "Loop without as",
  "loop-input-defaults-to-current": "Loop over @",

  "descent-name-anywhere": "..price anywhere",
  "descent-scoped": "Scoped ..",
  "descent-wildcard": "..[*] every value",
  "descent-index": "..[0]",
  "descent-in-predicate": ".. in a condition",
  "text-split-join": "Split & join",
  "text-trim": "Trim",
  "text-pad": "Pad",
  "text-replace-regex": "Regex replace",
  "number-format-decimals": "Decimals",
  "number-format-separators": "1,234.56",
  "date-format-basic": "Format date",
  "date-format-offset": "Time at offset",
  "date-parse": "Parse date",
  "date-add": "Add days",
  "date-diff": "Date difference",
  "object-keys-values-entries": "Keys & values",
  "array-slice": "Slice",
};

export function formatShortLabel(tc: Pick<GalleryCase, "id" | "title">): string {
  return SHORT_LABELS[tc.id] ?? tc.title ?? tc.id;
}

export function formatCategoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function filterGallery(
  cases: readonly GalleryCase[],
  filter: string,
  search = "",
): GalleryCase[] {
  const needle = search.trim().toLowerCase();
  return cases.filter((tc) => {
    if (filter === "featured" && !tc.galleryFeatured) return false;
    if (filter === "errors" && tc.expected.kind !== "error") return false;
    if (filter !== "all" && filter !== "featured" && filter !== "errors") {
      if (tc.category !== filter) return false;
    }
    if (needle.length === 0) return true;
    return (
      tc.id.toLowerCase().includes(needle) ||
      (tc.title?.toLowerCase().includes(needle) ?? false) ||
      (tc.summary?.toLowerCase().includes(needle) ?? false) ||
      tc.description.toLowerCase().includes(needle) ||
      tc.category.toLowerCase().includes(needle) ||
      formatCategoryLabel(tc.category).toLowerCase().includes(needle)
    );
  });
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlToBytes(encoded: string): Uint8Array {
  const padded = encoded
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(encoded.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeStateHash(state: PlaygroundState): string | null {
  const json = JSON.stringify(state);
  const bytes = new TextEncoder().encode(json);
  const hash = `#jqt=${bytesToBase64Url(bytes)}`;
  return hash.length <= MAX_SHARE_HASH_LENGTH ? hash : null;
}

export function decodeStateHash(hash: string): PlaygroundState | null {
  if (!hash.startsWith("#jqt=")) return null;
  if (hash.length > MAX_SHARE_HASH_LENGTH) return null;
  try {
    const raw = base64UrlToBytes(hash.slice(5));
    const parsed = JSON.parse(new TextDecoder().decode(raw)) as Partial<PlaygroundState>;
    if (
      typeof parsed.input !== "string" ||
      typeof parsed.query !== "string" ||
      (parsed.mode !== "strict" && parsed.mode !== "lenient") ||
      (parsed.execution !== "document" && parsed.execution !== "batch")
    ) {
      return null;
    }
    return {
      input: parsed.input,
      query: parsed.query,
      mode: parsed.mode,
      execution: parsed.execution,
    };
  } catch {
    return null;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export type SchemaView = "shape" | "jsonSchema";

export function formatInferredType(
  inferredShape: unknown,
  inferredSchema: unknown,
  view: SchemaView,
): string {
  return JSON.stringify(view === "shape" ? inferredShape : inferredSchema, null, 2);
}
