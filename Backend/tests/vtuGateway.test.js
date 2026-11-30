"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const calls = [];
let nextResponse = {
  success: true,
  data: {
    network: "MTN",
    network_id: 1,
    plans: [{ data_plan: 5002, name: "1GB SME", price: "250.00", validity: "30 Days" }],
  },
};
const fakeAxios = {
  create(config) {
    calls.push({ type: "create", config });
    return {
      async get(path, options = {}) {
        calls.push({ type: "get", path, options });
        return { data: nextResponse };
      },
      async post(path, body) {
        calls.push({ type: "post", path, body });
        return { data: { success: true } };
      },
    };
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "axios") return fakeAxios;
  return originalLoad.call(this, request, parent, isMain);
};
const { createIacafeGateway } = require("../services/vtuGateway");
Module._load = originalLoad;

function reset() {
  calls.length = 0;
  nextResponse = {
    success: true,
    data: {
      network: "MTN",
      network_id: 1,
      plans: [{ data_plan: 5002, name: "1GB SME", price: "250.00", validity: "30 Days" }],
    },
  };
}

test("AICAF data catalogue uses only the documented Budget Data plans endpoint", async () => {
  reset();
  const gateway = createIacafeGateway({ baseURL: "https://iacafe.example/devapi/v1", apiKey: "test-key" });
  const result = await gateway.getBudgetPlans({ network_id: 1 });

  assert.equal(result.data.plans[0].data_plan, 5002);
  const clientConfig = calls.find((entry) => entry.type === "create").config;
  assert.equal(clientConfig.headers.Authorization, "Bearer test-key");
  const request = calls.find((entry) => entry.type === "get");
  assert.equal(request.path, "/budget-data/plans");
  assert.deepEqual(request.options.params, { network_id: 1 });
  assert.equal(calls.filter((entry) => entry.type === "get").length, 1);
  assert.equal(gateway.isConfigured(), true);
});

test("AICAF data catalogue refuses the regular variations endpoint", async () => {
  reset();
  const gateway = createIacafeGateway({ baseURL: "https://iacafe.example/devapi/v1", apiKey: "test-key" });
  await assert.rejects(
    gateway.getVariations({ product: "data", service_id: "mtn" }),
    /Budget Data only/i
  );
  assert.equal(calls.filter((entry) => entry.type === "get").length, 0);
});

test("AICAF data purchase posts data_plan and network_id to Budget Data only", async () => {
  reset();
  const gateway = createIacafeGateway({ baseURL: "https://iacafe.example/devapi/v1", apiKey: "test-key" });
  await gateway.buyData({
    request_id: "DATA_TEST_001",
    phone: "08031234567",
    service_id: "mtn",
    network_id: "1",
    plan: { id: "5002", purchase_key: "5002", purchase_route: "/data" },
  });

  const request = calls.find((entry) => entry.type === "post");
  assert.equal(request.path, "/budget-data");
  assert.deepEqual(request.body, {
    request_id: "DATA_TEST_001",
    phone: "08031234567",
    data_plan: 5002,
    network_id: 1,
  });
  assert.equal(calls.some((entry) => entry.type === "post" && entry.path === "/data"), false);
});

test("AICAF getPlans returns only Budget Data plans", async () => {
  reset();
  const gateway = createIacafeGateway({ baseURL: "https://iacafe.example/devapi/v1", apiKey: "test-key" });
  const result = await gateway.getPlans({ product: "data", service_id: "mtn", network_id: 1 });
  assert.equal(result.plans.length, 1);
  assert.equal(result.plans[0].id, 5002);
  assert.equal(result.plans[0].price, 250);
  assert.equal(result.plans[0].purchase_route, "/budget-data");
  assert.deepEqual(calls.filter((entry) => entry.type === "get").map((entry) => entry.path), ["/budget-data/plans"]);
});

test("AICAFE can be left unconfigured without stopping the backend, but calls fail clearly", async () => {
  reset();
  const gateway = createIacafeGateway({ baseURL: "", apiKey: "" });
  assert.equal(gateway.isConfigured(), false);
  await assert.rejects(gateway.getBudgetPlans({ network_id: 1 }), /not configured/i);
});
