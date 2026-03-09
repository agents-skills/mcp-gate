#!/usr/bin/env node

/**
 * MCP Gate
 *
 * A transparent stdio gate that sits between an LLM-based agent CLI tool
 * (Amp, Claude Code, Cursor, etc.) and any MCP server. It intercepts
 * `tools/call` requests and coerces string-typed parameters to their correct
 * JSON types based on the tool's inputSchema (captured from `tools/list` responses).
 *
 * This fixes the known LLM bug where parameters like `true` become `"true"`,
 * `5` becomes `"5"`, and `["markdown"]` becomes `"[\"markdown\"]"`.
 *
 * Usage:
 *   mcp-gate <command> [args...]
 *
 * Example configuration for Amp:
 *   "firecrawl": {
 *     "command": "mcp-gate",
 *     "args": ["npx", "-y", "firecrawl-mcp"]
 *   }
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// --- Schema cache: toolName → JSON Schema properties ---
const toolSchemas = new Map();

// --- Type coercion engine ---

function coerceValue(value, schema) {
  if (value === undefined || value === null || !schema) return value;

  const type = schema.type;

  // String value that should be another type
  if (typeof value === "string") {
    if (type === "boolean") {
      if (value === "true") return true;
      if (value === "false") return false;
    }

    if (type === "number" || type === "integer") {
      const n = Number(value);
      if (!Number.isNaN(n)) {
        return type === "integer" ? Math.trunc(n) : n;
      }
    }

    if (type === "array" || type === "object") {
      try {
        const parsed = JSON.parse(value);
        if (type === "array" && Array.isArray(parsed)) return parsed;
        if (type === "object" && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch {
        // Not valid JSON, return as-is
      }
    }
  }

  // Recurse into object properties
  if (type === "object" && typeof value === "object" && !Array.isArray(value) && schema.properties) {
    const result = { ...value };
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (key in result) {
        result[key] = coerceValue(result[key], propSchema);
      }
    }
    return result;
  }

  // Recurse into array items
  if (type === "array" && Array.isArray(value) && schema.items) {
    return value.map((item) => coerceValue(item, schema.items));
  }

  return value;
}

function coerceParams(toolName, params) {
  const schema = toolSchemas.get(toolName);
  if (!schema || !schema.properties) return params;

  const result = { ...params };
  for (const [key, propSchema] of Object.entries(schema.properties)) {
    if (key in result) {
      result[key] = coerceValue(result[key], propSchema);
    }
  }
  return result;
}

// --- JSON-RPC message processing ---

function processClientMessage(msg) {
  // Intercept tools/call requests
  if (msg.method === "tools/call" && msg.params?.arguments) {
    const toolName = msg.params.name;
    if (toolSchemas.has(toolName)) {
      msg.params.arguments = coerceParams(toolName, msg.params.arguments);
    }
  }
  return msg;
}

function processServerMessage(msg) {
  // Intercept tools/list responses to cache schemas
  if (msg.result?.tools && Array.isArray(msg.result.tools)) {
    for (const tool of msg.result.tools) {
      if (tool.name && tool.inputSchema) {
        toolSchemas.set(tool.name, tool.inputSchema);
      }
    }
  }
  return msg;
}

// --- Main gate ---

const [command, ...args] = process.argv.slice(2);

if (!command) {
  process.stderr.write(
    "Usage: mcp-gate <command> [args...]\n" +
      "Example: mcp-gate npx -y firecrawl-mcp\n"
  );
  process.exit(1);
}

const child = spawn(command, args, {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env },
});

child.on("error", (err) => {
  process.stderr.write(`[mcp-gate] Failed to start: ${err.message}\n`);
  process.exit(1);
});

child.on("exit", (code) => {
  process.exit(code ?? 1);
});

// Client (Amp/Claude/Cursor) → Gate → Server
const clientRL = createInterface({ input: process.stdin, crlfDelay: Infinity });
clientRL.on("line", (line) => {
  if (!line.trim()) {
    child.stdin.write("\n");
    return;
  }
  try {
    const msg = JSON.parse(line);
    const processed = processClientMessage(msg);
    child.stdin.write(JSON.stringify(processed) + "\n");
  } catch {
    // Not JSON, pass through
    child.stdin.write(line + "\n");
  }
});
clientRL.on("close", () => {
  child.stdin.end();
});

// Server → Gate → Client (agent CLI tool)
const serverRL = createInterface({ input: child.stdout, crlfDelay: Infinity });
serverRL.on("line", (line) => {
  if (!line.trim()) {
    process.stdout.write("\n");
    return;
  }
  try {
    const msg = JSON.parse(line);
    const processed = processServerMessage(msg);
    process.stdout.write(JSON.stringify(processed) + "\n");
  } catch {
    // Not JSON, pass through
    process.stdout.write(line + "\n");
  }
});

process.stdin.on("end", () => {
  child.kill();
});
