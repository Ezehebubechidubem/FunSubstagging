"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

global.window = global;
require("../../transaction-status.js");
const { getStatus } = global.FunSubTransactionStatus;

test("explicit pending transaction stays pending even when API success is true", () => {
  assert.equal(getStatus({
    success: true,
    status: "success",
    transaction: { status: "pending" }
  }), "pending");
});

test("nested pending result is not classified as successful", () => {
  assert.equal(getStatus({
    success: true,
    data: { transaction: { transaction_status: "processing-api" } }
  }), "pending");
});

test("provider success status is classified as successful", () => {
  assert.equal(getStatus({
    success: true,
    transaction: { status: "completed-api" }
  }), "success");
});

test("explicit reversal and failure are kept distinct", () => {
  assert.equal(getStatus({ transaction: { status: "reversed" } }), "reversed");
  assert.equal(getStatus({ transaction: { status: "failed" } }), "failed");
});

test("a bare accepted success flag is not treated as completed", () => {
  assert.equal(getStatus({ success: true, message: "Request accepted" }), "unknown");
});
