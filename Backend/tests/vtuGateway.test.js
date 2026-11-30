"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const calls = [];
let nextResponse = { success: true, data: { content: { variations: [{ variation_id: "mtn-1", name: "MTN 1GB", reseller_price: 800 }] } } };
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
  nextResponse = { success: true, data: { content: { variations: [{ variation_id: "mtn-1", name: "MTN 1GB", reseller_price: 800 }] } } };
}

test("AICAFE adapter loads the original variations endpoint and unwraps its plan response", async () => {
  reset();
  const gateway = createIacafeGateway({ baseURL: "https://iacafe.example/api", apiKey: "test-key" });
  const result = await gateway.getVariations({ product: "data", service_id: "mtn" });
  assert.equal(result.data.content.variations[0].variation_id, "mtn-1");
  const clientConfig = calls.find((entry) => entry.type === "create").config;
  assert.equal(clientConfig.headers.Authorization, "Bearer test-key");
  const request = calls.find((entry) => entry.type === "get");
  assert.equal(request.path, "/variations");
  assert.deepEqual(request.options.params, { product: "data", service_id: "mtn" });
  assert.equal(gateway.isConfigured(), true);
});

test("AICAFE can be left unconfigured without stopping the backend, but calls fail clearly", async () => {
  reset();
  const gateway = createIacafeGateway({ baseURL: "", apiKey: "" });
  assert.equal(gateway.isConfigured(), false);
  await assert.rejects(gateway.getVariations({ product: "data", service_id: "mtn" }), /not configured/i);
});
