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
    assert.equal(result.logo.split("?")[0], "images/mtn.jpeg");
    assert.equal(logos.isNetworkTransaction(transaction), true);
  }
});

test("cable, betting and Flutterwave records resolve actual provider images", () => {
  const cases = [
    [{ category: "cable_tv", type: "purchase", description: "Cable TV - DStv Compact", meta: { serviceType: "cable_tv", service_id: "dstv" } }, "dstv", "images/providers/dstv.png"],
    [{ category: "betting", type: "purchase", description: "Betting Funding - LiveScoreBet", meta: { serviceType: "betting", service_id: "livescorebet" } }, "livescorebet", "images/providers/livescorebet.png"],
    [{ category: "wallet", type: "funding", description: "Flutterwave Wallet Funding", meta: { gateway: "flutterwave" } }, "flutterwave", "images/providers/flutterwave.png"],
    [{ category: "betting", type: "purchase", description: "Betting Funding - M SPORT", meta: { serviceType: "betting", service_id: "msport" } }, "msport", "images/providers/msport.png"],
  ];

  for (const [transaction, expectedKey, expectedLogo] of cases) {
    const result = logos.forTransaction(transaction);
    assert.equal(result.key, expectedKey);
    assert.equal(result.logo.split("?")[0], expectedLogo);
    assert.equal(fs.existsSync(path.join(root, expectedLogo)), true, `${expectedLogo} must exist in the patch`);
  }
});


test("every logo path in the shared resolver exists in the application tree", () => {
  for (const [key, asset] of Object.entries(logos.assets)) {
    const filePath = asset.split("?")[0];
    assert.equal(fs.existsSync(path.join(root, filePath)), true, `${key} must resolve to an existing file: ${asset}`);
  }
});


test("cable provider page uses the supplied provider PNG artwork", () => {
  const cable = fs.readFileSync(path.join(root, "cable.html"), "utf8");
  for (const provider of ["dstv", "gotv", "startimes", "showmax"]) {
    assert.match(cable, new RegExp(`images/providers/${provider}\\.png\\?v=`));
  }
});

test("betting selection resolves LiveScoreBet and M-Sport to supplied PNGs", () => {
  const betting = fs.readFileSync(path.join(root, "betting.html"), "utf8");
  assert.match(betting, /"livescorebet":\s*"images\/providers\/livescorebet\.png\?v=/);
  assert.match(betting, /"msport":\s*"images\/providers\/msport\.png\?v=/);
  assert.match(betting, /return "images\/providers\/betting\.svg";/);
});
