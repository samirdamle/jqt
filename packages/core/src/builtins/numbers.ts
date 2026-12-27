import { type JsonObject, MISSING, type RuntimeValue, roundHalfAwayFromZero } from "../values.js";
import { handleRuntimeError, requireNonNegInt, requireNumber, requireString } from "./args.js";
import type { BuiltinDef } from "./define.js";

/** Number functions (ADR-0016 §2). */

const MAX_DECIMALS = 20;

function rounder(name: string, round: (n: number) => number): BuiltinDef {
  return {
    name,
    group: "number",
    params: { form: "scalar", kind: "number" },
    returns: { kind: "shape", shape: "number" },
    call: (arg, { mode, path }) => {
      const n = requireNumber(arg, name, path, mode);
      if (n === null) return MISSING;
      const r = round(n);
      return r === 0 ? 0 : r;
    },
  };
}

/** Shortest round-trip digits of a non-negative finite number, in plain (non-exponent) form. */
function plainDecimal(x: number): string {
  const s = String(x);
  const e = s.indexOf("e");
  if (e === -1) return s;
  const exp = Number(s.slice(e + 1));
  const [intPart, fracPart = ""] = s.slice(0, e).split(".") as [string, string?];
  const digits = intPart + fracPart;
  const point = intPart.length + exp;
  // String() uses exponent form only below 1e-6 or from 1e21, so the point never falls
  // inside the (at most 17) digits.
  return point <= 0
    ? `0.${"0".repeat(-point)}${digits}`
    : digits + "0".repeat(point - digits.length);
}

function groupThousands(intDigits: string, sep: string): string {
  if (sep === "" || intDigits.length <= 3) return intDigits;
  const head = intDigits.length % 3 || 3;
  const groups = [intDigits.slice(0, head)];
  for (let i = head; i < intDigits.length; i += 3) groups.push(intDigits.slice(i, i + 3));
  return groups.join(sep);
}

/** Formats `value` per ADR-0016 §2; `decimals` undefined shows the shortest round-trip digits. */
function formatNumber(
  value: number,
  decimals: number | undefined,
  thousands: string,
  decimal: string,
): string {
  let rounded = value;
  // Values too large to scale are integers already (|x| >= 2^53), so rounding is a no-op.
  if (decimals !== undefined && Number.isFinite(value * 10 ** decimals)) {
    rounded = roundHalfAwayFromZero(value, decimals);
  }
  const negative = rounded < 0;
  const [intDigits, fracDigits = ""] = plainDecimal(Math.abs(rounded)).split(".") as [
    string,
    string?,
  ];
  const frac =
    decimals === undefined ? fracDigits : fracDigits.padEnd(decimals, "0").slice(0, decimals);
  const body = groupThousands(intDigits, thousands) + (frac === "" ? "" : decimal + frac);
  return negative ? `-${body}` : body;
}

export const NUMBER_BUILTINS: readonly BuiltinDef[] = [
  rounder("$floor", Math.floor),
  rounder("$ceil", Math.ceil),
  {
    name: "$formatNumber",
    group: "number",
    params: {
      form: "object",
      required: ["value"],
      optional: ["decimals", "thousands", "decimal"],
      kinds: { value: "number", decimals: "number", thousands: "string", decimal: "string" },
    },
    returns: { kind: "shape", shape: "string" },
    call: (arg, { mode, path }) => {
      const obj = arg as JsonObject;
      const value = requireNumber(obj.value as RuntimeValue, "$formatNumber.value", path, mode);
      const decimals =
        obj.decimals === undefined
          ? undefined
          : requireNonNegInt(obj.decimals, "$formatNumber.decimals", path, mode);
      const thousands =
        obj.thousands === undefined
          ? ""
          : requireString(obj.thousands, "$formatNumber.thousands", path, mode);
      const decimal =
        obj.decimal === undefined
          ? "."
          : requireString(obj.decimal, "$formatNumber.decimal", path, mode);
      if (value === null || decimals === null || thousands === null || decimal === null) {
        return MISSING;
      }
      if (decimals !== undefined && decimals > MAX_DECIMALS) {
        return handleRuntimeError(
          mode,
          "TYPE_ERROR",
          path,
          `$formatNumber.decimals must be at most ${MAX_DECIMALS}`,
        );
      }
      return formatNumber(value, decimals, thousands, decimal);
    },
  },
];
