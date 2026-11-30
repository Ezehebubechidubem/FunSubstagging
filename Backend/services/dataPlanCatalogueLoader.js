"use strict";

/**
 * Load regular and optional budget-data catalogues independently.
 *
 * A provider can have a temporary failure on one catalogue endpoint while
 * another endpoint remains healthy. A partial result is therefore usable.
 * The request fails only when every configured catalogue source fails.
 */
async function loadDataPlanCatalogues({
  fetchRegular,
  fetchBudget,
  onFailure = null,
} = {}) {
  if (typeof fetchRegular !== "function") {
    throw new TypeError("fetchRegular must be a function");
  }

  const sources = [
    { name: "regular", fetch: fetchRegular },
  ];

  if (typeof fetchBudget === "function") {
    sources.push({ name: "budget", fetch: fetchBudget });
  }

  const settled = await Promise.allSettled(
    sources.map(({ fetch }) => Promise.resolve().then(fetch))
  );

  const result = {
    regularResponse: null,
    budgetResponse: null,
    succeededSources: [],
    failures: [],
  };

  settled.forEach((outcome, index) => {
    const source = sources[index].name;

    if (outcome.status === "fulfilled") {
      result.succeededSources.push(source);
      if (source === "regular") result.regularResponse = outcome.value;
      if (source === "budget") result.budgetResponse = outcome.value;
      return;
    }

    const failure = { source, error: outcome.reason };
    result.failures.push(failure);

    if (typeof onFailure === "function") {
      try {
        onFailure(failure);
      } catch (_) {
        // Diagnostic logging must never prevent an available catalogue
        // from being returned to the customer.
      }
    }
  });

  if (result.succeededSources.length === 0) {
    const firstFailure = result.failures[0]?.error;
    const error = firstFailure instanceof Error
      ? firstFailure
      : new Error("All configured data-plan catalogue sources failed");

    error.code = error.code || "DATA_PLAN_CATALOGUE_SOURCES_FAILED";
    error.catalogueSourceFailures = result.failures.map(({ source, error: cause }) => ({
      source,
      message: String(cause?.message || "Catalogue request failed").slice(0, 240),
      code: cause?.code || null,
      status: Number(cause?.response?.status || 0) || null,
    }));

    throw error;
  }

  return result;
}

module.exports = { loadDataPlanCatalogues };
