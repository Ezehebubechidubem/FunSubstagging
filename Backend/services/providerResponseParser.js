"use strict";

/** Extract provider variation/plan arrays from the supported response wrappers. */
function extractProviderArray(payload, depth = 0) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object" || depth > 7) return [];

  const collectionKeys = [
    "plans", "plan", "variations", "variation", "items", "data",
    "records", "list", "services"
  ];
  const wrapperKeys = [
    "data", "content", "result", "response", "payload", "body",
    "variations", "variation", "plans", "plan", "items"
  ];

  for (const key of collectionKeys) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  for (const key of wrapperKeys) {
    const value = payload[key];
    if (!value || typeof value !== "object") continue;
    const nested = extractProviderArray(value, depth + 1);
    if (nested.length) return nested;
  }
  return [];
}

module.exports = { extractProviderArray };
