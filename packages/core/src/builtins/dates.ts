import { jqtError } from "../errors.js";
import { type JsonObject, MISSING, type Mode, type RuntimeValue, valueKind } from "../values.js";
import { handleRuntimeError, requireInt, requireString } from "./args.js";
import type { BuiltinCtx, BuiltinDef } from "./define.js";

/**
 * Dates and times (ADR-0016 §3): instants are epoch milliseconds on the proleptic Gregorian
 * calendar, years 0000–9999, with fixed UTC offsets only.
 */

const MS = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 } as const;
const UNIT_MS: Readonly<Record<string, number>> = {
  millisecond: 1,
  second: MS.second,
  minute: MS.minute,
  hour: MS.hour,
  day: MS.day,
  week: 7 * MS.day,
};
const CALENDAR_UNITS = new Set(["month", "year"]);
const DATE_UNITS: readonly string[] = [...Object.keys(UNIT_MS), "month", "year"];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** UTC epoch ms for calendar fields; unlike `Date.UTC`, years 0–99 are not moved to 19xx. */
function utcMs(y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ms = 0): number {
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  dt.setUTCHours(h, mi, s, ms);
  return dt.getTime();
}

const MIN_MS = utcMs(0, 1, 1);
const MAX_MS = utcMs(9999, 12, 31, 23, 59, 59, 999);

function daysInMonth(y: number, mo: number): number {
  return new Date(utcMs(y, mo + 1, 0)).getUTCDate();
}

interface Fields {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly ms: number;
  readonly weekday: number;
}

function fieldsOf(epochMs: number, offsetMin: number): Fields {
  const d = new Date(epochMs + offsetMin * MS.minute);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    ms: d.getUTCMilliseconds(),
    weekday: d.getUTCDay(),
  };
}

function isValidDate(y: number, mo: number, d: number): boolean {
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

/** Canonical `$date` string: `YYYY-MM-DDTHH:mm:ss.sssZ`. */
export function canonicalDate(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

const OFFSET_RE = /^([+-])(\d{2}):(\d{2})$/;

/** Minutes east of UTC for `"Z"` or `"±HH:MM"`, or undefined if malformed. */
function parseOffset(text: string): number | undefined {
  if (text === "Z") return 0;
  const m = OFFSET_RE.exec(text);
  if (!m) return undefined;
  const h = Number(m[2]);
  const mi = Number(m[3]);
  if (h > 23 || mi > 59) return undefined;
  return (m[1] === "-" ? -1 : 1) * (h * 60 + mi);
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

/** Parses an ISO 8601 / RFC 3339 date or datetime; returns epoch ms or an error message. */
function parseIsoMs(input: string): number | string {
  const dm = ISO_DATE_RE.exec(input);
  if (dm) {
    const [y, mo, d] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
    return isValidDate(y, mo, d) ? utcMs(y, mo, d) : `Invalid calendar date: "${input}"`;
  }
  const m = ISO_DATETIME_RE.exec(input);
  if (!m) return `Unsupported date format: "${input}"`;
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i])) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (!isValidDate(y, mo, d) || h > 23 || mi > 59 || s > 59) {
    return `Invalid datetime: "${input}"`;
  }
  const offset = parseOffset(m[8] as string);
  if (offset === undefined) return `Invalid timezone offset: "${m[8]}"`;
  const ms = Number((m[7] ?? "0").padEnd(3, "0").slice(0, 3));
  return utcMs(y, mo, d, h, mi, s, ms) - offset * MS.minute;
}

function outOfRange(epochMs: number): boolean {
  return !Number.isFinite(epochMs) || epochMs < MIN_MS || epochMs > MAX_MS;
}

/** Reads a `$date`-compatible value (ISO string or epoch ms) as epoch ms. */
export function toInstant(
  value: RuntimeValue,
  name: string,
  path: string,
  mode: Mode,
): number | null {
  let epochMs: number;
  if (typeof value === "string") {
    const parsed = parseIsoMs(value);
    if (typeof parsed === "string") {
      handleRuntimeError(mode, "TYPE_ERROR", path, parsed);
      return null;
    }
    epochMs = parsed;
  } else if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      handleRuntimeError(mode, "INVALID_NUMBER", path, `${name} received non-finite number`);
      return null;
    }
    epochMs = value;
  } else {
    handleRuntimeError(
      mode,
      "TYPE_ERROR",
      path,
      `${name} requires a date string or epoch milliseconds, got ${valueKind(value)}`,
    );
    return null;
  }
  if (outOfRange(epochMs)) {
    handleRuntimeError(mode, "TYPE_ERROR", path, `${name}: date outside years 0000–9999`);
    return null;
  }
  return epochMs;
}

/** Checks a result instant and returns its canonical string, or MISSING in lenient mode. */
function instantResult(epochMs: number, name: string, ctx: BuiltinCtx): RuntimeValue {
  if (outOfRange(epochMs)) {
    return handleRuntimeError(
      ctx.mode,
      "TYPE_ERROR",
      ctx.path,
      `${name}: result outside years 0000–9999`,
    );
  }
  return canonicalDate(epochMs);
}

// ---------------------------------------------------------------------------------------------
// Format patterns

const TOKENS = [
  "YYYY",
  "YY",
  "MMMM",
  "MMM",
  "MM",
  "M",
  "dddd",
  "ddd",
  "DD",
  "D",
  "HH",
  "H",
  "hh",
  "h",
  "mm",
  "m",
  "ss",
  "s",
  "SSS",
  "A",
  "a",
  "ZZ",
  "Z",
  "X",
  "x",
] as const;
type Token = (typeof TOKENS)[number];
const FORMAT_ONLY = new Set<Token>(["YY", "dddd", "ddd", "X", "x"]);

type Part = { readonly lit: string } | { readonly tok: Token };

/** The field each parse token sets; a parse format may set each field once. */
const PARSE_FIELD: Readonly<Record<Token, string>> = {
  YYYY: "year",
  YY: "year",
  MMMM: "month",
  MMM: "month",
  MM: "month",
  M: "month",
  dddd: "weekday",
  ddd: "weekday",
  DD: "day",
  D: "day",
  HH: "hour",
  H: "hour",
  hh: "hour",
  h: "hour",
  mm: "minute",
  m: "minute",
  ss: "second",
  s: "second",
  SSS: "ms",
  A: "meridiem",
  a: "meridiem",
  ZZ: "offset",
  Z: "offset",
  X: "epoch",
  x: "epoch",
};

/** Splits a format into literal text and tokens; returns an error message for bad formats. */
function parseFormat(format: string, forParsing: boolean): Part[] | string {
  const parts: Part[] = [];
  let i = 0;
  while (i < format.length) {
    const ch = format[i] as string;
    if (ch === "[") {
      const close = format.indexOf("]", i + 1);
      if (close === -1) return `Unclosed "[" in date format "${format}"`;
      parts.push({ lit: format.slice(i + 1, close) });
      i = close + 1;
      continue;
    }
    if (!/[A-Za-z]/.test(ch) || ch === "T") {
      parts.push({ lit: ch });
      i += 1;
      continue;
    }
    const tok = TOKENS.find((t) => format.startsWith(t, i));
    if (tok === undefined) {
      return `Unknown date format token at "${format.slice(i)}"; put literal text in [brackets]`;
    }
    if (forParsing && FORMAT_ONLY.has(tok)) return `Token "${tok}" cannot be used to parse dates`;
    parts.push({ tok });
    i += tok.length;
  }
  if (forParsing) {
    const fields = parts.flatMap((p) => ("tok" in p ? [PARSE_FIELD[p.tok]] : []));
    if (new Set(fields).size !== fields.length) return `A date field appears twice in "${format}"`;
    const has12h = parts.some((p) => "tok" in p && (p.tok === "h" || p.tok === "hh"));
    if (has12h !== fields.includes("meridiem")) {
      return `"h" / "hh" and "A" / "a" must be used together in "${format}"`;
    }
  }
  return parts;
}

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

function formatOffset(offsetMin: number, colon: boolean): string {
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  return `${sign}${pad(Math.floor(abs / 60), 2)}${colon ? ":" : ""}${pad(abs % 60, 2)}`;
}

function formatToken(tok: Token, f: Fields, epochMs: number, offsetMin: number): string {
  const h12 = f.hour % 12 === 0 ? 12 : f.hour % 12;
  switch (tok) {
    case "YYYY":
      return pad(f.year, 4);
    case "YY":
      return pad(f.year % 100, 2);
    case "MMMM":
      return MONTHS[f.month - 1] as string;
    case "MMM":
      return (MONTHS[f.month - 1] as string).slice(0, 3);
    case "MM":
      return pad(f.month, 2);
    case "M":
      return String(f.month);
    case "dddd":
      return WEEKDAYS[f.weekday] as string;
    case "ddd":
      return (WEEKDAYS[f.weekday] as string).slice(0, 3);
    case "DD":
      return pad(f.day, 2);
    case "D":
      return String(f.day);
    case "HH":
      return pad(f.hour, 2);
    case "H":
      return String(f.hour);
    case "hh":
      return pad(h12, 2);
    case "h":
      return String(h12);
    case "mm":
      return pad(f.minute, 2);
    case "m":
      return String(f.minute);
    case "ss":
      return pad(f.second, 2);
    case "s":
      return String(f.second);
    case "SSS":
      return pad(f.ms, 3);
    case "A":
      return f.hour < 12 ? "AM" : "PM";
    case "a":
      return f.hour < 12 ? "am" : "pm";
    case "ZZ":
      return formatOffset(offsetMin, false);
    case "Z":
      return formatOffset(offsetMin, true);
    case "X":
      return String(Math.floor(epochMs / MS.second));
    case "x":
      return String(epochMs);
  }
}

function formatDate(epochMs: number, parts: readonly Part[], offsetMin: number): string {
  const f = fieldsOf(epochMs, offsetMin);
  return parts
    .map((p) => ("lit" in p ? p.lit : formatToken(p.tok, f, epochMs, offsetMin)))
    .join("");
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const PARSE_PATTERNS: Readonly<Partial<Record<Token, string>>> = {
  YYYY: "(\\d{4})",
  MMMM: `(${MONTHS.join("|")})`,
  MMM: `(${MONTHS.map((m) => m.slice(0, 3)).join("|")})`,
  MM: "(\\d{2})",
  M: "(\\d{1,2})",
  DD: "(\\d{2})",
  D: "(\\d{1,2})",
  HH: "(\\d{2})",
  H: "(\\d{1,2})",
  hh: "(\\d{2})",
  h: "(\\d{1,2})",
  mm: "(\\d{2})",
  m: "(\\d{1,2})",
  ss: "(\\d{2})",
  s: "(\\d{1,2})",
  SSS: "(\\d{3})",
  A: "(AM|PM)",
  a: "(am|pm)",
  Z: "(Z|[+-]\\d{2}:\\d{2})",
  ZZ: "(Z|[+-]\\d{4})",
};

/** Parses `value` with `parts`; returns epoch ms or an error message. */
function parseDate(value: string, parts: readonly Part[], offsetMin: number): number | string {
  const toks: Token[] = [];
  const source = parts
    .map((p) => {
      if ("lit" in p) return escapeRe(p.lit);
      toks.push(p.tok);
      return PARSE_PATTERNS[p.tok] as string;
    })
    .join("");
  const m = new RegExp(`^${source}$`).exec(value);
  if (!m) return `"${value}" does not match the date format`;
  let [year, month, day, hour, minute, second, ms] = [0, 1, 1, 0, 0, 0, 0];
  let pm: boolean | undefined;
  let offset = offsetMin;
  toks.forEach((tok, i) => {
    const text = m[i + 1] as string;
    switch (tok) {
      case "YYYY":
        year = Number(text);
        break;
      case "MMMM":
        month = MONTHS.indexOf(text) + 1;
        break;
      case "MMM":
        month = MONTHS.findIndex((n) => n.startsWith(text)) + 1;
        break;
      case "MM":
      case "M":
        month = Number(text);
        break;
      case "DD":
      case "D":
        day = Number(text);
        break;
      case "HH":
      case "H":
      case "hh":
      case "h":
        hour = Number(text);
        break;
      case "mm":
      case "m":
        minute = Number(text);
        break;
      case "ss":
      case "s":
        second = Number(text);
        break;
      case "SSS":
        ms = Number(text);
        break;
      case "A":
      case "a":
        pm = text.toLowerCase() === "pm";
        break;
      case "Z":
        offset = parseOffset(text) ?? Number.NaN;
        break;
      case "ZZ":
        offset =
          parseOffset(text === "Z" ? text : `${text.slice(0, 3)}:${text.slice(3)}`) ?? Number.NaN;
        break;
    }
  });
  if (pm !== undefined) {
    if (hour < 1 || hour > 12) return `Hour "${hour}" is not valid on a 12-hour clock`;
    hour = (hour % 12) + (pm ? 12 : 0);
  }
  if (!isValidDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    return `"${value}" is not a valid date`;
  }
  if (Number.isNaN(offset)) return `Invalid offset in "${value}"`;
  return utcMs(year, month, day, hour, minute, second, ms) - offset * MS.minute;
}

// ---------------------------------------------------------------------------------------------
// Calendar arithmetic

function addMonths(epochMs: number, months: number): number {
  const f = fieldsOf(epochMs, 0);
  const total = f.year * 12 + (f.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  const day = Math.min(f.day, daysInMonth(year, month));
  return utcMs(year, month, day, f.hour, f.minute, f.second, f.ms);
}

function dateAdd(epochMs: number, amount: number, unit: string): number {
  if (unit === "month") return addMonths(epochMs, amount);
  if (unit === "year") return addMonths(epochMs, amount * 12);
  return epochMs + amount * (UNIT_MS[unit] as number);
}

function dateDiff(start: number, end: number, unit: string): number {
  let result: number;
  if (CALENDAR_UNITS.has(unit)) {
    const a = fieldsOf(start, 0);
    const b = fieldsOf(end, 0);
    let months = (b.year - a.year) * 12 + (b.month - a.month);
    const anchor = addMonths(start, months);
    if (months > 0 && anchor > end) months -= 1;
    if (months < 0 && anchor < end) months += 1;
    result = unit === "year" ? Math.trunc(months / 12) : months;
  } else {
    result = Math.trunc((end - start) / (UNIT_MS[unit] as number));
  }
  return result === 0 ? 0 : result;
}

// ---------------------------------------------------------------------------------------------
// Definitions

function readOffset(obj: JsonObject, name: string, ctx: BuiltinCtx): number | null {
  if (obj.offset === undefined) return 0;
  const text = requireString(obj.offset, `${name}.offset`, ctx.path, ctx.mode);
  if (text === null) return null;
  const offset = parseOffset(text);
  if (offset === undefined) {
    handleRuntimeError(ctx.mode, "TYPE_ERROR", ctx.path, `${name}.offset must be "Z" or "±HH:MM"`);
    return null;
  }
  return offset;
}

function readFormat(
  obj: JsonObject,
  name: string,
  forParsing: boolean,
  ctx: BuiltinCtx,
): Part[] | null {
  const format = requireString(obj.format as RuntimeValue, `${name}.format`, ctx.path, ctx.mode);
  if (format === null) return null;
  const parts = parseFormat(format, forParsing);
  if (typeof parts === "string") {
    handleRuntimeError(ctx.mode, "TYPE_ERROR", ctx.path, parts);
    return null;
  }
  return parts;
}

function readUnit(value: RuntimeValue, name: string, ctx: BuiltinCtx): string | null {
  const unit = requireString(value, `${name}.unit`, ctx.path, ctx.mode);
  if (unit === null) return null;
  if (!DATE_UNITS.includes(unit)) {
    handleRuntimeError(
      ctx.mode,
      "TYPE_ERROR",
      ctx.path,
      `${name}.unit must be one of ${DATE_UNITS.join(", ")}`,
    );
    return null;
  }
  return unit;
}

/** Compile-time checks for literal `format`, `offset` and `unit` arguments. */
function literalChecker(forParsing: boolean): (arg: JsonObject, path: string) => void {
  return (arg, path) => {
    const fail = (key: string, message: string): never => {
      throw jqtError("TYPE_ERROR", "validate", `${path}.${key}`, message);
    };
    if (typeof arg.format === "string") {
      const parts = parseFormat(arg.format, forParsing);
      if (typeof parts === "string") fail("format", parts);
    }
    if (typeof arg.offset === "string" && parseOffset(arg.offset) === undefined) {
      fail("offset", 'offset must be "Z" or "±HH:MM"');
    }
    if (typeof arg.unit === "string" && !DATE_UNITS.includes(arg.unit)) {
      fail("unit", `unit must be one of ${DATE_UNITS.join(", ")}`);
    }
  };
}

export const DATE_BUILTINS: readonly BuiltinDef[] = [
  {
    name: "$formatDate",
    group: "date",
    params: {
      form: "object",
      required: ["value", "format"],
      optional: ["offset"],
      kinds: { value: "instant", format: "string", offset: "string" },
    },
    returns: { kind: "shape", shape: "string" },
    checkLiterals: literalChecker(false),
    call: (arg, ctx) => {
      const obj = arg as JsonObject;
      const at = toInstant(obj.value as RuntimeValue, "$formatDate.value", ctx.path, ctx.mode);
      const parts = readFormat(obj, "$formatDate", false, ctx);
      const offset = readOffset(obj, "$formatDate", ctx);
      if (at === null || parts === null || offset === null) return MISSING;
      if (outOfRange(at + offset * MS.minute)) {
        return handleRuntimeError(
          ctx.mode,
          "TYPE_ERROR",
          ctx.path,
          "$formatDate: the date at this offset falls outside years 0000–9999",
        );
      }
      return formatDate(at, parts, offset);
    },
  },
  {
    name: "$parseDate",
    group: "date",
    params: {
      form: "object",
      required: ["value", "format"],
      optional: ["offset"],
      kinds: { value: "string", format: "string", offset: "string" },
    },
    returns: { kind: "shape", shape: "string" },
    checkLiterals: literalChecker(true),
    call: (arg, ctx) => {
      const obj = arg as JsonObject;
      const text = requireString(obj.value as RuntimeValue, "$parseDate.value", ctx.path, ctx.mode);
      const parts = readFormat(obj, "$parseDate", true, ctx);
      const offset = readOffset(obj, "$parseDate", ctx);
      if (text === null || parts === null || offset === null) return MISSING;
      const parsed = parseDate(text, parts, offset);
      if (typeof parsed === "string") {
        return handleRuntimeError(ctx.mode, "TYPE_ERROR", ctx.path, parsed);
      }
      return instantResult(parsed, "$parseDate", ctx);
    },
  },
  {
    name: "$dateAdd",
    group: "date",
    params: {
      form: "object",
      required: ["value", "amount", "unit"],
      optional: [],
      kinds: { value: "instant", amount: "number", unit: "string" },
    },
    returns: { kind: "shape", shape: "string" },
    checkLiterals: literalChecker(false),
    call: (arg, ctx) => {
      const obj = arg as JsonObject;
      const at = toInstant(obj.value as RuntimeValue, "$dateAdd.value", ctx.path, ctx.mode);
      const amount = requireInt(obj.amount as RuntimeValue, "$dateAdd.amount", ctx.path, ctx.mode);
      const unit = readUnit(obj.unit as RuntimeValue, "$dateAdd", ctx);
      if (at === null || amount === null || unit === null) return MISSING;
      return instantResult(dateAdd(at, amount, unit), "$dateAdd", ctx);
    },
  },
  {
    name: "$dateDiff",
    group: "date",
    params: {
      form: "object",
      required: ["start", "end", "unit"],
      optional: [],
      kinds: { start: "instant", end: "instant", unit: "string" },
    },
    returns: { kind: "shape", shape: "number" },
    checkLiterals: literalChecker(false),
    call: (arg, ctx) => {
      const obj = arg as JsonObject;
      const start = toInstant(obj.start as RuntimeValue, "$dateDiff.start", ctx.path, ctx.mode);
      const end = toInstant(obj.end as RuntimeValue, "$dateDiff.end", ctx.path, ctx.mode);
      const unit = readUnit(obj.unit as RuntimeValue, "$dateDiff", ctx);
      if (start === null || end === null || unit === null) return MISSING;
      return dateDiff(start, end, unit);
    },
  },
];
