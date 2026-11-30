"use strict";

/**
 * Executes exactly one provider-selected data catalogue request.
 *
 * The caller must choose the correct provider-specific method before calling
 * this helper. This module intentionally does not combine AICAF regular data
 * with AICAF Budget Data or try one endpoint after another.
 */
async function loadSelectedDataCatalogue({ fetchPlans, source = "selected", onFailure = null } = {}) {
  if (typeof fetchPlans !== "function") {
    throw new TypeError("fetchPlans must be a function");
  }

  try {
    const response = await fetchPlans();
    return { source, response };
  } catch (error) {
    if (typeof onFailure === "function") {
      try {
        onFailure({ source, error });
      } catch (_) {
        // Diagnostics must never hide the provider failure.
      }
    }
    throw error;
  }
}

module.exports = { loadSelectedDataCatalogue };
