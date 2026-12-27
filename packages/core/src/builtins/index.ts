import { COLLECTION_BUILTINS } from "./collections.js";
import { DATE_BUILTINS } from "./dates.js";
import { type BuiltinDef, defineBuiltins } from "./define.js";
import { NUMBER_BUILTINS } from "./numbers.js";
import { TEXT_BUILTINS } from "./text.js";

/** Standard functions defined as data (ADR-0016), keyed by name. */
export const DEFINED_BUILTINS: ReadonlyMap<string, BuiltinDef> = defineBuiltins([
  ...TEXT_BUILTINS,
  ...NUMBER_BUILTINS,
  ...DATE_BUILTINS,
  ...COLLECTION_BUILTINS,
]);

export type { ArgKind, BuiltinDef, BuiltinReturn } from "./define.js";
export { callDefined, checkArgKeys } from "./define.js";
