"use strict";

const { loadSelectedDataCatalogue } = require("./dataPlanCatalogueLoader");

/**
 * Select exactly one data-catalogue API for the configured provider.
 * AICAF is Budget Data only. MySubWallet uses its own native data-plan API.
 */
async function loadDataPlansForProvider({
  provider,
  networkId,
  serviceId,
  invoke,
  onFailure = null,
} = {}) {
  if (typeof invoke !== "function") {
    throw new TypeError("invoke must be a function");
  }

  const selectedProvider = String(provider || "").trim().toLowerCase();
  let source;
  let method;
  let args;

  if (selectedProvider === "iacafe") {
    const numericNetworkId = Number(networkId);
    if (!Number.isInteger(numericNetworkId) || numericNetworkId < 1 || numericNetworkId > 4) {
      throw new Error("A valid AICAF Budget Data network_id (1-4) is required.");
    }
    source = "budget-data";
    method = "getBudgetPlans";
    args = { network_id: numericNetworkId };
  } else if (selectedProvider === "mysubwallet") {
    const normalizedServiceId = String(serviceId || "").trim().toLowerCase();
    if (!normalizedServiceId) {
      throw new Error("service_id is required for MySubWallet data plans.");
    }
    source = "mysubwallet-data";
    method = "getVariations";
    args = { product: "data", service_id: normalizedServiceId };
  } else {
    throw new Error(`Unsupported data provider: ${selectedProvider || "(empty)"}`);
  }

  return loadSelectedDataCatalogue({
    source,
    fetchPlans: () => invoke(method, args, selectedProvider),
    onFailure,
  });
}

module.exports = { loadDataPlansForProvider };
