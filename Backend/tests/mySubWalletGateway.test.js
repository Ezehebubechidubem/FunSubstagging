"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const calls = [];
const responses = {
  "/data-plan": {
    status: "success",
    plan: [
      { network: "GLO", network_type: "GIFTING", name: "750MB GIFTING", plan_id: "19", amount: "194" },
      { network: "MTN", network_type: "GIFTING", name: "500MB MTN", plan_id: "20", amount: "300" },
    ],
  },
  "/topup": { status: "success", message: "Airtime purchase successful" },
  "/data": { status: "success", message: "Data purchase successful" },
};

const fakeAxios = {
  create(config) {
    assert.equal(config.baseURL, "https://api.mysubwallet.ng/api");
    return {
      async get(path, options = {}) {
        calls.push({ method: "GET", path, options });
        return { data: responses[path] || { status: "success", data: [] } };
      },
      async post(path, body, options = {}) {
        calls.push({ method: "POST", path, body, options });
        return { data: responses[path] || { status: "success", message: "OK" } };
      },
    };
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "axios") return fakeAxios;
  return originalLoad.call(this, request, parent, isMain);
};
const { createMySubWalletGateway } = require("../services/mySubWalletGateway");
Module._load = originalLoad;

function resetCalls() { calls.length = 0; }

test("MySubWallet data catalogue maps network names and API price", async () => {
  resetCalls();
  const gateway = createMySubWalletGateway({ apiKey: "sk_test_unit_test" });
  const result = await gateway.getVariations({ product: "data", service_id: "3" });
  assert.equal(result.plans.length, 1);
  assert.equal(result.plans[0].id, "19");
  assert.equal(result.plans[0].rawPrice, 194);
  assert.equal(calls[0].path, "/data-plan");
  assert.equal(calls[0].options.headers.Authorization, "Token sk_test_unit_test");
});

test("MySubWallet data purchase uses provider plan ID, network ID, local Nigerian phone format and request-id", async () => {
  resetCalls();
  const gateway = createMySubWalletGateway({ apiKey: "sk_test_unit_test" });
  await gateway.buyData({
    request_id: "DATA_TEST_001",
    phone: "08012345678",
    service_id: "glo",
    plan: { id: "19", meta: { provider_plan_id: "19", network: "GLO" } },
  });
  const call = calls.find((item) => item.method === "POST");
  assert.equal(call.path, "/data");
  assert.deepEqual(call.body, {
    network: 3,
    phone: "08012345678",
    data_plan: 19,
    "request-id": "DATA_TEST_001",
    bypass: false,
  });
  assert.equal(call.options.headers.Authorization, "Token sk_test_unit_test");
});

test("MySubWallet data catalogue supports nested provider wrappers and descriptive network names", async () => {
  resetCalls();
  responses["/data-plan"] = {
    status: "success",
    data: {
      plans: [
        { network_name: "MTN SME", plan_id: "31", plan_name: "1GB 30 Days", price: "850" },
        { network_id: 3, id: "32", name: "2GB 30 Days", amount: "1200" },
      ],
    },
  };
  const gateway = createMySubWalletGateway({ apiKey: "sk_test_unit_test" });
  const mtn = await gateway.getVariations({ product: "data", service_id: "mtn" });
  assert.equal(mtn.plans.length, 1);
  assert.equal(mtn.plans[0].id, "31");
  assert.equal(mtn.plans[0].rawPrice, 850);
  assert.equal(mtn.plans[0].meta.provider_network_id, 1);
  const glo = await gateway.getVariations({ product: "data", service_id: "glo" });
  assert.equal(glo.plans.length, 1);
  assert.equal(glo.plans[0].meta.network, 3);
  assert.equal(glo.plans[0].meta.provider_network_id, 3);
  responses["/data-plan"] = {
    status: "success",
    plan: [
      { network: "GLO", network_type: "GIFTING", name: "750MB GIFTING", plan_id: "19", amount: "194" },
      { network: "MTN", network_type: "GIFTING", name: "500MB MTN", plan_id: "20", amount: "300" },
    ],
  };
});


test("MySubWallet data catalogue supports plans grouped under network names", async () => {
  resetCalls();
  responses["/data-plan"] = {
    status: "success",
    data: {
      MTN: [{ plan_id: "41", plan_name: "1GB MTN", amount: "700" }],
      Airtel: [{ plan_id: "42", plan_name: "2GB Airtel", amount: "1100" }],
      Glo: [{ plan_id: "43", plan_name: "3GB Glo", amount: "1500" }],
    },
  };
  const gateway = createMySubWalletGateway({ apiKey: "sk_test_unit_test" });
  const mtn = await gateway.getVariations({ product: "data", service_id: "mtn" });
  const airtel = await gateway.getVariations({ product: "data", service_id: "airtel" });
  const glo = await gateway.getVariations({ product: "data", service_id: "glo" });
  assert.deepEqual(mtn.plans.map((plan) => plan.id), ["41"]);
  assert.deepEqual(airtel.plans.map((plan) => plan.id), ["42"]);
  assert.deepEqual(glo.plans.map((plan) => plan.id), ["43"]);
  responses["/data-plan"] = {
    status: "success",
    plan: [
      { network: "GLO", network_type: "GIFTING", name: "750MB GIFTING", plan_id: "19", amount: "194" },
      { network: "MTN", network_type: "GIFTING", name: "500MB MTN", plan_id: "20", amount: "300" },
    ],
  };
});

test("MySubWallet airtime purchase uses documented topup request shape", async () => {
  resetCalls();
  const gateway = createMySubWalletGateway({ apiKey: "sk_test_unit_test" });
  await gateway.buyAirtime({
    request_id: "AIR_TEST_001",
    phone: "08012345678",
    service_id: "airtel",
    amount: 100,
  });
  const call = calls.find((item) => item.method === "POST");
  assert.equal(call.path, "/topup");
  assert.deepEqual(call.body, {
    network: 2,
    phone: "08012345678",
    plan_type: "VTU",
    amount: 100,
    "request-id": "AIR_TEST_001",
    bypass: false,
  });
});
