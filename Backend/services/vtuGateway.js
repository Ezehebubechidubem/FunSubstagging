const axios = require("axios");
const crypto = require("crypto");

function makeRequestId(prefix = "FUNSUB") {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
}

function isRetryableError(err) {
  const status = err?.response?.status;
  if (!status) return true;
  return status >= 500 || status === 408 || status === 425 || status === 429;
}

function clean(obj = {}) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  }
  return out;
}

function pickArray(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.plans)) return data.plans;
  if (Array.isArray(data?.data?.plans)) return data.data.plans;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.result)) return data.result;
  if (Array.isArray(data?.response)) return data.response;
  if (Array.isArray(data?.content?.variations)) return data.content.variations;
  if (Array.isArray(data?.data?.content?.variations)) return data.data.content.variations;
  if (Array.isArray(data?.data?.variations)) return data.data.variations;
  if (Array.isArray(data?.variations)) return data.variations;
  return [];
}

function normalizeText(value) {
  return String(value || "").trim().toLowerCase();
}

function isSuccessfulResponse(data) {
  if (!data) return false;

  if (data.success === true) return true;

  const status = normalizeText(data.status || data.response_status || data.state);
  const code = normalizeText(data.code || data.response_code || data.responseCode);
  const message = normalizeText(data.message || data.response_description || data.description);

  if (
    status === "success" ||
    status === "successful" ||
    status === "completed" ||
    status === "complete" ||
    status === "paid" ||
    status === "ok"
  ) {
    return true;
  }

  if (code === "000" || code === "00" || code === "0") return true;
  if (message.includes("success")) return true;

  return false;
}

function getErrorCode(data) {
  return normalizeText(
    data?.error?.code ||
      data?.code ||
      data?.error_code ||
      data?.response_code ||
      data?.responseCode
  );
}

function getErrorMessage(data) {
  return String(
    data?.error?.message ||
      data?.message ||
      data?.response_description ||
      data?.description ||
      "Request failed"
  ).trim();
}

class ProviderClient {
  constructor({ name, baseURL, apiKey, authType = "bearer", timeout = 30000, debugLogger = null }) {
    if (!name) throw new Error("Provider name is required");
    this.name = name;
    this.debugLogger = debugLogger;
    this.configured = Boolean(baseURL && apiKey);
    this.http = axios.create({
      baseURL: String(baseURL || "https://provider-not-configured.invalid").replace(/\/$/, ""),
      timeout,
      headers:
        String(authType).toLowerCase() === "x-api-key"
          ? {
              "X-API-Key": apiKey,
              "Content-Type": "application/json",
              Accept: "application/json",
            }
          : {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
    });
  }

  assertConfigured() {
    if (!this.configured) {
      const error = new Error(`${this.name} is not configured. Set its API base URL and API key on the backend host.`);
      error.code = `${String(this.name).toUpperCase()}_NOT_CONFIGURED`;
      throw error;
    }
  }

  isConfigured() {
    return this.configured;
  }

  async get(path, params) {
    this.assertConfigured();
    const startedAt = Date.now();
    this.debugLogger?.log("provider.http.request", {
      provider: this.name,
      method: "GET",
      path: String(path),
      queryParameterNames: Object.keys(params || {}).slice(0, 20),
    });
    try {
      const response = await this.http.get(path, { params });
      this.debugLogger?.log("provider.http.response", {
        provider: this.name,
        method: "GET",
        path: String(path),
        httpStatus: response.status,
        durationMs: Date.now() - startedAt,
        responseSummary: this.debugLogger.summarizePayload(response.data),
      });
      return response.data;
    } catch (error) {
      this.debugLogger?.logError("provider.http.failure", error, {
        provider: this.name,
        method: "GET",
        path: String(path),
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  async post(path, body) {
    this.assertConfigured();
    const startedAt = Date.now();
    this.debugLogger?.log("provider.http.request", {
      provider: this.name,
      method: "POST",
      path: String(path),
      bodyFieldNames: Object.keys(clean(body)).slice(0, 30),
    });
    try {
      const response = await this.http.post(path, clean(body));
      this.debugLogger?.log("provider.http.response", {
        provider: this.name,
        method: "POST",
        path: String(path),
        httpStatus: response.status,
        durationMs: Date.now() - startedAt,
        responseSummary: this.debugLogger.summarizePayload(response.data),
      });
      return response.data;
    } catch (error) {
      this.debugLogger?.logError("provider.http.failure", error, {
        provider: this.name,
        method: "POST",
        path: String(path),
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  }
}

function createVtuGateway({ primary, fallback }) {
  const p = new ProviderClient(primary);
  const f = fallback ? new ProviderClient(fallback) : null;

  const primaryBettingVerifyPath = primary?.bettingVerifyPath || "/verify-customer";
  const primaryBettingBuyPath = primary?.bettingBuyPath || "/betting";

  const fallbackBettingVerifyPath = fallback?.bettingVerifyPath || "/verify-customer";
  const fallbackBettingBuyPath = fallback?.bettingBuyPath || "/betting";

  const primaryElectricityVerifyPath = primary?.electricityVerifyPath || "/verify-customer";
  const primaryElectricityBuyPath = primary?.electricityBuyPath || "/electricity";

  const fallbackElectricityVerifyPath = fallback?.electricityVerifyPath || "/verify-customer";
  const fallbackElectricityBuyPath = fallback?.electricityBuyPath || "/electricity";

  async function withFallback(primaryFn, fallbackFn) {
    try {
      return await primaryFn();
    } catch (err) {
      if (!f || !isRetryableError(err)) throw err;
      return await fallbackFn();
    }
  }

  function normalizeDataPlan(item, source = "primary") {
    return {
      id: item.variation_id ?? item.data_plan ?? item.id ?? item.code,
      name: item.data_plan ?? item.name ?? item.variation_name ?? "Plan",
      price: Number(item.reseller_price ?? item.price ?? item.api_user_price ?? item.amount ?? 0),
      availability: item.availability ?? "Available",
      source,
      meta: item,
    };
  }

  function normalizeCablePlan(item, source = "primary") {
    return {
      id: item.variation_id ?? item.id ?? item.code ?? item.plan_id,
      name: item.name ?? item.variation_name ?? item.title ?? "Plan",
      price: Number(item.reseller_price ?? item.price ?? item.amount ?? 0),
      availability: item.availability ?? "Available",
      source,
      meta: item,
    };
  }

  async function getProviders() {
    return withFallback(
      () => p.get("/providers"),
      () => f.get("/providers")
    );
  }

  async function getVariations({ product, service_id } = {}) {
    if (!product) throw new Error("product is required");
    if (String(product).trim().toLowerCase() === "data") {
      const error = new Error("AICAF data plans must be loaded through Budget Data only.");
      error.code = "IACAFE_DATA_BUDGET_ONLY";
      throw error;
    }
    return withFallback(
      () => p.get("/variations", { product, service_id }),
      () => f.get("/variations", { product, service_id })
    );
  }

  async function getBudgetPlans({ network_id } = {}) {
    const normalizedNetworkId = Number(network_id);
    if (!Number.isInteger(normalizedNetworkId) || normalizedNetworkId < 1 || normalizedNetworkId > 4) {
      throw new Error("A valid AICAF Budget Data network_id (1-4) is required.");
    }

    // AICAF Budget Data is a dedicated API. Do not call /variations or
    // silently fall back to the regular /data catalogue.
    return p.get("/budget-data/plans", { network_id: normalizedNetworkId });
  }

  async function getCablePlans({ service_id } = {}) {
    const result = await withFallback(
      () => p.get("/variations", { product: "cable", service_id }),
      () => f.get("/variations", { product: "cable", service_id })
    );

    const list = pickArray(result);

    return {
      product: "cable",
      service_id,
      plans: list.map((x) => ({
        ...normalizeCablePlan(x, "cable"),
        purchase_route: "/cable",
        purchase_key: x.variation_id ?? x.id ?? x.code ?? x.plan_id,
      })),
      raw: result,
    };
  }

  async function getPlans({ product, service_id, network_id } = {}) {
    if (product === "data") {
      const result = await getBudgetPlans({ network_id });
      const list = pickArray(result);
      return {
        product: "data",
        service_id,
        network_id: Number(network_id),
        provider: "iacafe",
        plans: list.map((item) => {
          const planId = item.data_plan ?? item.id ?? item.code;
          return {
            id: planId,
            name: item.name ?? item.plan_name ?? "Budget Data Plan",
            price: Number(item.price ?? item.api_user_price ?? item.amount ?? 0),
            availability: item.availability ?? "Available",
            source: "budget-data",
            purchase_route: "/budget-data",
            purchase_key: planId,
            meta: item,
          };
        }),
        raw: result,
      };
    }

    if (product === "cable") {
      return getCablePlans({ service_id });
    }

    return getProviders();
  }

  async function buyAirtime({ request_id, phone, service_id, amount }) {
    const body = {
      request_id: request_id || makeRequestId("AIRTIME"),
      phone,
      service_id,
      amount,
    };

    return withFallback(
      () => p.post("/airtime", body),
      () => f.post("/airtime", body)
    );
  }

  async function buyBudgetData({ request_id, phone, data_plan, network_id }) {
    const numericPlanId = Number(data_plan);
    if (!Number.isSafeInteger(numericPlanId) || numericPlanId <= 0) {
      throw new Error("A valid numeric AICAF Budget Data data_plan ID is required.");
    }

    const numericNetworkId = network_id == null || network_id === ""
      ? undefined
      : Number(network_id);
    if (numericNetworkId !== undefined &&
        (!Number.isInteger(numericNetworkId) || numericNetworkId < 1 || numericNetworkId > 4)) {
      throw new Error("AICAF Budget Data network_id must be between 1 and 4.");
    }

    const body = clean({
      request_id: request_id || makeRequestId("BUDGETDATA"),
      phone,
      data_plan: numericPlanId,
      network_id: numericNetworkId,
    });

    // The documented AICAF Budget Data purchase route is /budget-data.
    // Never substitute the regular /data purchase endpoint.
    return p.post("/budget-data", body);
  }

  async function buyData({ request_id, phone, plan, service_id, network_id }) {
    if (!plan) throw new Error("Plan is required");

    const dataPlanId = plan.purchase_key ?? plan.id ?? plan.data_plan;
    const resolvedNetworkId = network_id ?? plan.meta?.network_id;

    // This is the AICAF adapter: every AICAF data purchase is Budget Data.
    // MySubWallet has its own adapter and continues to use its own /data API.
    return buyBudgetData({
      request_id: request_id || makeRequestId("BUDGETDATA"),
      phone,
      data_plan: dataPlanId,
      network_id: resolvedNetworkId,
    });
  }

  async function buyCable({ request_id, customer_id, service_id, plan, variation_id, subscription_type }) {
    const body = {
      request_id: request_id || makeRequestId("CABLE"),
      customer_id,
      service_id,
      variation_id: variation_id || (plan?.purchase_key ?? plan?.id),
      subscription_type,
    };

    return withFallback(
      () => p.post("/cable", body),
      () => f.post("/cable", body)
    );
  }

  async function verifyCableCustomer({ customer_id, service_id }) {
    const body = { customer_id, service_id };

    const verification = await withFallback(
      () => p.post("/verify-customer", body),
      () => f.post("/verify-customer", body)
    );

    if (!isSuccessfulResponse(verification)) {
      const code = getErrorCode(verification);
      const message = getErrorMessage(verification);
      const err = new Error(message || "Cable verification failed");
      err.response = { data: verification };
      if (code) err.code = code;
      throw err;
    }

    return verification;
  }

  async function buyElectricity(payload) {
    const body = {
      request_id: payload.request_id || makeRequestId("ELECTRICITY"),
      ...payload,
    };

    return withFallback(
      () => p.post(primaryElectricityBuyPath, body),
      () => f.post(fallbackElectricityBuyPath, body)
    );
  }

  async function verifyElectricityCustomer({ request_id, customer_id, service_id, variation_id }) {
    const body = clean({
      request_id: request_id || makeRequestId("ELECVERIFY"),
      customer_id,
      service_id,
      variation_id,
    });

    return withFallback(
      () => p.post(primaryElectricityVerifyPath, body),
      () => f.post(fallbackElectricityVerifyPath, body)
    );
  }

  async function buyEpins({ request_id, service_id, value, quantity }) {
    const body = {
      request_id: request_id || makeRequestId("EPIN"),
      service_id,
      value,
      quantity,
    };

    return withFallback(
      () => p.post("/epins", body),
      () => f.post("/epins", body)
    );
  }

  async function buyBetting({
    request_id,
    customer_id,
    service_id,
    amount,
    skip_verify = false,
  }) {
    const verifyPayload = {
      customer_id,
      service_id,
    };

    if (!skip_verify) {
      const verification = await withFallback(
        () => p.post(primaryBettingVerifyPath, verifyPayload),
        () => f.post(fallbackBettingVerifyPath, verifyPayload)
      );

      if (!isSuccessfulResponse(verification)) {
        const code = getErrorCode(verification);
        const message = getErrorMessage(verification);

        const err = new Error(message || "Betting verification failed");
        err.response = { data: verification };

        if (code === "customer_not_found") {
          err.code = "customer_not_found";
          throw err;
        }

        throw err;
      }
    }

    const body = {
      request_id: request_id || makeRequestId("BETTING"),
      customer_id,
      service_id,
      amount,
    };

    return withFallback(
      () => p.post(primaryBettingBuyPath, body),
      () => f.post(fallbackBettingBuyPath, body)
    );
  }

  async function verifyBettingCustomer({ customer_id, service_id }) {
    const body = {
      customer_id,
      service_id,
    };

    const verification = await withFallback(
      () => p.post(primaryBettingVerifyPath, body),
      () => f.post(fallbackBettingVerifyPath, body)
    );

    if (!isSuccessfulResponse(verification)) {
      const code = getErrorCode(verification);
      const message = getErrorMessage(verification);
      const err = new Error(message || "Betting verification failed");
      err.response = { data: verification };
      if (code) err.code = code;
      throw err;
    }

    return verification;
  }

  async function requery(request_id) {
    return withFallback(
      () => p.post("/requery", { request_id }),
      () => f.post("/requery", { request_id })
    );
  }

  return {
    primary: p.name,
    fallback: f?.name || null,
    isConfigured: () => p.isConfigured(),
    getProviders,
    getVariations,
    getBudgetPlans,
    getCablePlans,
    getPlans,
    buyAirtime,
    buyBudgetData,
    buyData,
    buyCable,
    verifyCableCustomer,
    buyElectricity,
    verifyElectricityCustomer,
    buyEpins,
    buyBetting,
    verifyBettingCustomer,
    requery,
  };
}

function createIacafeGateway({
  baseURL,
  apiKey,
  authType = "bearer",
  timeout = 30000,
  fallback,
  debugLogger = null,
} = {}) {
  return createVtuGateway({
    primary: {
      name: "iacafe",
      baseURL,
      apiKey,
      authType,
      timeout,
      debugLogger,
      bettingVerifyPath: "/verify-customer",
      bettingBuyPath: "/betting",
      electricityVerifyPath: "/verify-customer",
      electricityBuyPath: "/electricity",
    },
    fallback: fallback
      ? {
          name: fallback.name || "fallback",
          baseURL: fallback.baseURL,
          apiKey: fallback.apiKey,
          authType: fallback.authType || "bearer",
          timeout: fallback.timeout || timeout,
          debugLogger,
          bettingVerifyPath: fallback.bettingVerifyPath || "/verify-customer",
          bettingBuyPath: fallback.bettingBuyPath || "/betting",
          electricityVerifyPath: fallback.electricityVerifyPath || "/verify-customer",
          electricityBuyPath: fallback.electricityBuyPath || "/electricity",
        }
      : null,
  });
}

module.exports = {
  createVtuGateway,
  createIacafeGateway,
  makeRequestId,
  isRetryableError,
};