import { fail, pass, type ScorerResult } from "./normalize";

/**
 * A focused JSON Schema subset, enough for structured-output tasks:
 * type, const, enum, required, properties, additionalProperties, items,
 * minimum, maximum, minLength, maxLength, pattern, anyOf and oneOf.
 *
 * Unsupported keywords are ignored, so a schema is validated for what this
 * validator understands rather than silently pretending to be complete.
 */
export function validateJsonSchema(schema: unknown, value: unknown, path = "$"): string | null {
  if (!schema || typeof schema !== "object") return null;
  const s = schema as Record<string, unknown>;

  if (s.const !== undefined && !jsonEqual(value, s.const)) return `${path} must equal ${JSON.stringify(s.const)}.`;
  if (Array.isArray(s.enum) && !s.enum.includes(value)) return `${path} must be one of the allowed values.`;

  const anyOf = s.anyOf ?? s.oneOf;
  if (Array.isArray(anyOf)) {
    const matches = anyOf.filter((option) => validateJsonSchema(option, value, path) === null);
    if (matches.length === 0) return `${path} did not match any allowed schema.`;
  }

  if (typeof s.type === "string" && !isType(s.type, value)) {
    return `${path} must be a ${s.type}.`;
  }

  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) return `${path} must be at least ${s.minimum}.`;
    if (typeof s.maximum === "number" && value > s.maximum) return `${path} must be at most ${s.maximum}.`;
  }

  if (typeof value === "string") {
    if (typeof s.minLength === "number" && value.length < s.minLength) return `${path} is too short.`;
    if (typeof s.maxLength === "number" && value.length > s.maxLength) return `${path} is too long.`;
    if (typeof s.pattern === "string") {
      try {
        if (!new RegExp(s.pattern).test(value)) return `${path} does not match the required pattern.`;
      } catch {
        return `${path} has an invalid pattern.`;
      }
    }
  }

  if (Array.isArray(value) && s.items) {
    for (let i = 0; i < value.length; i++) {
      const error = validateJsonSchema(s.items, value[i], `${path}[${i}]`);
      if (error) return error;
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const properties = (s.properties ?? {}) as Record<string, unknown>;
    if (Array.isArray(s.required)) {
      for (const key of s.required) {
        if (typeof key === "string" && !(key in record)) return `${path}.${key} is required.`;
      }
    }
    for (const [key, subschema] of Object.entries(properties)) {
      if (key in record) {
        const error = validateJsonSchema(subschema, record[key], `${path}.${key}`);
        if (error) return error;
      }
    }
    if (s.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in properties)) return `${path}.${key} is not allowed.`;
      }
    }
  }

  return null;
}

function isType(type: string, value: unknown): boolean {
  switch (type) {
    case "object":
      return Boolean(value) && typeof value === "object" && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return true;
  }
}

/** Deep JSON equality: key order does not matter, array order does. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => jsonEqual(item, b[index]));
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]));
}

/** Structured-output tasks often wrap JSON in prose or a fence; take the object, or the array. */
export function extractJson(output: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(output)?.[1];
  const candidate = fenced ?? output;
  const slice = (open: string, close: string) => {
    const start = candidate.indexOf(open);
    const end = candidate.lastIndexOf(close);
    if (start === -1 || end <= start) return undefined;
    try {
      return { at: start, value: JSON.parse(candidate.slice(start, end + 1)) as unknown };
    } catch {
      return undefined;
    }
  };
  // Whichever starts first wins: an array of objects is an array.
  const found = [slice("{", "}"), slice("[", "]")].filter((entry) => entry !== undefined).sort((x, y) => x.at - y.at);
  return found[0]?.value;
}

export function scoreJsonSchema(schema: unknown, output: string): ScorerResult {
  const parsed = extractJson(output);
  if (parsed === undefined) return fail("The output did not contain JSON.");
  const error = validateJsonSchema(schema, parsed);
  return error ? fail(error, { parsed }) : pass({ parsed });
}
