export { compile } from "./compiler.js";
export { fromJsonSchema, validateAgainstSchema } from "./contracts.js";
export { type ErrorCode, type ErrorPhase, JqtError, type StructuredError } from "./errors.js";
export {
  createJqtTransformStream,
  evaluate,
  evaluateMany,
  evaluateStream,
} from "./evaluator.js";
export { STATS_FUNCTION_NAMES } from "./packs/stats.js";
export {
  inferOutput,
  inferOutputSchema,
  type JqtShape,
  type ShapeEnum,
  type ShapeObject,
  type ShapePrimitive,
  type ShapeScalar,
  type ShapeSchemaOptions,
  shapeToJsonSchema,
} from "./shapes.js";
export {
  BUILTIN_FUNCTION_NAMES,
  CORE_FUNCTION_NAMES,
  createExtensionRegistry,
  STANDARD_FUNCTION_NAMES,
} from "./stdlib.js";
export type {
  ClauseTrace,
  CompiledQuery,
  ContractSchema,
  Diagnostic,
  DiagnosticCode,
  EvalOptions,
  EvalResult,
  EvalTelemetry,
  ExtensionDescriptor,
  ExtensionRegistry,
  JqtOptions,
  OutputType,
  PackName,
  ProvenanceKind,
} from "./types.js";
export {
  type Budgets,
  DEFAULT_BUDGETS,
  deepEqual,
  type JsonArray,
  type JsonObject,
  type JsonPrimitive,
  type JsonValue,
  MISSING,
  type Mode,
  type RuntimeValue,
} from "./values.js";
