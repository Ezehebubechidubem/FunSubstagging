/* Shared FUNSUB purchase-status parser. Never infer completion from success:true alone. */
(function (global) {
  "use strict";

  const normalize = (value) => String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const SUCCESS = new Set(["success", "successful", "completed", "completed_api", "complete", "paid", "delivered", "fulfilled", "ok"]);
  const PENDING = new Set(["pending", "processing", "processing_api", "queued", "submitted", "initiated", "unknown", "in_progress", "inprogress", "accepted"]);
  const REVERSED = new Set(["reversed", "reverse", "refunded", "refund", "reversed_api", "refunded_api"]);
  const FAILED = new Set(["failed", "fail", "error", "declined", "cancelled", "canceled", "rejected", "failed_api"]);

  function getStatus(payload) {
    const root = payload && typeof payload === "object" ? payload : {};
    const tx = root.transaction || root.data?.transaction || root.result || {};
    const provider = root.providerResponse || root.data?.providerResponse || tx.providerResponse || {};
    const providerData = provider.data && typeof provider.data === "object" ? provider.data : provider;

    const rawValues = [
      tx.status, tx.transaction_status, tx.tx_status, tx.state,
      root.transaction_status, root.tx_status, root.status, root.state,
      root.data?.status, root.data?.state,
      provider.status, provider.transaction_status, provider.state, provider.response_status,
      providerData.status, providerData.transaction_status, providerData.state, providerData.response_status,
      root.code, root.data?.code, root.response_code, providerData.code
    ].map(normalize).filter(Boolean);

    // Be deliberately conservative: any explicit pending state prevents a success alert.
    if (rawValues.some((value) => PENDING.has(value) || value.includes("pending") || value.includes("processing") || value.includes("in_progress") || value.includes("queued"))) return "pending";
    if (rawValues.some((value) => REVERSED.has(value) || value.includes("revers" ) || value.includes("refund"))) return "reversed";
    if (rawValues.some((value) => FAILED.has(value) || value.includes("fail") || value.includes("declin") || value.includes("cancel") || value.includes("reject"))) return "failed";
    if (rawValues.some((value) => SUCCESS.has(value))) return "success";

    const codes = [root.code, root.response_code, root.responseCode, providerData.code, providerData.response_code]
      .map(normalize).filter(Boolean);
    if (codes.some((code) => ["00", "0", "000", "200"].includes(code))) return "success";

    if (root.pending === true || root.is_pending === true) return "pending";
    if (root.success === false) return "failed";

    // A bare success flag means the request was accepted, not necessarily fulfilled.
    return "unknown";
  }

  global.FunSubTransactionStatus = Object.freeze({ getStatus });
})(window);
