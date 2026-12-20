export type ErrorCode =
  | "PARSE_ERROR"
  | "INVALID_PATH"
  | "FORBIDDEN_KEY"
  | "SCHEMA_ERROR"
  | "INVALID_OPERATOR"
  | "COLLISION_ERROR"
  | "SHADOWED_BINDING"
  | "UNKNOWN_FUNCTION"
  | "ARITY_ERROR"
  | "INVALID_REGEX"
  | "INVALID_NUMBER"
  | "DIVISION_BY_ZERO"
  | "TYPE_ERROR"
  | "BUDGET_EXCEEDED"
  | "EXTENSION_ERROR"
  | "CONTRACT_ERROR";

export type ErrorPhase = "parse" | "validate" | "eval";

export interface StructuredError {
  readonly code: ErrorCode;
  readonly phase: ErrorPhase;
  readonly path: string;
  readonly message: string;
}

export class JqtError extends Error {
  readonly code: ErrorCode;
  readonly phase: ErrorPhase;
  readonly path: string;

  constructor(code: ErrorCode, phase: ErrorPhase, path: string, message: string) {
    super(message);
    this.name = "JqtError";
    this.code = code;
    this.phase = phase;
    this.path = path;
  }

  toJSON(): StructuredError {
    return {
      code: this.code,
      phase: this.phase,
      path: this.path,
      message: this.message,
    };
  }
}

export function jqtError(
  code: ErrorCode,
  phase: ErrorPhase,
  path: string,
  message: string,
): JqtError {
  return new JqtError(code, phase, path, message);
}
