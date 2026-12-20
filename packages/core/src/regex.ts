import { RE2JS } from "re2js";
import { type ErrorPhase, jqtError } from "./errors.js";

export interface CompiledRegex {
  readonly source: string;
  readonly re2: RE2JS;
}

export function compileRegex(pattern: string, phase: ErrorPhase, path: string): CompiledRegex {
  try {
    return {
      source: pattern,
      re2: RE2JS.compile(pattern),
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw jqtError("INVALID_REGEX", phase, path, `Invalid RE2 pattern "${pattern}": ${detail}`);
  }
}

export function testRegex(compiled: CompiledRegex, input: string): boolean {
  return compiled.re2.matcher(input).find();
}
