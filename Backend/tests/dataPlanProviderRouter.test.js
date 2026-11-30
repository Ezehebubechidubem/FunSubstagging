"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadDataPlansForProvider } = require("../services/dataPlanProviderRouter");

test("AICAF data routing invokes Budget Data only with the documented network_id", async () => {
  const calls = [];
  const response = { success: true, data: { network: "MTN", network_id: 1, plans: [] } };
  const result = await loadDataPlansForProvider({
    provider: "iacafe",
    networkId: "1",
    serviceId: "mtn",
    invoke: async (method, args, provider) => {
      calls.push({ method, args, provider });
      return response;
    },
  });

  assert.equal(result.source, "budget-data");
  assert.equal(result.response, response);
  assert.deepEqual(calls, [{ method: "getBudgetPlans", args: { network_id: 1 }, provider: "iacafe" }]);
});

test("MySubWallet routing uses its own native data catalogue", async () => {
  const calls = [];
  await loadDataPlansForProvider({
    provider: "mysubwallet",
    serviceId: "GLO",
    invoke: async (method, args, provider) => {
      calls.push({ method, args, provider });
      return { plans: [] };
    },
  });

  assert.deepEqual(calls, [{
    method: "getVariations",
    args: { product: "data", service_id: "glo" },
    provider: "mysubwallet",
  }]);
});

test("AICAF data routing never falls back to regular variations when Budget Data fails", async () => {
  const calls = [];
  const failure = new Error("AICAF Budget Data returned 403");
  await assert.rejects(
    loadDataPlansForProvider({
      provider: "iacafe",
      networkId: 2,
      serviceId: "glo",
      invoke: async (method, args, provider) => {
        calls.push({ method, args, provider });
        throw failure;
      },
    }),
    (error) => error === failure
  );
  assert.deepEqual(calls.map((item) => item.method), ["getBudgetPlans"]);
});

test("AICAF data routing requires a documented network ID", async () => {
  let invoked = false;
  await assert.rejects(
    loadDataPlansForProvider({
      provider: "iacafe",
      networkId: 5,
      serviceId: "mtn",
      invoke: async () => { invoked = true; },
    }),
    /network_id \(1-4\)/i
  );
  assert.equal(invoked, false);
});
