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

/** Bounded cache, so a pattern computed per document compiles once per distinct pattern. */
const EVAL_CACHE = new Map<string, CompiledRegex>();
const EVAL_CACHE_LIMIT = 256;

/** Compiles a pattern known only at run time (`phase: "eval"`), reusing earlier results. */
export function compileRegexAtEval(pattern: string, path: string): CompiledRegex {
  let compiled = EVAL_CACHE.get(pattern);
  if (compiled === undefined) {
    compiled = compileRegex(pattern, "eval", path);
    if (EVAL_CACHE.size >= EVAL_CACHE_LIMIT) {
      EVAL_CACHE.delete(EVAL_CACHE.keys().next().value as string);
    }
    EVAL_CACHE.set(pattern, compiled);
  }
  return compiled;
}

export function testRegex(compiled: CompiledRegex, input: string): boolean {
  return compiled.re2.matcher(input).find();
}
