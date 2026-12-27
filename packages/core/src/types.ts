import type { ParsedPath } from "./path.js";
import type { CompiledRegex } from "./regex.js";
import type { JqtShape } from "./shapes.js";
import type { Budgets, JsonObject, JsonValue, Mode, RuntimeValue } from "./values.js";

export type ComparisonOp =
  | "=="
  | "!="
  | "~"
  | "$gt"
  | "$gte"
  | "$lt"
  | "$lte"
  | "$in"
  | "$exists"
  | "$contains"
  | "$some"
  | "$every"
  | "$none";

export type ComparisonRhsAst =
  | { readonly kind: "literal"; readonly value: JsonValue; readonly regex?: CompiledRegex }
  | { readonly kind: "ref"; readonly path: ParsedPath };

export interface ComparisonEntryAst {
  /** Canonical operator: symbolic ordering aliases (`>`, `>=`, `<`, `<=`) map to `$gt` etc. */
  readonly op: ComparisonOp;
  /** The key as the author wrote it (ADR-0012 §5), used in traces and messages. */
  readonly written: string;
  readonly errPath: string;
  readonly rhs:
    | ComparisonRhsAst
    | { readonly kind: "quantifier"; readonly as: string | undefined; readonly where: QueryAst };
}

export type QueryAst =
  | { readonly kind: "and"; readonly items: readonly QueryAst[]; readonly errPath: string }
  | { readonly kind: "or"; readonly items: readonly QueryAst[]; readonly errPath: string }
  | { readonly kind: "not"; readonly item: QueryAst; readonly errPath: string }
  | {
      readonly kind: "fields";
      readonly clauses: readonly {
        readonly path: ParsedPath;
        readonly comparisons: readonly ComparisonEntryAst[];
        readonly errPath: string;
      }[];
      readonly errPath: string;
    };

export type ExprAst =
  | { readonly kind: "literal"; readonly value: JsonValue; readonly errPath: string }
  | { readonly kind: "ref"; readonly path: ParsedPath; readonly errPath: string }
  | { readonly kind: "array"; readonly items: readonly ExprAst[]; readonly errPath: string }
  | {
      readonly kind: "object";
      /** `"..."` spread from the current item (ADR-0012 §3); `none` when absent. */
      readonly spread: SpreadAst;
      readonly entries: readonly { readonly key: string; readonly value: ExprAst }[];
      readonly errPath: string;
    }
  | ({ readonly kind: "cond" } & ConditionalAst)
  | {
      readonly kind: "cases";
      readonly branches: readonly ConditionalAst[];
      readonly errPath: string;
    }
  | {
      readonly kind: "map";
      readonly input: ExprAst;
      /** The `as` binding; `undefined` when omitted (ADR-0014 §5). */
      readonly as: string | undefined;
      readonly value: ExprAst;
      readonly errPath: string;
    }
  | {
      readonly kind: "filter";
      readonly input: ExprAst;
      /** The `as` binding; `undefined` when omitted (ADR-0014 §5). */
      readonly as: string | undefined;
      readonly where: QueryAst;
      readonly errPath: string;
    }
  | {
      readonly kind: "reduce";
      readonly input: ExprAst;
      /** The `as` binding; `undefined` when omitted (ADR-0014 §5). */
      readonly as: string | undefined;
      readonly acc: string;
      readonly initial: ExprAst;
      readonly value: ExprAst;
      readonly errPath: string;
    }
  | {
      /** `{"+": [...]}`: number sum, string or array concatenation (ADR-0014 §2). */
      readonly kind: "plus";
      readonly items: readonly ExprAst[];
      readonly errPath: string;
    }
  | {
      /** `{"|>": [head, ...steps]}`: each step sees the previous result as `@` (ADR-0014 §4). */
      readonly kind: "pipe";
      readonly head: ExprAst;
      readonly steps: readonly ExprAst[];
      readonly errPath: string;
    }
  | {
      readonly kind: "call";
      readonly name: string;
      readonly arg: ExprAst;
      readonly errPath: string;
    }
  | {
      readonly kind: "byCall";
      readonly name: "$groupBy" | "$keyBy" | "$countBy" | "$uniqBy" | "$sortBy" | "$orderBy";
      readonly input: ExprAst;
      /** The `as` binding; `undefined` when omitted (ADR-0014 §5). */
      readonly as: string | undefined;
      readonly key: ExprAst;
      readonly direction: ExprAst | undefined;
      readonly errPath: string;
    }
  | {
      readonly kind: "find";
      readonly input: ExprAst;
      /** The `as` binding; `undefined` when omitted (ADR-0014 §5). */
      readonly as: string | undefined;
      readonly where: QueryAst;
      readonly errPath: string;
    };

/**
 * A conditional expression `{ "?": Q, "=": E, ":": F }` (ADR-0011 §1). Every part is optional,
 * but `elseExpr` requires `query` and at least one of `query` / `then` is present.
 */
export interface ConditionalAst {
  readonly query: QueryAst | undefined;
  readonly thenExpr: ExprAst | undefined;
  readonly elseExpr: ExprAst | undefined;
  readonly errPath: string;
}

export type SpreadAst =
  | { readonly kind: "none" }
  | { readonly kind: "all" }
  | { readonly kind: "pick"; readonly paths: readonly ParsedPath[] }
  | {
      readonly kind: "rename";
      readonly mappings: readonly { readonly from: ParsedPath; readonly to: ParsedPath }[];
    };

export type PackName = "stats";

export type ContractSchema = JqtShape | JsonObject;

export type DiagnosticCode =
  "UNKNOWN_INPUT_PATH" | "UNSUPPORTED_SCHEMA_KEYWORD" | "AMBIGUOUS_DESCENT";

export interface Diagnostic {
  readonly code: DiagnosticCode;
  readonly severity: "warning";
  readonly path: string;
  readonly message: string;
}

export interface CompiledQuery {
  readonly version: "1.0";
  readonly mode: Mode;
  readonly budgets: Budgets;
  readonly packs: ReadonlySet<PackName>;
  /** Top-level `?`. */
  readonly query: QueryAst | undefined;
  /** Top-level `=`, any expression (ADR-0011 §4). */
  readonly transform: ExprAst | undefined;
  /** Top-level `:`, returned for non-matching documents (ADR-0011 §2). */
  readonly fallback: ExprAst | undefined;
  readonly extensions: ExtensionRegistry;
  readonly diagnostics: readonly Diagnostic[];
  readonly inputSchema?: JsonObject;
  readonly outputSchema?: JsonObject;
  readonly validateInput: boolean;
  readonly validateOutput: boolean;
}

export type OutputType = "null" | "boolean" | "number" | "string" | "array" | "object" | "any";

export interface ExtensionDescriptor {
  readonly name: string;
  readonly version: string;
  readonly inputSchema: JsonObject;
  readonly outputType: OutputType;
  readonly pure?: boolean;
  readonly deterministic?: boolean;
  readonly handler: (arg: RuntimeValue) => unknown;
}

export interface ExtensionRegistry {
  register(descriptor: ExtensionDescriptor): void;
  get(name: string): ExtensionDescriptor | undefined;
  has(name: string): boolean;
  list(): readonly ExtensionDescriptor[];
}

export interface JqtOptions {
  readonly mode?: Mode;
  readonly budgets?: Partial<Budgets>;
  readonly packs?: readonly PackName[];
  readonly extensions?: ExtensionRegistry;
  /** Input contract (JQT Shape or Draft 2020-12 JSON Schema). Defaults open. */
  readonly in?: ContractSchema;
  /** Output contract (JQT Shape or Draft 2020-12 JSON Schema). Defaults closed. */
  readonly out?: ContractSchema;
  /** Validate input docs against `in` during evaluate(). Default: false. */
  readonly validateInput?: boolean;
  /** Validate matched outputs against `out` during evaluate(). Default: false. */
  readonly validateOutput?: boolean;
}

export interface ClauseTrace {
  readonly path: string;
  readonly op: string;
  readonly passed: boolean;
}

export interface EvalTelemetry {
  readonly steps: number;
  readonly elapsedMs: number;
  readonly outputBytes: number;
}

export type ProvenanceKind = "copy" | "rename" | "override" | "explicit";

export type EvalResult =
  | {
      readonly kind: "match";
      readonly output: JsonValue;
      readonly telemetry: EvalTelemetry;
      readonly trace?: readonly ClauseTrace[];
      readonly provenance?: Readonly<Record<string, ProvenanceKind>>;
    }
  | {
      readonly kind: "noMatch";
      readonly telemetry: EvalTelemetry;
      readonly trace?: readonly ClauseTrace[];
    };

export interface EvalOptions {
  readonly trace?: boolean;
}
