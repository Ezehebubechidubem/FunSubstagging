"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadSelectedDataCatalogue } = require("../services/dataPlanCatalogueLoader");

test("selected data catalogue invokes exactly one provider request", async () => {
  let calls = 0;
  const response = { success: true, data: { plans: [{ data_plan: 5002 }] } };
  const result = await loadSelectedDataCatalogue({
    source: "budget-data",
    fetchPlans: async () => {
      calls += 1;
      return response;
    },
  });

  assert.equal(calls, 1);
  assert.equal(result.source, "budget-data");
  assert.equal(result.response, response);
});

test("selected data catalogue reports the chosen provider failure and rethrows it", async () => {
  const providerError = new Error("Budget Data endpoint failed");
  const failures = [];

  await assert.rejects(
    loadSelectedDataCatalogue({
      source: "budget-data",
      fetchPlans: async () => { throw providerError; },
      onFailure: (failure) => failures.push(failure),
    }),
    (error) => error === providerError
  );

  assert.equal(failures.length, 1);
  assert.equal(failures[0].source, "budget-data");
  assert.equal(failures[0].error, providerError);
});

test("selected data catalogue requires one request function", async () => {
  await assert.rejects(
    loadSelectedDataCatalogue({}),
    /fetchPlans must be a function/
  );
});
