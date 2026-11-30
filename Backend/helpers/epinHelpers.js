const EPIN_LOAD_CODE = "*311*PIN#";
const EPIN_CHECK_CODE = "*310#";

function normalizeMeta(meta) {
  if (!meta) return {};
  if (typeof meta === "object" && !Array.isArray(meta)) return meta;

  if (typeof meta === "string") {
    try {
      const parsed = JSON.parse(meta);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return { rawMeta: meta };
    }
  }

  return {};
}

function safeNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function extractPins(meta = {}, providerResponse = {}) {
  const candidates = [
    meta?.pins,
    meta?.generatedPins,
    meta?.providerPins,
    meta?.pin_list,
    providerResponse?.data?.pins,
    providerResponse?.pins,
    providerResponse?.data?.generatedPins,
  ];

  const source = candidates.find(Array.isArray) || [];
  return source
    .map((item, index) => ({
      index: index + 1,
      pin: String(item?.pin || item?.code || item?.value || "").trim(),
      serial: String(item?.serial || item?.sn || item?.serialNumber || "").trim(),
    }))
    .filter((item) => item.pin);
}

function normalizeEpinTransaction(row) {
  const meta = normalizeMeta(row.meta);
  const providerResponse = normalizeMeta(meta.providerResponse || meta.rawProviderResponse || {});
  const pins = extractPins(meta, providerResponse);

  const requestId =
    meta.request_id ||
    meta.requestId ||
    row.reference ||
    row.id ||
    "";

  const network =
    meta.service_id ||
    meta.network ||
    meta.networkName ||
    meta.serviceName ||
    "";

  return {
    id: row.id,
    user_id: row.user_id,
    type: row.type,
    category: row.category,
    amount: safeNumber(row.amount),
    currency: row.currency || "NGN",
    status: row.status,
    reference: row.reference,
    description: row.description,
    requestId,
    network,
    networkName: String(network || "").toUpperCase(),
    value: safeNumber(meta.value || meta.denomination || meta.faceValue),
    quantity: Math.max(1, safeNumber(meta.quantity || pins.length || 1)),
    loadPinCode: EPIN_LOAD_CODE,
    checkBalanceCode: EPIN_CHECK_CODE,
    pins,
    created_at: row.created_at,
    updated_at: row.updated_at,
    meta: {
      ...meta,
      pins,
      loadPinCode: EPIN_LOAD_CODE,
      checkBalanceCode: EPIN_CHECK_CODE,
    },
  };
}

module.exports = {
  EPIN_LOAD_CODE,
  EPIN_CHECK_CODE,
  normalizeMeta,
  safeNumber,
  extractPins,
  normalizeEpinTransaction,
};