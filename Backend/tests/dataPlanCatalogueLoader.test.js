"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadDataPlanCatalogues } = require("../services/dataPlanCatalogueLoader");

test("regular AICAF catalogue failure does not block working budget-data plans", async () => {
  const failures = [];
  const budgetPlans = {
    success: true,
    data: { plans: [{ data_plan: "mtn-1gb", name: "MTN 1GB", api_user_price: 500 }] },
  };

  const result = await loadDataPlanCatalogues({
    fetchRegular: async () => {
      throw Object.assign(new Error("Regular variations upstream error"), {
        code: "ERR_BAD_RESPONSE",
      });
    },
    fetchBudget: async () => budgetPlans,
    onFailure: (failure) => failures.push(failure.source),
  });

  assert.equal(result.regularResponse, null);
  assert.equal(result.budgetResponse, budgetPlans);
  assert.deepEqual(result.succeededSources, ["budget"]);
  assert.deepEqual(failures, ["regular"]);
});

test("MySubWallet regular catalogue failure still fails when no budget endpoint exists", async () => {
  const regularError = Object.assign(new Error("MySubWallet catalogue unavailable"), {
    code: "MYSUBWALLET_UNAVAILABLE",
  });

  await assert.rejects(
    loadDataPlanCatalogues({ fetchRegular: async () => { throw regularError; } }),
    (error) => error === regularError
      && error.catalogueSourceFailures[0].source === "regular"
  );
});

test("catalogue request fails when both AICAF catalogue sources fail", async () => {
  const regularError = new Error("Regular endpoint failed");
  const budgetError = new Error("Budget endpoint failed");
  const failures = [];

  await assert.rejects(
    loadDataPlanCatalogues({
      fetchRegular: async () => { throw regularError; },
      fetchBudget: async () => { throw budgetError; },
      onFailure: ({ source }) => failures.push(source),
    }),
    (error) => error === regularError
      && error.catalogueSourceFailures.length === 2
  );

  assert.deepEqual(failures, ["regular", "budget"]);
});

test("both successful catalogue responses are preserved", async () => {
  const regular = { plans: [{ id: "regular-1" }] };
  const budget = { plans: [{ id: "budget-1" }] };

  const result = await loadDataPlanCatalogues({
    fetchRegular: async () => regular,
    fetchBudget: async () => budget,
  });

  assert.equal(result.regularResponse, regular);
  assert.equal(result.budgetResponse, budget);
  assert.deepEqual(result.succeededSources, ["regular", "budget"]);
  assert.deepEqual(result.failures, []);
});
