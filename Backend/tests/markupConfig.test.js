"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DATA_BANDS,
  CABLE_BANDS,
  getBandForAmount,
  getRuleKey,
  getProductProvidersForWallet,
  getServiceMarkupUiConfig,
  validateMarkupRule,
} = require("../services/markupConfig");

test("data keeps the existing eight markup bands", () => {
  assert.equal(DATA_BANDS.length, 8);
  assert.equal(getBandForAmount("data", 0).key, "0_500");
  assert.equal(getBandForAmount("data", 500).key, "0_500");
  assert.equal(getBandForAmount("data", 501).key, "501_1000");
  assert.equal(getBandForAmount("data", 300001).key, "300001_ABOVE");
});

test("cable TV uses the six requested amount bands and boundary ownership", () => {
  assert.equal(CABLE_BANDS.length, 6);
  assert.equal(getBandForAmount("cable_tv", 999).key, "1000_10000");
  assert.equal(getBandForAmount("cable_tv", 1000).key, "1000_10000");
  assert.equal(getBandForAmount("cable_tv", 9999.99).key, "1000_10000");
  assert.equal(getBandForAmount("cable_tv", 10000).key, "10000_20000");
  assert.equal(getBandForAmount("cable_tv", 20000).key, "20000_50000");
  assert.equal(getBandForAmount("cable_tv", 50000).key, "50000_100000");
  assert.equal(getBandForAmount("cable_tv", 100000).key, "100000_200000");
  assert.equal(getBandForAmount("cable_tv", 200000).key, "200000_500000");
  assert.equal(getBandForAmount("cable_tv", 500000).key, "200000_500000");
  assert.equal(getBandForAmount("cable_tv", 750000).key, "200000_500000");
});

test("flat services do not create artificial amount bands", () => {
  for (const service of ["airtime", "betting", "recharge_pin", "electricity"]) {
    assert.equal(getBandForAmount(service, 1).key, "flat");
    assert.equal(getBandForAmount(service, 2_000_000).key, "flat");
  }
});

test("markup rules are isolated by wallet source", () => {
  assert.notEqual(
    getRuleKey("airtime", "mysubwallet", "mtn", "flat"),
    getRuleKey("airtime", "iacafe", "mtn", "flat")
  );
  assert.notEqual(
    getRuleKey("data", "mysubwallet", "mtn", "0_500"),
    getRuleKey("data", "iacafe", "mtn", "0_500")
  );
});

test("Showmax markup is available under AICAF but not My Sub Wallet", () => {
  assert.deepEqual(
    getProductProvidersForWallet("cable_tv", "mysubwallet").map((item) => item.key),
    ["dstv", "gotv", "startimes"]
  );
  assert.deepEqual(
    getProductProvidersForWallet("cable_tv", "iacafe").map((item) => item.key),
    ["dstv", "gotv", "startimes", "showmax"]
  );
  assert.throws(() => validateMarkupRule({
    serviceType: "cable_tv",
    walletProvider: "mysubwallet",
    productProvider: "showmax",
    bandKey: "1000_10000",
    markupPercent: 10,
  }), /showmax.*mysubwallet/i);
});

test("admin configuration exposes the existing wallet capabilities", () => {
  const services = getServiceMarkupUiConfig();
  const airtime = services.find((item) => item.serviceType === "airtime");
  const cable = services.find((item) => item.serviceType === "cable_tv");
  assert.deepEqual(airtime.walletProviders, ["iacafe", "mysubwallet"]);
  assert.equal(cable.productProvidersByWallet.mysubwallet.length, 3);
  assert.equal(cable.productProvidersByWallet.iacafe.length, 4);
});
