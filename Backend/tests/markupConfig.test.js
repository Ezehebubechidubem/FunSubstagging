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

test("every data provider and every data band can be saved, including 300001_ABOVE", () => {
  for (const walletProvider of ["iacafe", "mysubwallet"]) {
    for (const productProvider of ["mtn", "glo", "airtel", "9mobile"]) {
      for (const band of DATA_BANDS) {
        for (const submittedBandKey of [band.key, band.key.toLowerCase()]) {
          const saved = validateMarkupRule({
            serviceType: "data",
            walletProvider,
            productProvider,
            bandKey: submittedBandKey,
            markupPercent: 10,
          });
          assert.equal(saved.bandKey, band.key, `${walletProvider}/${productProvider}/${submittedBandKey}`);
          assert.equal(
            saved.ruleKey,
            getRuleKey("data", walletProvider, productProvider, band.key)
          );
        }
      }
    }
  }

  // The UI normalizes its DOM/data key to lowercase to match the DB rule_key.
  // The backend must still accept it and persist the canonical configured key.
  const lowercaseTopBand = validateMarkupRule({
    serviceType: "data",
    walletProvider: "iacafe",
    productProvider: "mtn",
    bandKey: "300001_above",
    markupPercent: 12.5,
  });
  assert.equal(lowercaseTopBand.bandKey, "300001_ABOVE");
  assert.equal(lowercaseTopBand.ruleKey, "data::iacafe::mtn::300001_above");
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

test("live checkout services are distinguished from registered-but-inactive services", () => {
  const services = getServiceMarkupUiConfig();
  const activeTypes = ["airtime", "data", "cable_tv", "betting", "electricity", "recharge_pin"];
  for (const serviceType of activeTypes) {
    assert.equal(services.find((item) => item.serviceType === serviceType).checkoutEnabled, true);
  }
  for (const serviceType of ["data_pin", "exam_pin", "bulk_sms", "airtime_to_cash"]) {
    const service = services.find((item) => item.serviceType === serviceType);
    assert.equal(service.checkoutEnabled, false);
    assert.match(service.checkoutNote, /does not currently have an active purchase\/debit route/i);
  }
});

test("database markup lookup uses selected wallet, provider and amount band", async () => {
  const { getMarkupPercentFromDatabase } = require("../services/markupConfig");
  const calls = [];
  const pool = {
    async query(sql, values) {
      calls.push(values);
      const wallet = values[1];
      return { rows: [{ markup_percent: wallet === "mysubwallet" ? "7.5" : "11.25", is_active: true }] };
    },
  };

  const mySub = await getMarkupPercentFromDatabase(pool, "data", 400, {
    walletProvider: "mysubwallet",
    productProvider: "mtn",
  });
  const aicaf = await getMarkupPercentFromDatabase(pool, "data", 400, {
    walletProvider: "iacafe",
    productProvider: "mtn",
  });

  assert.equal(mySub, 7.5);
  assert.equal(aicaf, 11.25);
  assert.deepEqual(calls[0], ["data", "mysubwallet", "mtn", "0_500"]);
  assert.deepEqual(calls[1], ["data", "iacafe", "mtn", "0_500"]);
});
