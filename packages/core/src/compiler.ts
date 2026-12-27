import { checkArgKeys, DEFINED_BUILTINS } from "./builtins/index.js";
import { resolveContracts } from "./contracts.js";
import { jqtError } from "./errors.js";
import { STATS_FUNCTION_NAMES } from "./packs/stats.js";
import { destinationKeyPath, parsePath } from "./path.js";
import { compileRegex } from "./regex.js";
import { BUILTIN_FUNCTION_NAMES, createExtensionRegistry } from "./stdlib.js";
import type {
  ComparisonEntryAst,
  ComparisonOp,
  ComparisonRhsAst,
  CompiledQuery,
  ConditionalAst,
  ExprAst,
  ExtensionRegistry,
  JqtOptions,
  PackName,
  QueryAst,
  SpreadAst,
} from "./types.js";
import {
  assertSafeKey,
  DEFAULT_BUDGETS,
  hasOwn,
  isPlainObject,
  type JsonObject,
  type JsonValue,
  validateJsonValue,
} from "./values.js";

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_IDENTIFIERS = new Set(["true", "false", "null"]);
const BARE_INVALID_OPS = new Set(["in", "exists", "contains"]);
const VALID_COMP_OPS = new Set<ComparisonOp>([
  "==",
  "!=",
  "~",
  "$gt",
  "$gte",
  "$lt",
  "$lte",
  "$in",
  "$exists",
  "$contains",
  "$some",
  "$every",
  "$none",
]);
/** Symbolic spellings of the ordering operators (ADR-0012 §5). */
const SYMBOLIC_COMP_OPS: ReadonlyMap<string, ComparisonOp> = new Map([
  [">", "$gt"],
  [">=", "$gte"],
  ["<", "$lt"],
  ["<=", "$lte"],
]);
/** Symbols replaced before v1.0, with the spelling to suggest instead. */
const RENAMED_LOGICAL_OPS: ReadonlyMap<string, string> = new Map([
  ["&", "&&"],
  ["|", "||"],
]);
const CONDITIONAL_KEYS = new Set(["?", "=", ":"]);
const SPREAD_KEY = "...";
/** Operator keys in expression position (ADR-0014 §1). */
const OPERATOR_KEYS = new Set(["+", "??", "|>"]);
const BY_FUNCTIONS = new Set([
  "$groupBy",
  "$keyBy",
  "$countBy",
  "$uniqBy",
  "$sortBy",
  "$orderBy",
] as const);
const EXT_NAME_RE = /^\$ext\.[a-z][A-Za-z0-9_]*\.[a-z][A-Za-z0-9_]*$/;

function validateIdentifier(value: unknown, errPath: string): string {
  if (typeof value !== "string" || !IDENTIFIER_RE.test(value)) {
    throw jqtError(
      "PARSE_ERROR",
      "validate",
      errPath,
      `Invalid binding identifier: ${String(value)}`,
    );
  }
  if (RESERVED_IDENTIFIERS.has(value)) {
    throw jqtError("PARSE_ERROR", "validate", errPath, `Reserved binding identifier: "${value}"`);
  }
  return value;
}

function addBinding(scope: ReadonlySet<string>, name: string, errPath: string): Set<string> {
  if (scope.has(name)) {
    throw jqtError(
      "SHADOWED_BINDING",
      "validate",
      errPath,
      `Binding "${name}" shadows an active enclosing binding`,
    );
  }
  const next = new Set(scope);
  next.add(name);
  return next;
}

function assertExactKeys(
  obj: JsonObject,
  required: readonly string[],
  optional: readonly string[],
  errPath: string,
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        `${errPath}.${key}`,
        `Unexpected argument "${key}"`,
      );
    }
  }
  for (const key of required) {
    if (!hasOwn(obj, key)) {
      throw jqtError(
        "ARITY_ERROR",
        "validate",
        `${errPath}.${key}`,
        `Missing required argument "${key}"`,
      );
    }
  }
}

/**
 * The `input` and `as` of a loop (ADR-0014 §5): `input` defaults to `@`, and without `as` the
 * element is reachable only as the current item.
 */
function compileLoopHead(
  argRaw: JsonObject,
  scope: ReadonlySet<string>,
  extensions: ExtensionRegistry,
  packs: ReadonlySet<PackName>,
  fnPath: string,
): { input: ExprAst; asName: string | undefined; innerScope: ReadonlySet<string> } {
  const input = compileExpr(
    hasOwn(argRaw, "input") ? argRaw.input : "@",
    scope,
    extensions,
    packs,
    `${fnPath}.input`,
  );
  const asName = hasOwn(argRaw, "as") ? validateIdentifier(argRaw.as, `${fnPath}.as`) : undefined;
  const innerScope = asName === undefined ? scope : addBinding(scope, asName, `${fnPath}.as`);
  return { input, asName, innerScope };
}

function compileLiteralValue(value: unknown, errPath: string): JsonValue {
  if (!validateJsonValue(value, errPath)) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Value must be valid finite JSON");
  }
  return value;
}

function compileQuery(raw: unknown, scope: ReadonlySet<string>, errPath: string): QueryAst {
  if (!isPlainObject(raw)) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Query predicate must be a JSON object");
  }
  const keys = Object.keys(raw);
  if (keys.length === 0) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Query predicate must not be empty");
  }

  for (const key of keys) {
    const renamed = RENAMED_LOGICAL_OPS.get(key);
    if (renamed !== undefined) {
      throw jqtError(
        "INVALID_OPERATOR",
        "validate",
        `${errPath}.${key}`,
        `Logical operator "${key}" is invalid; use "${renamed}"`,
      );
    }
  }

  const hasLogical = keys.some((k) => k === "&&" || k === "||" || k === "!");
  if (hasLogical) {
    if (keys.length !== 1) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        errPath,
        "Logical operator (&&, ||, !) cannot have sibling keys",
      );
    }
    const op = keys[0] as "&&" | "||" | "!";
    const operand = raw[op];
    if (op === "!") {
      return {
        kind: "not",
        item: compileQuery(operand, scope, `${errPath}.!`),
        errPath,
      };
    }
    if (!Array.isArray(operand) || operand.length === 0) {
      throw jqtError(
        "INVALID_OPERATOR",
        "validate",
        `${errPath}.${op}`,
        `Logical operator "${op}" requires a non-empty array`,
      );
    }
    return {
      kind: op === "&&" ? "and" : "or",
      items: operand.map((item, i) => compileQuery(item, scope, `${errPath}.${op}[${i}]`)),
      errPath,
    };
  }

  const clauses = keys.map((fieldKey) => {
    const fieldErrPath = `${errPath}.${fieldKey}`;
    assertSafeKey(fieldKey, "validate", fieldErrPath);
    // ADR-0011 §3: a bare key reads the current item; an `@` key keeps its ADR-0001 meaning.
    const parsedPath = parsePath(fieldKey, {
      requireAt: fieldKey.startsWith("@"),
      allowDescendant: true,
      phase: "parse",
      errorPath: fieldErrPath,
    });
    const compRaw = raw[fieldKey];
    if (!isPlainObject(compRaw)) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        fieldErrPath,
        "Field comparison must be an object",
      );
    }
    const compKeys = Object.keys(compRaw);
    if (compKeys.length === 0) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        fieldErrPath,
        "Comparison object must not be empty",
      );
    }
    const comparisons: ComparisonEntryAst[] = compKeys.map((written) => {
      const opErrPath = `${fieldErrPath}.${written}`;
      if (written === "=") {
        throw jqtError(
          "INVALID_OPERATOR",
          "validate",
          opErrPath,
          'Comparison operator "=" is invalid; use "==" for equality',
        );
      }
      const op = SYMBOLIC_COMP_OPS.get(written) ?? written;
      if (BARE_INVALID_OPS.has(op)) {
        throw jqtError(
          "INVALID_OPERATOR",
          "validate",
          opErrPath,
          `Bare operator "${op}" is invalid; use "$${op}"`,
        );
      }
      if (!VALID_COMP_OPS.has(op as ComparisonOp)) {
        throw jqtError(
          "INVALID_OPERATOR",
          "validate",
          opErrPath,
          `Unknown comparison operator "${op}"`,
        );
      }
      const typedOp = op as ComparisonOp;
      const rhsRaw = compRaw[written];

      if (typedOp === "$some" || typedOp === "$every" || typedOp === "$none") {
        if (!isPlainObject(rhsRaw)) {
          throw jqtError(
            "SCHEMA_ERROR",
            "validate",
            opErrPath,
            `${typedOp} requires { as?, where }`,
          );
        }
        assertExactKeys(rhsRaw, ["where"], ["as"], opErrPath);
        const asName = hasOwn(rhsRaw, "as")
          ? validateIdentifier(rhsRaw.as, `${opErrPath}.as`)
          : undefined;
        const innerScope =
          asName === undefined ? scope : addBinding(scope, asName, `${opErrPath}.as`);
        const where = compileQuery(rhsRaw.where, innerScope, `${opErrPath}.where`);
        return {
          op: typedOp,
          written,
          errPath: opErrPath,
          rhs: { kind: "quantifier", as: asName, where },
        };
      }

      if (typedOp === "$exists") {
        if (typeof rhsRaw !== "boolean") {
          throw jqtError("SCHEMA_ERROR", "validate", opErrPath, "$exists requires a boolean value");
        }
        return {
          op: typedOp,
          written,
          errPath: opErrPath,
          rhs: { kind: "literal", value: rhsRaw },
        };
      }

      // Check $literal wrapper or @ reference on RHS (ADR-0008 §2)
      let rhsAst: ComparisonRhsAst;
      if (isPlainObject(rhsRaw) && hasOwn(rhsRaw, "$literal") && Object.keys(rhsRaw).length === 1) {
        const litVal = compileLiteralValue(rhsRaw.$literal, `${opErrPath}.$literal`);
        if (typedOp === "~") {
          if (typeof litVal !== "string") {
            throw jqtError("SCHEMA_ERROR", "validate", opErrPath, "~ requires a string pattern");
          }
          rhsAst = {
            kind: "literal",
            value: litVal,
            regex: compileRegex(litVal, "validate", opErrPath),
          };
        } else if (typedOp === "$in") {
          if (!Array.isArray(litVal)) {
            throw jqtError("SCHEMA_ERROR", "validate", opErrPath, "$in requires an array");
          }
          rhsAst = { kind: "literal", value: litVal };
        } else {
          rhsAst = { kind: "literal", value: litVal };
        }
      } else if (typeof rhsRaw === "string" && rhsRaw.startsWith("@")) {
        rhsAst = {
          kind: "ref",
          path: parsePath(rhsRaw, {
            requireAt: true,
            allowDescendant: true,
            phase: "parse",
            errorPath: opErrPath,
          }),
        };
      } else {
        const litVal = compileLiteralValue(rhsRaw, opErrPath);
        if (typedOp === "~") {
          if (typeof litVal !== "string") {
            throw jqtError("SCHEMA_ERROR", "validate", opErrPath, "~ requires a string pattern");
          }
          rhsAst = {
            kind: "literal",
            value: litVal,
            regex: compileRegex(litVal, "validate", opErrPath),
          };
        } else if (typedOp === "$in") {
          if (!Array.isArray(litVal)) {
            throw jqtError("SCHEMA_ERROR", "validate", opErrPath, "$in requires an array");
          }
          rhsAst = { kind: "literal", value: litVal };
        } else {
          rhsAst = { kind: "literal", value: litVal };
        }
      }
      return { op: typedOp, written, errPath: opErrPath, rhs: rhsAst };
    });

    return { path: parsedPath, comparisons, errPath: fieldErrPath };
  });

  return { kind: "fields", clauses, errPath };
}

function checkDestinationCollisions(
  keyPaths: readonly { readonly keyPath: readonly string[]; readonly errPath: string }[],
): void {
  for (let i = 0; i < keyPaths.length; i++) {
    const a = keyPaths[i] as { keyPath: string[]; errPath: string };
    for (let j = i + 1; j < keyPaths.length; j++) {
      const b = keyPaths[j] as { keyPath: string[]; errPath: string };
      const minLen = Math.min(a.keyPath.length, b.keyPath.length);
      let prefixMatch = true;
      for (let k = 0; k < minLen; k++) {
        if (a.keyPath[k] !== b.keyPath[k]) {
          prefixMatch = false;
          break;
        }
      }
      if (prefixMatch) {
        throw jqtError(
          "COLLISION_ERROR",
          "validate",
          b.errPath,
          `Destination path "${b.keyPath.join(".")}" collides with "${a.keyPath.join(".")}"`,
        );
      }
    }
  }
}

function compileSpread(raw: unknown, errPath: string): SpreadAst {
  if (raw === true) {
    return { kind: "all" };
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      throw jqtError("SCHEMA_ERROR", "validate", errPath, 'Spread array "..." must not be empty');
    }
    const seen = new Set<string>();
    const paths = raw.map((item, i) => {
      if (typeof item !== "string") {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          `${errPath}[${i}]`,
          "Spread entry must be a string path",
        );
      }
      if (seen.has(item)) {
        throw jqtError(
          "COLLISION_ERROR",
          "validate",
          `${errPath}[${i}]`,
          `Duplicate spread path "${item}"`,
        );
      }
      seen.add(item);
      return parsePath(item, { requireAt: false, phase: "parse", errorPath: `${errPath}[${i}]` });
    });
    return { kind: "pick", paths };
  }
  if (isPlainObject(raw)) {
    const keys = Object.keys(raw);
    if (keys.length === 0) {
      throw jqtError("SCHEMA_ERROR", "validate", errPath, 'Spread map "..." must not be empty');
    }
    const mappings = keys.map((srcKey) => {
      const destRaw = raw[srcKey];
      const mapErrPath = `${errPath}.${srcKey}`;
      if (typeof destRaw !== "string") {
        throw jqtError("SCHEMA_ERROR", "validate", mapErrPath, "Destination path must be a string");
      }
      const from = parsePath(srcKey, { requireAt: false, phase: "parse", errorPath: mapErrPath });
      const to = parsePath(destRaw, {
        requireAt: false,
        destinationOnly: true,
        phase: "parse",
        errorPath: mapErrPath,
      });
      return { from, to, errPath: mapErrPath };
    });
    checkDestinationCollisions(
      mappings.map((m) => ({ keyPath: destinationKeyPath(m.to.segments), errPath: m.errPath })),
    );
    return {
      kind: "rename",
      mappings: mappings.map(({ from, to }) => ({ from, to })),
    };
  }
  throw jqtError(
    "SCHEMA_ERROR",
    "validate",
    errPath,
    'Spread "..." must be true, a non-empty string array, or a non-empty path map',
  );
}

function compileExpr(
  raw: unknown,
  scope: ReadonlySet<string>,
  extensions: ExtensionRegistry,
  packs: ReadonlySet<PackName>,
  errPath: string,
): ExprAst {
  if (raw === null || typeof raw === "boolean") {
    return { kind: "literal", value: raw, errPath };
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      throw jqtError("INVALID_NUMBER", "validate", errPath, `Non-finite number: ${raw}`);
    }
    return { kind: "literal", value: raw === 0 ? 0 : raw, errPath };
  }
  if (typeof raw === "string") {
    if (raw.startsWith("@")) {
      return {
        kind: "ref",
        path: parsePath(raw, {
          requireAt: true,
          allowDescendant: true,
          phase: "parse",
          errorPath: errPath,
        }),
        errPath,
      };
    }
    return { kind: "literal", value: raw, errPath };
  }
  if (Array.isArray(raw)) {
    return {
      kind: "array",
      items: raw.map((el, i) => compileExpr(el, scope, extensions, packs, `${errPath}[${i}]`)),
      errPath,
    };
  }
  if (!isPlainObject(raw)) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Expression must be a valid JSON value");
  }

  const keys = Object.keys(raw);
  const dollarKeys = keys.filter((k) => k.startsWith("$"));

  if (dollarKeys.length > 0) {
    if (keys.length !== 1) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        errPath,
        "Cannot mix $-operator keys with literal object keys",
      );
    }
    const fnName = dollarKeys[0] as string;
    const argRaw = raw[fnName];
    const fnPath = `${errPath}.${fnName}`;

    if (fnName === "$literal") {
      return { kind: "literal", value: compileLiteralValue(argRaw, fnPath), errPath: fnPath };
    }

    if (fnName === "$if") {
      throw jqtError(
        "UNKNOWN_FUNCTION",
        "validate",
        fnPath,
        'Unknown function "$if"; write a conditional as { "?": when, "=": then, ":": else }',
      );
    }

    if (fnName === "$cases") {
      if (!Array.isArray(argRaw)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          fnPath,
          "$cases requires an array of { ?, = } branches",
        );
      }
      if (argRaw.length === 0) {
        throw jqtError("ARITY_ERROR", "validate", fnPath, "$cases requires at least one branch");
      }
      const branches = argRaw.map((branch, i) => {
        const branchPath = `${fnPath}[${i}]`;
        if (!isPlainObject(branch)) {
          throw jqtError("SCHEMA_ERROR", "validate", branchPath, "$cases branch must be an object");
        }
        for (const key of Object.keys(branch)) {
          if (key !== "?" && key !== "=" && key !== ":") {
            throw jqtError(
              "SCHEMA_ERROR",
              "validate",
              `${branchPath}.${key}`,
              `$cases branch cannot have key "${key}"; only "?" and "=" are allowed`,
            );
          }
        }
        if (hasOwn(branch, ":")) {
          throw jqtError(
            "SCHEMA_ERROR",
            "validate",
            `${branchPath}.:`,
            '$cases branches cannot have ":"; add a final branch without "?" as the default',
          );
        }
        if (!hasOwn(branch, "?") && i !== argRaw.length - 1) {
          throw jqtError(
            "SCHEMA_ERROR",
            "validate",
            branchPath,
            'A $cases branch without "?" is the default and must be the last branch',
          );
        }
        return compileConditional(branch, scope, extensions, packs, branchPath);
      });
      return { kind: "cases", branches, errPath: fnPath };
    }

    if (fnName === "$map") {
      if (!isPlainObject(argRaw)) {
        throw jqtError("SCHEMA_ERROR", "validate", fnPath, "$map requires { input?, as?, value }");
      }
      assertExactKeys(argRaw, ["value"], ["input", "as"], fnPath);
      const { input, asName, innerScope } = compileLoopHead(
        argRaw,
        scope,
        extensions,
        packs,
        fnPath,
      );
      const value = compileExpr(argRaw.value, innerScope, extensions, packs, `${fnPath}.value`);
      return { kind: "map", input, as: asName, value, errPath: fnPath };
    }

    if (fnName === "$filter") {
      if (!isPlainObject(argRaw)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          fnPath,
          "$filter requires { input?, as?, where }",
        );
      }
      assertExactKeys(argRaw, ["where"], ["input", "as"], fnPath);
      const { input, asName, innerScope } = compileLoopHead(
        argRaw,
        scope,
        extensions,
        packs,
        fnPath,
      );
      const where = compileQuery(argRaw.where, innerScope, `${fnPath}.where`);
      return { kind: "filter", input, as: asName, where, errPath: fnPath };
    }

    if (fnName === "$reduce") {
      if (!isPlainObject(argRaw)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          fnPath,
          "$reduce requires { input?, as?, acc, initial, value }",
        );
      }
      assertExactKeys(argRaw, ["acc", "initial", "value"], ["input", "as"], fnPath);
      const initial = compileExpr(argRaw.initial, scope, extensions, packs, `${fnPath}.initial`);
      const accName = validateIdentifier(argRaw.acc, `${fnPath}.acc`);
      const {
        input,
        asName,
        innerScope: withAs,
      } = compileLoopHead(argRaw, scope, extensions, packs, fnPath);
      if (asName === accName) {
        throw jqtError(
          "SHADOWED_BINDING",
          "validate",
          `${fnPath}.acc`,
          '"acc" must differ from "as"',
        );
      }
      const innerScope = addBinding(withAs, accName, `${fnPath}.acc`);
      const value = compileExpr(argRaw.value, innerScope, extensions, packs, `${fnPath}.value`);
      return { kind: "reduce", input, as: asName, acc: accName, initial, value, errPath: fnPath };
    }

    if (BY_FUNCTIONS.has(fnName as never)) {
      if (!isPlainObject(argRaw)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          fnPath,
          `${fnName} requires { input?, as?, key${fnName === "$orderBy" ? ", direction?" : ""} }`,
        );
      }
      const opt = fnName === "$orderBy" ? ["input", "as", "direction"] : ["input", "as"];
      assertExactKeys(argRaw, ["key"], opt, fnPath);
      const { input, asName, innerScope } = compileLoopHead(
        argRaw,
        scope,
        extensions,
        packs,
        fnPath,
      );
      const key = compileExpr(argRaw.key, innerScope, extensions, packs, `${fnPath}.key`);
      const direction =
        fnName === "$orderBy" && hasOwn(argRaw, "direction")
          ? compileExpr(argRaw.direction, scope, extensions, packs, `${fnPath}.direction`)
          : undefined;
      return {
        kind: "byCall",
        name: fnName as "$groupBy" | "$keyBy" | "$countBy" | "$uniqBy" | "$sortBy" | "$orderBy",
        input,
        as: asName,
        key,
        direction,
        errPath: fnPath,
      };
    }

    if (fnName === "$find") {
      if (!isPlainObject(argRaw)) {
        throw jqtError("SCHEMA_ERROR", "validate", fnPath, "$find requires { input?, as?, where }");
      }
      assertExactKeys(argRaw, ["where"], ["input", "as"], fnPath);
      const { input, asName, innerScope } = compileLoopHead(
        argRaw,
        scope,
        extensions,
        packs,
        fnPath,
      );
      const where = compileQuery(argRaw.where, innerScope, `${fnPath}.where`);
      return { kind: "find", input, as: asName, where, errPath: fnPath };
    }

    // Standard / Core / Pack / Extension call
    const isStatsFn = packs.has("stats") && STATS_FUNCTION_NAMES.has(fnName);
    if (!BUILTIN_FUNCTION_NAMES.has(fnName) && !isStatsFn) {
      if (!EXT_NAME_RE.test(fnName) || !extensions.has(fnName)) {
        throw jqtError("UNKNOWN_FUNCTION", "validate", fnPath, `Unknown function "${fnName}"`);
      }
    }
    const arg = compileExpr(argRaw, scope, extensions, packs, fnPath);
    const def = DEFINED_BUILTINS.get(fnName);
    // A named-object argument written as a literal is checked now, not on every document.
    if (def && arg.kind === "object" && arg.spread.kind === "none" && isPlainObject(argRaw)) {
      checkArgKeys(def, argRaw, "validate", fnPath);
      // Only fields written as literals are known now; "@..." references are read later.
      const literals: JsonObject = {};
      for (const { key, value } of arg.entries) {
        if (value.kind === "literal") literals[key] = value.value;
      }
      def.checkLiterals?.(literals, fnPath);
    }
    return { kind: "call", name: fnName, arg, errPath: fnPath };
  }

  // ADR-0014 §1: "+", "??" or "|>" makes an operator expression.
  const opKey = keys.find((k) => OPERATOR_KEYS.has(k));
  if (opKey !== undefined) {
    return compileOperator(raw, opKey, keys, scope, extensions, packs, errPath);
  }

  // ADR-0012 §4: any of "?", "=", ":" makes a conditional expression.
  if (keys.some((k) => CONDITIONAL_KEYS.has(k))) {
    for (const key of keys) {
      if (!CONDITIONAL_KEYS.has(key)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          `${errPath}.${key}`,
          `Conditional expression cannot have key "${key}" alongside "?", "=", ":"`,
        );
      }
    }
    return { kind: "cond", ...compileConditional(raw, scope, extensions, packs, errPath) };
  }

  // Object literal, with an optional "..." spread from the current item (ADR-0012 §3).
  let spread: SpreadAst = { kind: "none" };
  const entries: { key: string; value: ExprAst }[] = [];
  for (const k of keys) {
    if (k === SPREAD_KEY) {
      spread = compileSpread(raw[k], `${errPath}["..."]`);
      continue;
    }
    assertSafeKey(k, "validate", `${errPath}.${k}`);
    entries.push({
      key: k,
      value: compileExpr(raw[k], scope, extensions, packs, `${errPath}.${k}`),
    });
  }
  return { kind: "object", spread, entries, errPath };
}

/** Compiles `{"+": [...]}`, `{"??": [...]}` or `{"|>": [...]}` (ADR-0014 §1–§4). */
function compileOperator(
  raw: JsonObject,
  opKey: string,
  keys: readonly string[],
  scope: ReadonlySet<string>,
  extensions: ExtensionRegistry,
  packs: ReadonlySet<PackName>,
  errPath: string,
): ExprAst {
  const opPath = `${errPath}["${opKey}"]`;
  if (keys.length !== 1) {
    const extra = keys.find((k) => k !== opKey) as string;
    throw jqtError(
      "SCHEMA_ERROR",
      "validate",
      `${errPath}.${extra}`,
      `Operator "${opKey}" cannot be combined with other keys`,
    );
  }
  const operandsRaw = raw[opKey];
  if (!Array.isArray(operandsRaw)) {
    throw jqtError("SCHEMA_ERROR", "validate", opPath, `"${opKey}" requires an array of operands`);
  }
  const minOperands = opKey === "??" ? 1 : 2;
  if (operandsRaw.length < minOperands) {
    throw jqtError(
      "ARITY_ERROR",
      "validate",
      opPath,
      opKey === "|>"
        ? '"|>" requires a value and at least one step'
        : `"${opKey}" requires at least ${minOperands} operand${minOperands === 1 ? "" : "s"}`,
    );
  }
  const items = operandsRaw.map((el, i) =>
    compileExpr(el, scope, extensions, packs, `${opPath}[${i}]`),
  );
  if (opKey === "??") {
    // Same semantics as $coalesce (ADR-0014 §3).
    return {
      kind: "call",
      name: "$coalesce",
      arg: { kind: "array", items, errPath: opPath },
      errPath: opPath,
    };
  }
  if (opKey === "+") return { kind: "plus", items, errPath: opPath };
  return { kind: "pipe", head: items[0] as ExprAst, steps: items.slice(1), errPath: opPath };
}

/**
 * Compiles the `?` / `=` / `:` parts of a conditional (ADR-0011 §1). The caller has already
 * rejected keys other than these three.
 */
function compileConditional(
  raw: JsonObject,
  scope: ReadonlySet<string>,
  extensions: ExtensionRegistry,
  packs: ReadonlySet<PackName>,
  errPath: string,
): ConditionalAst {
  const hasQuery = hasOwn(raw, "?");
  const hasThen = hasOwn(raw, "=");
  if (hasOwn(raw, ":") && !hasQuery) {
    throw jqtError(
      "SCHEMA_ERROR",
      "validate",
      `${errPath}.:`,
      '":" (else) requires "?"; without a condition it can never be reached',
    );
  }
  if (!hasQuery && !hasThen) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, 'Conditional requires "?" or "="');
  }
  return {
    query: hasQuery ? compileQuery(raw["?"], scope, `${errPath}.?`) : undefined,
    thenExpr: hasThen ? compileExpr(raw["="], scope, extensions, packs, `${errPath}.=`) : undefined,
    elseExpr: hasOwn(raw, ":")
      ? compileExpr(raw[":"], scope, extensions, packs, `${errPath}.:`)
      : undefined,
    errPath,
  };
}

export function compile(query: unknown, options: JqtOptions = {}): CompiledQuery {
  if (!isPlainObject(query)) {
    throw jqtError("SCHEMA_ERROR", "validate", "$", "JQT query document must be a JSON object");
  }
  const keys = Object.keys(query);
  for (const key of keys) {
    if (key === ">") {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        "$.>",
        'Unknown top-level key ">"; the transform key is "="',
      );
    }
    if (!CONDITIONAL_KEYS.has(key) && key !== "$version") {
      throw jqtError("SCHEMA_ERROR", "validate", `$.${key}`, `Unknown top-level key "${key}"`);
    }
  }
  if (hasOwn(query, "$version") && query.$version !== "1.0") {
    throw jqtError(
      "SCHEMA_ERROR",
      "validate",
      "$.$version",
      `Unsupported JQT version "${String(query.$version)}"; expected "1.0"`,
    );
  }
  if (!hasOwn(query, "?") && !hasOwn(query, "=")) {
    throw jqtError("SCHEMA_ERROR", "validate", "$", 'JQT document must contain "?" or "="');
  }

  const mode = options.mode ?? "strict";
  const budgets = Object.freeze({
    ...DEFAULT_BUDGETS,
    ...options.budgets,
  });
  const packs = new Set<PackName>(options.packs ?? []);
  const extensions = options.extensions ?? createExtensionRegistry();
  const emptyScope = new Set<string>();
  const { $version: _version, ...documentParts } = query;
  // The top-level document has the conditional grammar (ADR-0011 §2).
  const parts = compileConditional(documentParts, emptyScope, extensions, packs, "$");

  const draft: CompiledQuery = {
    version: "1.0",
    mode,
    budgets,
    packs,
    query: parts.query,
    transform: parts.thenExpr,
    fallback: parts.elseExpr,
    extensions,
    diagnostics: [],
    validateInput: false,
    validateOutput: false,
  };

  const contracts = resolveContracts(draft, options);

  return Object.freeze({
    ...draft,
    diagnostics: contracts.diagnostics,
    ...(contracts.inputSchema !== undefined ? { inputSchema: contracts.inputSchema } : {}),
    ...(contracts.outputSchema !== undefined ? { outputSchema: contracts.outputSchema } : {}),
    validateInput: contracts.validateInput,
    validateOutput: contracts.validateOutput,
  });
}
