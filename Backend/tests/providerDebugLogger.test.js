"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { redactText, summarizePayload } = require("../services/providerDebugLogger");

test("provider debug redaction masks secrets, tokens, email addresses and long phone-like numbers", () => {
  const value = redactText("Authorization: Bearer abc.def.ghi email user@example.com phone 08012345678 API_KEY=super-secret");
  assert.doesNotMatch(value, /abc\.def\.ghi|user@example\.com|08012345678|super-secret/);
  assert.match(value, /REDACTED/);
});

test("provider response summaries retain structure and counts without response values", () => {
  const summary = summarizePayload({ success: true, plans: [{ id: "SECRET_PLAN_ID", price: 1500 }], message: "OK" });
  assert.equal(summary.type, "object");
  assert.equal(summary.arrayCounts.plans, 1);
  assert.ok(summary.keys.includes("plans"));
  assert.equal(JSON.stringify(summary).includes("SECRET_PLAN_ID"), false);
});
