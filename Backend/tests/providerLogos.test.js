"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

global.window = global;
require("../../provider-logos.js");
const logos = global.FUNSUB_PROVIDER_LOGOS;
const root = path.resolve(__dirname, "../..");

test("airtime provider logos survive failed and reversed transaction statuses", () => {
  for (const status of ["pending", "success", "failed", "reversed"]) {
    const transaction = {
      type: "purchase",
      category: "airtime",
      description: "Airtime purchase - MTN",
      status,
      meta: JSON.stringify({ serviceType: "airtime", service_id: "mtn", network: "mtn", network_id: 1 }),
    };
    const result = logos.forTransaction(transaction);
    assert.equal(result.key, "mtn");
    assert.equal(result.logo, "images/mtn.jpeg");
    assert.equal(logos.isNetworkTransaction(transaction), true);
  }
});

test("cable, betting and Flutterwave records resolve actual provider images", () => {
  const cases = [
    [{ category: "cable_tv", type: "purchase", description: "Cable TV - DStv Compact", meta: { serviceType: "cable_tv", service_id: "dstv" } }, "dstv", "images/providers/history/dstv.png"],
    [{ category: "betting", type: "purchase", description: "Betting Funding - LiveScoreBet", meta: { serviceType: "betting", service_id: "livescorebet" } }, "livescorebet", "images/providers/history/livescorebet.png"],
    [{ category: "wallet", type: "funding", description: "Flutterwave Wallet Funding", meta: { gateway: "flutterwave" } }, "flutterwave", "images/providers/history/flutterwave.png"],
    [{ category: "betting", type: "purchase", description: "Betting Funding - M SPORT", meta: { serviceType: "betting", service_id: "msport" } }, "msport", "images/providers/history/msport.png"],
  ];

  for (const [transaction, expectedKey, expectedLogo] of cases) {
    const result = logos.forTransaction(transaction);
    assert.equal(result.key, expectedKey);
    assert.equal(result.logo, expectedLogo);
    assert.equal(fs.existsSync(path.join(root, expectedLogo)), true, `${expectedLogo} must exist in the patch`);
  }
});


test("every logo path in the shared resolver exists in the application tree", () => {
  for (const [key, asset] of Object.entries(logos.assets)) {
    assert.equal(fs.existsSync(path.join(root, asset)), true, `${key} must resolve to an existing file: ${asset}`);
  }
});
