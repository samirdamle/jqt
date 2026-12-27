import type { BudgetTracker } from "../budget.js";
import { type ErrorPhase, jqtError } from "../errors.js";
import type { JqtShape } from "../shapes.js";
import { hasOwn, isPlainObject, type JsonObject, type Mode, type RuntimeValue } from "../values.js";

/**
 * A built-in function defined as data: its parameters and return type sit next to its
 * implementation, so the compiler, the contract checker and output inference read one source
 * instead of parallel name lists (ADR-0016 §7).
 */

/** The type an argument must have. `instant` is a date string or epoch milliseconds. */
export type ArgKind = "string" | "number" | "boolean" | "array" | "object" | "instant";

export type BuiltinParams =
  | { readonly form: "scalar"; readonly kind: ArgKind }
  | {
      readonly form: "object";
      readonly required: readonly string[];
      readonly optional: readonly string[];
      readonly kinds: Readonly<Record<string, ArgKind>>;
    };

export type BuiltinReturn =
  /** A fixed shape; `optional` when a valid call can still return MISSING. */
  | { readonly kind: "shape"; readonly shape: JqtShape; readonly optional?: boolean }
  /** The array type of the argument (or of its `field`), as for `$reverse`. */
  | { readonly kind: "inputArray"; readonly field?: string }
  /** The element type of the argument's array, optional, as for `$last`. */
  | { readonly kind: "inputElement"; readonly field?: string };

export interface BuiltinCtx {
  readonly mode: Mode;
  readonly budget: BudgetTracker;
  readonly path: string;
}

export interface BuiltinDef {
  readonly name: string;
  readonly group: "string" | "number" | "date" | "collection" | "object";
  readonly params: BuiltinParams;
  readonly returns: BuiltinReturn;
  /**
   * Checks argument fields written as literals (for example a date `format`) at compile time.
   * Throws a `validate`-phase error.
   */
  readonly checkLiterals?: (arg: JsonObject, path: string) => void;
  /** Called with the evaluated argument; object arguments are already key-checked. */
  readonly call: (arg: RuntimeValue, ctx: BuiltinCtx) => RuntimeValue;
}

export function defineBuiltins(defs: readonly BuiltinDef[]): ReadonlyMap<string, BuiltinDef> {
  return new Map(defs.map((d) => [d.name, d]));
}

/**
 * Checks the keys of an object argument: unknown keys raise SCHEMA_ERROR and missing required
 * keys raise ARITY_ERROR, at the key's path, as the loop functions do.
 */
export function checkArgKeys(
  def: BuiltinDef,
  arg: JsonObject,
  phase: ErrorPhase,
  path: string,
): void {
  if (def.params.form !== "object") return;
  const { required, optional } = def.params;
  for (const key of Object.keys(arg)) {
    if (!required.includes(key) && !optional.includes(key)) {
      throw jqtError("SCHEMA_ERROR", phase, `${path}.${key}`, `Unexpected argument "${key}"`);
    }
  }
  for (const key of required) {
    if (!hasOwn(arg, key)) {
      throw jqtError("ARITY_ERROR", phase, `${path}.${key}`, `Missing required argument "${key}"`);
    }
  }
}

/** Runs a definition: validates the argument's form and keys, then calls it. */
export function callDefined(def: BuiltinDef, arg: RuntimeValue, ctx: BuiltinCtx): RuntimeValue {
  if (def.params.form === "object") {
    if (!isPlainObject(arg)) {
      throw jqtError(
        "ARITY_ERROR",
        "eval",
        ctx.path,
        `${def.name} requires a named-object argument`,
      );
    }
    checkArgKeys(def, arg, "eval", ctx.path);
  }
  return def.call(arg, ctx);
}
