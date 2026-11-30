"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { extractProviderArray } = require("../services/providerResponseParser");

const variations = [
  { variation_id: 101, name: "MTN 1GB", reseller_price: 1200 },
  { variation_id: 102, name: "MTN 2GB", reseller_price: 2200 },
];

test("provider plan parser accepts direct and data-wrapped plan arrays", () => {
  assert.deepEqual(extractProviderArray(variations), variations);
  assert.deepEqual(extractProviderArray({ data: variations }), variations);
});

test("provider plan parser accepts IA-Cafe nested content variations response", () => {
  const payload = { success: true, data: { content: { variations } } };
  assert.deepEqual(extractProviderArray(payload), variations);
});

test("provider plan parser accepts content and result wrappers", () => {
  assert.deepEqual(extractProviderArray({ content: { variations } }), variations);
  assert.deepEqual(extractProviderArray({ result: { data: { plans: variations } } }), variations);
});

test("provider plan parser ignores unrelated metadata arrays", () => {
  assert.deepEqual(extractProviderArray({ success: true, meta: { tags: ["a", "b"] } }), []);
});
