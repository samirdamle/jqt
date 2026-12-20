import { resolveContracts } from "./contracts.js";
import { jqtError } from "./errors.js";
import { STATS_FUNCTION_NAMES } from "./packs/stats.js";
import { destinationKeyPath, parsePath } from "./path.js";
import { compileRegex } from "./regex.js";
import { BUILTIN_FUNCTION_NAMES, createExtensionRegistry } from "./stdlib.js";
import type {
  AdaptationAst,
  ComparisonEntryAst,
  ComparisonOp,
  ComparisonRhsAst,
  CompiledQuery,
  ExprAst,
  ExtensionRegistry,
  JqtOptions,
  PackName,
  ProjectionAst,
  QueryAst,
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
  "=",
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

function compileLiteralValue(value: unknown, errPath: string): JsonValue {
  if (!validateJsonValue(value, errPath)) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Value must be valid finite JSON");
  }
  return value;
}

function compileQuery(
  raw: unknown,
  requireAt: boolean,
  scope: ReadonlySet<string>,
  errPath: string,
): QueryAst {
  if (!isPlainObject(raw)) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Query predicate must be a JSON object");
  }
  const keys = Object.keys(raw);
  if (keys.length === 0) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, "Query predicate must not be empty");
  }

  const hasLogical = keys.some((k) => k === "&" || k === "|" || k === "!");
  if (hasLogical) {
    if (keys.length !== 1) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        errPath,
        "Logical operator (&, |, !) cannot have sibling keys",
      );
    }
    const op = keys[0] as "&" | "|" | "!";
    const operand = raw[op];
    if (op === "!") {
      return {
        kind: "not",
        item: compileQuery(operand, requireAt, scope, `${errPath}.!`),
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
      kind: op === "&" ? "and" : "or",
      items: operand.map((item, i) =>
        compileQuery(item, requireAt, scope, `${errPath}.${op}[${i}]`),
      ),
      errPath,
    };
  }

  const clauses = keys.map((fieldKey) => {
    const fieldErrPath = `${errPath}.${fieldKey}`;
    assertSafeKey(fieldKey, "validate", fieldErrPath);
    const parsedPath = parsePath(fieldKey, {
      requireAt,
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
    const comparisons: ComparisonEntryAst[] = compKeys.map((op) => {
      const opErrPath = `${fieldErrPath}.${op}`;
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
      const rhsRaw = compRaw[op];

      if (typedOp === "$some" || typedOp === "$every" || typedOp === "$none") {
        if (!isPlainObject(rhsRaw)) {
          throw jqtError(
            "SCHEMA_ERROR",
            "validate",
            opErrPath,
            `${typedOp} requires { as, where }`,
          );
        }
        assertExactKeys(rhsRaw, ["as", "where"], [], opErrPath);
        const asName = validateIdentifier(rhsRaw.as, `${opErrPath}.as`);
        const innerScope = addBinding(scope, asName, `${opErrPath}.as`);
        const where = compileQuery(rhsRaw.where, true, innerScope, `${opErrPath}.where`);
        return { op: typedOp, errPath: opErrPath, rhs: { kind: "quantifier", as: asName, where } };
      }

      if (typedOp === "$exists") {
        if (typeof rhsRaw !== "boolean") {
          throw jqtError("SCHEMA_ERROR", "validate", opErrPath, "$exists requires a boolean value");
        }
        return { op: typedOp, errPath: opErrPath, rhs: { kind: "literal", value: rhsRaw } };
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
          path: parsePath(rhsRaw, { requireAt: true, phase: "parse", errorPath: opErrPath }),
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
      return { op: typedOp, errPath: opErrPath, rhs: rhsAst };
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

function compileProjection(raw: unknown, errPath: string): ProjectionAst {
  if (raw === true) {
    return { kind: "all" };
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      throw jqtError("SCHEMA_ERROR", "validate", errPath, 'Projection array "=" must not be empty');
    }
    const seen = new Set<string>();
    const paths = raw.map((item, i) => {
      if (typeof item !== "string") {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          `${errPath}[${i}]`,
          "Projection entry must be a string path",
        );
      }
      if (seen.has(item)) {
        throw jqtError(
          "COLLISION_ERROR",
          "validate",
          `${errPath}[${i}]`,
          `Duplicate projection path "${item}"`,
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
      throw jqtError("SCHEMA_ERROR", "validate", errPath, 'Projection map "=" must not be empty');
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
    'Projection "=" must be true, a non-empty string array, or a non-empty path map',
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
        path: parsePath(raw, { requireAt: true, phase: "parse", errorPath: errPath }),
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
      if (!isPlainObject(argRaw)) {
        throw jqtError("SCHEMA_ERROR", "validate", fnPath, "$if requires { when, then, else? }");
      }
      assertExactKeys(argRaw, ["when", "then"], ["else"], fnPath);
      const when = compileQuery(argRaw.when, true, scope, `${fnPath}.when`);
      const thenExpr = compileExpr(argRaw.then, scope, extensions, packs, `${fnPath}.then`);
      const elseExpr = hasOwn(argRaw, "else")
        ? compileExpr(argRaw.else, scope, extensions, packs, `${fnPath}.else`)
        : undefined;
      return { kind: "if", when, thenExpr, elseExpr, errPath: fnPath };
    }

    if (fnName === "$map") {
      if (!isPlainObject(argRaw)) {
        throw jqtError("SCHEMA_ERROR", "validate", fnPath, "$map requires { input, as, value }");
      }
      assertExactKeys(argRaw, ["input", "as", "value"], [], fnPath);
      const input = compileExpr(argRaw.input, scope, extensions, packs, `${fnPath}.input`);
      const asName = validateIdentifier(argRaw.as, `${fnPath}.as`);
      const innerScope = addBinding(scope, asName, `${fnPath}.as`);
      const value = compileExpr(argRaw.value, innerScope, extensions, packs, `${fnPath}.value`);
      return { kind: "map", input, as: asName, value, errPath: fnPath };
    }

    if (fnName === "$filter") {
      if (!isPlainObject(argRaw)) {
        throw jqtError("SCHEMA_ERROR", "validate", fnPath, "$filter requires { input, as, where }");
      }
      assertExactKeys(argRaw, ["input", "as", "where"], [], fnPath);
      const input = compileExpr(argRaw.input, scope, extensions, packs, `${fnPath}.input`);
      const asName = validateIdentifier(argRaw.as, `${fnPath}.as`);
      const innerScope = addBinding(scope, asName, `${fnPath}.as`);
      const where = compileQuery(argRaw.where, true, innerScope, `${fnPath}.where`);
      return { kind: "filter", input, as: asName, where, errPath: fnPath };
    }

    if (fnName === "$reduce") {
      if (!isPlainObject(argRaw)) {
        throw jqtError(
          "SCHEMA_ERROR",
          "validate",
          fnPath,
          "$reduce requires { input, as, acc, initial, value }",
        );
      }
      assertExactKeys(argRaw, ["input", "as", "acc", "initial", "value"], [], fnPath);
      const input = compileExpr(argRaw.input, scope, extensions, packs, `${fnPath}.input`);
      const initial = compileExpr(argRaw.initial, scope, extensions, packs, `${fnPath}.initial`);
      const asName = validateIdentifier(argRaw.as, `${fnPath}.as`);
      const accName = validateIdentifier(argRaw.acc, `${fnPath}.acc`);
      if (asName === accName) {
        throw jqtError(
          "SHADOWED_BINDING",
          "validate",
          `${fnPath}.acc`,
          '"acc" must differ from "as"',
        );
      }
      const withAs = addBinding(scope, asName, `${fnPath}.as`);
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
          `${fnName} requires { input, as, key${fnName === "$orderBy" ? ", direction?" : ""} }`,
        );
      }
      const opt = fnName === "$orderBy" ? ["direction"] : [];
      assertExactKeys(argRaw, ["input", "as", "key"], opt, fnPath);
      const input = compileExpr(argRaw.input, scope, extensions, packs, `${fnPath}.input`);
      const asName = validateIdentifier(argRaw.as, `${fnPath}.as`);
      const innerScope = addBinding(scope, asName, `${fnPath}.as`);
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
        throw jqtError("SCHEMA_ERROR", "validate", fnPath, "$find requires { input, as, where }");
      }
      assertExactKeys(argRaw, ["input", "as", "where"], [], fnPath);
      const input = compileExpr(argRaw.input, scope, extensions, packs, `${fnPath}.input`);
      const asName = validateIdentifier(argRaw.as, `${fnPath}.as`);
      const innerScope = addBinding(scope, asName, `${fnPath}.as`);
      const where = compileQuery(argRaw.where, true, innerScope, `${fnPath}.where`);
      return { kind: "find", input, as: asName, where, errPath: fnPath };
    }

    // Standard / Core / Pack / Extension call
    const isStatsFn = packs.has("stats") && STATS_FUNCTION_NAMES.has(fnName);
    if (!BUILTIN_FUNCTION_NAMES.has(fnName) && !isStatsFn) {
      if (!EXT_NAME_RE.test(fnName) || !extensions.has(fnName)) {
        throw jqtError("UNKNOWN_FUNCTION", "validate", fnPath, `Unknown function "${fnName}"`);
      }
    }
    return {
      kind: "call",
      name: fnName,
      arg: compileExpr(argRaw, scope, extensions, packs, fnPath),
      errPath: fnPath,
    };
  }

  // Constructed object expression
  const entries = keys.map((k) => {
    assertSafeKey(k, "validate", `${errPath}.${k}`);
    return {
      key: k,
      value: compileExpr(raw[k], scope, extensions, packs, `${errPath}.${k}`),
    };
  });
  return { kind: "object", entries, errPath };
}

function compileAdaptation(
  raw: unknown,
  extensions: ExtensionRegistry,
  packs: ReadonlySet<PackName>,
  errPath: string,
): AdaptationAst {
  if (!isPlainObject(raw)) {
    throw jqtError("SCHEMA_ERROR", "validate", errPath, 'Adaptation ">" must be a JSON object');
  }
  const keys = Object.keys(raw);
  let projection: ProjectionAst = { kind: "none" };
  const entries: { key: string; value: ExprAst }[] = [];
  const emptyScope = new Set<string>();

  for (const key of keys) {
    if (key === "=") {
      projection = compileProjection(raw["="], `${errPath}.=`);
      continue;
    }
    if (key.startsWith("$")) {
      throw jqtError(
        "SCHEMA_ERROR",
        "validate",
        `${errPath}.${key}`,
        `Invalid output key "${key}"`,
      );
    }
    assertSafeKey(key, "validate", `${errPath}.${key}`);
    entries.push({
      key,
      value: compileExpr(raw[key], emptyScope, extensions, packs, `${errPath}.${key}`),
    });
  }

  return { projection, entries, errPath };
}

export function compile(query: unknown, options: JqtOptions = {}): CompiledQuery {
  if (!isPlainObject(query)) {
    throw jqtError("SCHEMA_ERROR", "validate", "$", "JQT query document must be a JSON object");
  }
  const keys = Object.keys(query);
  for (const key of keys) {
    if (key !== "?" && key !== ">" && key !== "$version") {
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
  if (!hasOwn(query, "?") && !hasOwn(query, ">")) {
    throw jqtError("SCHEMA_ERROR", "validate", "$", 'JQT document must contain "?" or ">"');
  }

  const mode = options.mode ?? "strict";
  const budgets = Object.freeze({
    ...DEFAULT_BUDGETS,
    ...options.budgets,
  });
  const packs = new Set<PackName>(options.packs ?? []);
  const extensions = options.extensions ?? createExtensionRegistry();
  const emptyScope = new Set<string>();

  const compiledQuery = hasOwn(query, "?")
    ? compileQuery(query["?"], false, emptyScope, "$.?")
    : undefined;
  const compiledAdaptation = hasOwn(query, ">")
    ? compileAdaptation(query[">"], extensions, packs, "$.>")
    : undefined;

  const draft: CompiledQuery = {
    version: "1.0",
    mode,
    budgets,
    packs,
    query: compiledQuery,
    adaptation: compiledAdaptation,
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
