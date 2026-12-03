import { tr } from "../core/i18n";
function getVar(data: unknown, pathSpec: unknown, fallback: unknown = undefined): unknown {
  if (pathSpec === "" || pathSpec === null || pathSpec === undefined) return data;
  const parts = String(pathSpec).split(".");
  let cur: unknown = data;
  for (const part of parts) {
    if (cur === null || cur === undefined) return fallback;
    if (Array.isArray(cur) && part === "length") {
      cur = cur.length;
      continue;
    }
    if (typeof cur === "object") {
      const obj = cur as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(obj, part)) {
        cur = obj[part];
      } else {
        return fallback;
      }
    } else {
      return fallback;
    }
  }
  return cur === undefined ? fallback : cur;
}

function truthy(val: unknown): boolean {
  if (Array.isArray(val)) return val.length > 0;
  if (val && typeof val === "object") return Object.keys(val).length > 0;
  return Boolean(val);
}

function globMatch(pattern: string, target: string): boolean {
  const normPattern = pattern.replaceAll("\\", "/");
  const normTarget = target.replaceAll("\\", "/");
  let re = "^";
  let i = 0;
  while (i < normPattern.length) {
    if (normPattern.startsWith("**/", i)) {
      re += "(?:.*/)?";
      i += 3;
    } else if (normPattern.startsWith("**", i)) {
      re += ".*";
      i += 2;
    } else if (normPattern[i] === "*") {
      re += "[^/]*";
      i += 1;
    } else if (normPattern[i] === "?") {
      re += ".";
      i += 1;
    } else {
      re += normPattern[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  re += "$";
  return new RegExp(re, "i").test(normTarget);
}

export function evalJsonLogic(rule: unknown, data: unknown): unknown {
  if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
    return rule;
  }
  const entries = Object.entries(rule as Record<string, unknown>);
  if (!entries.length) return rule;
  const [op, rawArgs] = entries[0];
  const args = Array.isArray(rawArgs) ? rawArgs : [rawArgs];

  switch (op) {
    case "var": {
      const key = evalJsonLogic(args[0], data);
      const def = args.length > 1 ? evalJsonLogic(args[1], data) : undefined;
      return getVar(data, key, def);
    }
    case "!":
      return !truthy(evalJsonLogic(args[0], data));
    case "!!":
      return truthy(evalJsonLogic(args[0], data));
    case "and": {
      let last: unknown = true;
      for (const a of args) {
        last = evalJsonLogic(a, data);
        if (!truthy(last)) return last;
      }
      return last;
    }
    case "or": {
      let last: unknown = false;
      for (const a of args) {
        last = evalJsonLogic(a, data);
        if (truthy(last)) return last;
      }
      return last;
    }
    case "if":
    case "?:": {
      for (let i = 0; i + 1 < args.length; i += 2) {
        if (truthy(evalJsonLogic(args[i], data))) {
          return evalJsonLogic(args[i + 1], data);
        }
      }
      return args.length % 2 === 1 ? evalJsonLogic(args[args.length - 1], data) : null;
    }
    case "==":
      // eslint-disable-next-line eqeqeq
      return evalJsonLogic(args[0], data) == evalJsonLogic(args[1], data);
    case "===":
      return evalJsonLogic(args[0], data) === evalJsonLogic(args[1], data);
    case "!=":
      // eslint-disable-next-line eqeqeq
      return evalJsonLogic(args[0], data) != evalJsonLogic(args[1], data);
    case "!==":
      return evalJsonLogic(args[0], data) !== evalJsonLogic(args[1], data);
    case "<": {
      const a = evalJsonLogic(args[0], data) as number | string;
      const b = evalJsonLogic(args[1], data) as number | string;
      if (args.length === 3) {
        const c = evalJsonLogic(args[2], data) as number | string;
        return a < b && b < c;
      }
      return a < b;
    }
    case "<=": {
      const a = evalJsonLogic(args[0], data) as number | string;
      const b = evalJsonLogic(args[1], data) as number | string;
      if (args.length === 3) {
        const c = evalJsonLogic(args[2], data) as number | string;
        return a <= b && b <= c;
      }
      return a <= b;
    }
    case ">":
      return (evalJsonLogic(args[0], data) as number | string) > (evalJsonLogic(args[1], data) as number | string);
    case ">=":
      return (evalJsonLogic(args[0], data) as number | string) >= (evalJsonLogic(args[1], data) as number | string);
    case "in": {
      const needle = evalJsonLogic(args[0], data);
      const haystack = evalJsonLogic(args[1], data);
      if (Array.isArray(haystack)) return haystack.includes(needle);
      if (typeof haystack === "string") return haystack.includes(String(needle));
      return false;
    }
    case "glob": {
      const pattern = String(evalJsonLogic(args[0], data) ?? "");
      const target = String(evalJsonLogic(args[1], data) ?? "");
      return globMatch(pattern, target);
    }
    case "regexp": {
      const pattern = String(evalJsonLogic(args[0], data) ?? "");
      const target = String(evalJsonLogic(args[1], data) ?? "");
      const flags = args[2] ? String(evalJsonLogic(args[2], data)) : "";
      try {
        return new RegExp(pattern, flags).test(target);
      } catch (err) {
        throw new Error(
          tr("Invalid regular expression: {0}", err instanceof Error ? err.message : String(err)),
        );
      }
    }
    case "missing": {
      const out: string[] = [];
      for (const a of args) {
        const key = String(evalJsonLogic(a, data));
        const val = getVar(data, key, undefined);
        if (val === undefined || val === null || val === "") out.push(key);
      }
      return out;
    }
    case "cat":
      return args.map((a) => String(evalJsonLogic(a, data) ?? "")).join("");
    default:
      throw new Error(tr("Unsupported JsonLogic operator: {0}", op));
  }
}
