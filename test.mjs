#!/usr/bin/env node

/**
 * Quick test for the coercion logic
 */

import { strictEqual, deepStrictEqual } from "node:assert";

// Inline the coercion functions for testing
function coerceValue(value, schema) {
  if (value === undefined || value === null || !schema) return value;
  const type = schema.type;
  if (typeof value === "string") {
    if (type === "boolean") {
      if (value === "true") return true;
      if (value === "false") return false;
    }
    if (type === "number" || type === "integer") {
      const n = Number(value);
      if (!Number.isNaN(n)) return type === "integer" ? Math.trunc(n) : n;
    }
    if (type === "array" || type === "object") {
      try {
        const parsed = JSON.parse(value);
        if (type === "array" && Array.isArray(parsed)) return parsed;
        if (type === "object" && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch {}
    }
  }
  if (type === "object" && typeof value === "object" && !Array.isArray(value) && schema.properties) {
    const result = { ...value };
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (key in result) result[key] = coerceValue(result[key], propSchema);
    }
    return result;
  }
  if (type === "array" && Array.isArray(value) && schema.items) {
    return value.map((item) => coerceValue(item, schema.items));
  }
  return value;
}

// Test cases
console.log("Testing boolean coercion...");
strictEqual(coerceValue("true", { type: "boolean" }), true);
strictEqual(coerceValue("false", { type: "boolean" }), false);
strictEqual(coerceValue(true, { type: "boolean" }), true); // already correct

console.log("Testing number coercion...");
strictEqual(coerceValue("42", { type: "number" }), 42);
strictEqual(coerceValue("3.14", { type: "number" }), 3.14);
strictEqual(coerceValue("10", { type: "integer" }), 10);
strictEqual(coerceValue(5, { type: "number" }), 5); // already correct

console.log("Testing array coercion...");
deepStrictEqual(coerceValue('["markdown"]', { type: "array" }), ["markdown"]);
deepStrictEqual(coerceValue('["a","b"]', { type: "array" }), ["a", "b"]);
deepStrictEqual(coerceValue(["ok"], { type: "array" }), ["ok"]); // already correct

console.log("Testing object coercion...");
deepStrictEqual(coerceValue('{"key":"val"}', { type: "object" }), { key: "val" });
deepStrictEqual(coerceValue({ k: "v" }, { type: "object" }), { k: "v" }); // already correct

console.log("Testing nested object coercion...");
const schema = {
  type: "object",
  properties: {
    url: { type: "string" },
    onlyMainContent: { type: "boolean" },
    formats: { type: "array", items: { type: "string" } },
    limit: { type: "number" },
  },
};
const input = { url: "https://example.com", onlyMainContent: "true", formats: '["markdown"]', limit: "10" };
const expected = { url: "https://example.com", onlyMainContent: true, formats: ["markdown"], limit: 10 };
deepStrictEqual(coerceValue(input, schema), expected);

console.log("Testing passthrough (no schema)...");
strictEqual(coerceValue("hello", { type: "string" }), "hello");
strictEqual(coerceValue("abc", { type: "number" }), "abc"); // NaN, keep as string

console.log("Testing invalid JSON string for array...");
strictEqual(coerceValue("not-json", { type: "array" }), "not-json"); // can't parse

console.log("\n✅ All tests passed!");
