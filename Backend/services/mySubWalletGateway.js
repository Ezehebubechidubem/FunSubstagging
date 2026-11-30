"use strict";

const axios = require("axios");

const DEFAULT_BASE_URL = "https://api.mysubwallet.ng/api";

const NETWORK_IDS = Object.freeze({
  mtn: 1,
  airtel: 2,
  glo: 3,
  "9mobile": 4,
  etisalat: 4,
});

function text(value) {
  return String(value ?? "").trim();
}

function key(value) {
  return text(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function listFrom(payload, keys, depth = 0) {
  if (!payload || depth > 5) return [];
  for (const keyName of keys) {
    const candidate = payload?.[keyName];
    if (Array.isArray(candidate)) return candidate;
    if (candidate && typeof candidate === 'object') {
      const nested = listFrom(candidate, keys, depth + 1);
      if (nested.length) return nested;
      if (Array.isArray(candidate.data)) return candidate.data;
    }
  }

  if (Array.isArray(payload?.data)) return payload.data;
  for (const wrapper of ['result', 'response', 'payload']) {
    if (payload?.[wrapper] && typeof payload[wrapper] === 'object') {
      const nested = listFrom(payload[wrapper], keys, depth + 1);
      if (nested.length) return nested;
    }
  }
  return [];
}

function canonicalNetwork(value) {
  const normalized = key(value);
  if (!normalized) return '';
  const numeric = { '1': 'mtn', '2': 'airtel', '3': 'glo', '4': '9mobile' };
  if (numeric[normalized]) return numeric[normalized];
  if (normalized.includes('mtn')) return 'mtn';
  if (normalized.includes('airtel')) return 'airtel';
  if (normalized === 'glo' || normalized.includes('globacom')) return 'glo';
  if (normalized.includes('9mobile') || normalized.includes('etisalat')) return '9mobile';
  return normalized;
}

function dataPlanRows(payload) {
  const rows = [];
  const seen = new Set();
  const planArrayKeys = ['plan', 'plans', 'items', 'variations', 'data_plans', 'dataPlans'];

  function walk(node, inheritedNetwork = '', depth = 0) {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (!item || typeof item !== 'object') continue;
        const explicitNetwork = item.network ?? item.network_name ?? item.networkName ?? item.network_id ?? item.networkId ?? item.service_id ?? item.serviceId ?? item.provider;
        const ownNetwork = explicitNetwork == null || explicitNetwork === '' ? inheritedNetwork : explicitNetwork;
        const hasPlanIdentifier = item.plan_id != null || item.id != null || item.data_plan != null || item.variation_id != null || item.code != null;
        const hasPlanValue = item.amount != null || item.price != null || item.plan_price != null || item.name != null || item.plan_name != null;
        if (hasPlanIdentifier && hasPlanValue) {
          const signature = `${item.plan_id ?? item.id ?? item.data_plan ?? item.variation_id ?? item.code}|${canonicalNetwork(ownNetwork)}|${item.name ?? item.plan_name ?? ''}`;
          if (!seen.has(signature)) {
            seen.add(signature);
            rows.push({ ...item, __network: ownNetwork || '' });
          }
        } else {
          walk(item, ownNetwork || inheritedNetwork, depth + 1);
        }
      }
      return;
    }
    if (typeof node !== 'object') return;
    const nodeNetwork = node.network ?? node.network_name ?? node.networkName ?? node.network_id ?? node.networkId ?? node.service_id ?? node.serviceId ?? node.provider ?? inheritedNetwork;
    for (const keyName of planArrayKeys) {
      if (node[keyName] != null) walk(node[keyName], nodeNetwork, depth + 1);
    }
    // Some catalogue responses are grouped by network name instead of
    // attaching a network field to every plan (for example { MTN: [...],
    // Airtel: [...] }). Preserve that provider context while descending.
    for (const [childKey, childValue] of Object.entries(node)) {
      if (!childValue || typeof childValue !== 'object') continue;
      const networkKey = canonicalNetwork(childKey);
      if (['mtn', 'airtel', 'glo', '9mobile'].includes(networkKey)) {
        walk(childValue, networkKey, depth + 1);
      }
    }

    if (!rows.length) {
      for (const wrapper of ['data', 'result', 'response', 'payload', 'content']) {
        if (node[wrapper] && typeof node[wrapper] === 'object') walk(node[wrapper], nodeNetwork, depth + 1);
      }
    }
  }

  walk(payload);
  if (!rows.length) {
    const fallback = listFrom(payload, ['plan', 'plans', 'data_plans', 'dataPlans']);
    for (const item of fallback) if (item && typeof item === 'object') rows.push({ ...item });
  }
  return rows;
}

function networkId(value) {
  const normalized = canonicalNetwork(value);
  if (/^[1-4]$/.test(normalized)) return Number(normalized);

  const id = NETWORK_IDS[normalized];
  if (!id) {
    throw new Error(`Unsupported MySubWallet network: ${value}`);
  }
  return id;
}

function networkName(value) {
  const normalized = key(value);

  const reverse = {
    "1": "mtn",
    "2": "airtel",
    "3": "glo",
    "4": "9mobile",
  };

  return reverse[normalized] || normalized;
}

/**
 * Convert Nigerian phone numbers into the 11-digit local format.
 *
 * Accepted:
 * 08012345678      -> 08012345678
 * 8012345678       -> 08012345678
 * 2348012345678    -> 08012345678
 * +2348012345678   -> 08012345678
 *
 * MySubWallet's response requires 11 digits.
 */
function nigeriaPhone(value) {
  const digits = text(value).replace(/\D/g, "");

  let phone;

  // International Nigerian format: 234 + 10 digits.
  if (digits.startsWith("234")) {
    const nationalNumber = digits.slice(3);

    if (nationalNumber.length !== 10) {
      throw new Error("Invalid Nigerian phone number.");
    }

    phone = `0${nationalNumber}`;
  }

  // Local Nigerian format: 0 + 10 digits.
  else if (digits.startsWith("0") && digits.length === 11) {
    phone = digits;
  }

  // Ten-digit number without the leading zero.
  else if (digits.length === 10) {
    phone = `0${digits}`;
  }

  else {
    throw new Error(
      "Enter a valid Nigerian phone number with 11 digits."
    );
  }

  if (!/^0\d{10}$/.test(phone)) {
    throw new Error("Invalid Nigerian phone number.");
  }

  return phone;
}

function providerMatches(
  item,
  serviceId,
  { idKeys = [], nameKeys = [] } = {}
) {
  const wanted = key(serviceId);

  if (!wanted) return false;

  for (const field of idKeys) {
    if (
      item?.[field] !== undefined &&
      key(item[field]) === wanted
    ) {
      return true;
    }
  }

  const aliases = {
    startimes: ["startime", "startimes"],
    phedc: ["portharcourtelectricity", "phedc"],
    ikedc: ["ikejaelectricity", "ikedc"],
    ekedc: ["ekoelectricity", "eko", "ekedc"],
    aedc: ["abujaelectricity", "aedc"],
    ibedc: ["ibadanelectricity", "ibedc"],
    jedc: ["josdisco", "jedc"],
    kedco: ["kanoelectricity", "kedco"],
    eedc: ["enuguelectricity", "eedc"],
    yedc: ["yolaelectricity", "yedc"],
  };

  const acceptable = new Set([
    wanted,
    ...(aliases[wanted] || []),
  ]);

  return nameKeys.some((field) => {
    const candidate = key(item?.[field]);

    return (
      candidate &&
      [...acceptable].some(
        (value) =>
          candidate === value ||
          candidate.includes(value) ||
          value.includes(candidate)
      )
    );
  });
}

function unwrapApiFailure(response) {
  const status = text(
    response?.status || response?.state
  ).toLowerCase();

  if (
    ["fail", "failed", "error", "false"].includes(status) ||
    response?.success === false
  ) {
    const error = new Error(
      text(response?.message || response?.error?.message) ||
        "MySubWallet request failed"
    );

    error.response = {
      status: 400,
      data: response,
    };

    throw error;
  }

  return response;
}

function createMySubWalletGateway({
  apiKey = process.env.MYSUBWALLET_API_KEY,
  baseURL =
    process.env.MYSUBWALLET_BASE_URL || DEFAULT_BASE_URL,
  timeout = Number(
    process.env.MYSUBWALLET_TIMEOUT_MS || 30000
  ),
  debugLogger = null,
} = {}) {
  const client = axios.create({
    baseURL: String(baseURL).replace(/\/$/, ""),
    timeout,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  });

  function assertConfigured() {
    if (!apiKey) {
      const error = new Error(
        "MySubWallet API key is not configured. Set MYSUBWALLET_API_KEY in the staging Render environment."
      );

      error.code = "MYSUBWALLET_NOT_CONFIGURED";

      throw error;
    }
  }

  async function get(path, params) {
    assertConfigured();
    const startedAt = Date.now();
    debugLogger?.log("provider.http.request", {
      provider: "mysubwallet",
      method: "GET",
      path: String(path),
      queryParameterNames: Object.keys(params || {}).slice(0, 20),
      authScheme: "Token",
    });

    try {
      const response = await client.get(path, {
        params,
        headers: { Authorization: `Token ${apiKey}` },
      });
      const data = unwrapApiFailure(response.data);
      debugLogger?.log("provider.http.response", {
        provider: "mysubwallet",
        method: "GET",
        path: String(path),
        httpStatus: response.status,
        durationMs: Date.now() - startedAt,
        responseSummary: debugLogger.summarizePayload(data),
      });
      return data;
    } catch (error) {
      debugLogger?.logError("provider.http.failure", error, {
        provider: "mysubwallet",
        method: "GET",
        path: String(path),
        durationMs: Date.now() - startedAt,
        authScheme: "Token",
      });
      throw error;
    }
  }

  async function post(path, body) {
    assertConfigured();
    const startedAt = Date.now();
    debugLogger?.log("provider.http.request", {
      provider: "mysubwallet",
      method: "POST",
      path: String(path),
      bodyFieldNames: Object.keys(body || {}).slice(0, 30),
      authScheme: "Token",
    });

    try {
      const response = await client.post(path, body, {
        headers: { Authorization: `Token ${apiKey}` },
      });
      const data = unwrapApiFailure(response.data);
      debugLogger?.log("provider.http.response", {
        provider: "mysubwallet",
        method: "POST",
        path: String(path),
        httpStatus: response.status,
        durationMs: Date.now() - startedAt,
        responseSummary: debugLogger.summarizePayload(data),
      });
      return data;
    } catch (error) {
      debugLogger?.logError("provider.http.failure", error, {
        provider: "mysubwallet",
        method: "POST",
        path: String(path),
        durationMs: Date.now() - startedAt,
        authScheme: "Token",
      });
      throw error;
    }
  }

  function normalizePurchaseResponse(response) {
    const nested =
      response?.data || response?.transaction || {};

    const transactionStatus =
      nested?.transaction_status ||
      nested?.status ||
      response?.transaction_status ||
      response?.status;

    return transactionStatus
      ? {
          ...response,
          status: text(transactionStatus).toLowerCase(),
          transaction_status: text(
            transactionStatus
          ).toLowerCase(),
        }
      : response;
  }

  async function findNetworkRecord(serviceId) {
    const result = await get("/networks");

    const records = listFrom(result, ["network"]);

    const wanted = networkName(serviceId);

    const found = records.find(
      (item) =>
        key(item.network) === key(wanted) ||
        key(item.name) === key(wanted)
    );

    if (found?.plan_id) {
      return found;
    }

    return {
      network: text(serviceId).toUpperCase(),
      plan_id: networkId(serviceId),
    };
  }

  async function findCableRecord(serviceId) {
    const result = await get("/cable-providers");

    const records = listFrom(result, ["provider"]);

    const found = records.find((item) =>
      providerMatches(item, serviceId, {
        idKeys: ["id", "plan_id", "cable_id"],
        nameKeys: ["cable_name", "name", "provider"],
      })
    );

    if (!found) {
      throw new Error(
        `MySubWallet does not list cable provider '${serviceId}'. Refresh the cable provider catalogue and confirm its name.`
      );
    }

    return found;
  }

  async function findDiscoRecord(serviceId) {
    const result = await get("/discos");

    const records = listFrom(result, ["bill"]);

    const found = records.find((item) =>
      providerMatches(item, serviceId, {
        idKeys: ["id", "plan_id", "disco_id"],
        nameKeys: [
          "disco_name",
          "name",
          "provider",
          "disco",
        ],
      })
    );

    if (!found) {
      throw new Error(
        `MySubWallet does not list electricity provider '${serviceId}'. Refresh the DISCO catalogue and confirm its name.`
      );
    }

    return found;
  }

  async function findBettingRecord(serviceId) {
    const result = await get("/betting-billers");

    const records = listFrom(result, ["data"]);

    const found = records.find((item) =>
      providerMatches(item, serviceId, {
        idKeys: ["id", "betting_id", "biller_id"],
        nameKeys: ["name", "biller_name", "provider"],
      })
    );

    if (!found) {
      throw new Error(
        `MySubWallet does not list betting provider '${serviceId}'. Refresh the betting catalogue and confirm its name.`
      );
    }

    return found;
  }

  async function getDataPlans({ service_id } = {}) {
    const result = await get('/data-plan');
    const plans = dataPlanRows(result);
    const wanted = service_id ? canonicalNetwork(networkName(service_id)) : '';
    const labeledPlans = plans.filter((item) => {
      const value = item.__network ?? item.network ?? item.network_name ?? item.networkName ?? item.network_id ?? item.networkId ?? item.service_id ?? item.serviceId ?? item.provider;
      return value !== undefined && value !== null && String(value).trim() !== '';
    });
    const filtered = wanted && labeledPlans.length
      ? plans.filter((item) => {
          const value = item.__network ?? item.network ?? item.network_name ?? item.networkName ?? item.network_id ?? item.networkId ?? item.service_id ?? item.serviceId ?? item.provider;
          return canonicalNetwork(value) === wanted;
        })
      : plans;

    return {
      product: 'data',
      provider: 'mysubwallet',
      plans: filtered.map((item) => {
        const rawNetwork = item.__network ?? item.network ?? item.network_name ?? item.networkName ?? item.network_id ?? item.networkId ?? item.service_id ?? item.serviceId ?? item.provider ?? service_id;
        const providerPlanId = item.plan_id ?? item.id ?? item.data_plan ?? item.variation_id ?? item.code;
        const rawPrice = item.amount ?? item.price ?? item.plan_price ?? item.cost ?? item.reseller_price ?? 0;
        const cleanPrice = Number(String(rawPrice).replace(/[^0-9.]/g, ''));
        const planName = item.name ?? item.plan_name ?? item.data_plan_name ?? item.variation_name ?? item.description ??
          [item.volume ?? item.size, item.network_type ?? item.type, item.validity].filter(Boolean).join(' ') ??
          `${rawNetwork || 'Data'} plan`;
        let providerNetworkId = null;
        try { providerNetworkId = networkId(rawNetwork || service_id); } catch (_) {}

        return {
          id: providerPlanId ?? `${canonicalNetwork(rawNetwork)}-${planName}`,
          name: String(planName || `${rawNetwork || 'Data'} plan`),
          rawPrice: Number.isFinite(cleanPrice) ? cleanPrice : 0,
          availability: item.availability ?? item.status ?? 'Available',
          source: 'regular',
          meta: {
            ...item,
            provider: 'mysubwallet',
            provider_plan_id: providerPlanId,
            network: rawNetwork || service_id || null,
            provider_network_id: providerNetworkId,
          },
        };
      }),
      raw: result,
    };
  }

  async function getCablePlans({ service_id } = {}) {
    const [
      plansResponse,
      providersResponse,
    ] = await Promise.all([
      get("/cable-plans"),
      get("/cable-providers"),
    ]);

    const plans = listFrom(
      plansResponse,
      ["plan", "plans"]
    );

    const providers = listFrom(
      providersResponse,
      ["provider", "providers"]
    );

    const provider = providers.find((item) =>
      providerMatches(item, service_id, {
        idKeys: ["id", "plan_id", "cable_id"],
        nameKeys: [
          "cable_name",
          "name",
          "provider",
        ],
      })
    );

    const canonicalCableName = key(
      provider?.cable_name ||
        provider?.name ||
        service_id
    );

    if (service_id && !provider) {
      throw new Error(
        `MySubWallet cable provider '${service_id}' was not found in GET /cable-providers.`
      );
    }

    const matchingPlans = service_id
      ? plans.filter((item) => {
          const planCableId =
            item.cable_provider_id ??
            item.cable_id ??
            item.provider_id;

          return (
            (provider?.id !== undefined &&
              key(planCableId) === key(provider.id)) ||
            key(item.cable_name || item.provider) ===
              canonicalCableName
          );
        })
      : plans;

    return {
      product: "cable",
      service_id,
      provider: "mysubwallet",

      plans: matchingPlans.map((item) => ({
        id: item.plan_id ?? item.id,

        name:
          item.plan_name ||
          item.name ||
          "Cable plan",

        price: Number(
          String(
            item.plan_price ??
              item.amount ??
              item.price ??
              "0"
          ).replace(/[^0-9.]/g, "")
        ),

        rawPrice: Number(
          String(
            item.plan_price ??
              item.amount ??
              item.price ??
              "0"
          ).replace(/[^0-9.]/g, "")
        ),

        availability: "Available",
        source: "cable",

        meta: {
          ...item,
          provider: "mysubwallet",
          cable_provider_id: provider?.id,
          cable_plan_id: item.plan_id,
        },
      })),

      raw: {
        plans: plansResponse,
        providers: providersResponse,
      },
    };
  }

  async function getProviders() {
    const [
      networks,
      discos,
      cables,
      betting,
    ] = await Promise.all([
      get("/networks"),
      get("/discos"),
      get("/cable-providers"),
      get("/betting-billers"),
    ]);

    const networkItems = listFrom(
      networks,
      ["network"]
    );

    const discoItems = listFrom(
      discos,
      ["bill"]
    );

    const cableItems = listFrom(
      cables,
      ["provider"]
    );

    const bettingItems = listFrom(
      betting,
      ["data"]
    );

    return {
      status: "success",
      provider: "mysubwallet",

      data: {
        airtime: networkItems.map((x) =>
          text(x.network).toLowerCase()
        ),

        electricity: discoItems.map((x) => ({
          id: x.plan_id,
          name: x.disco_name,
        })),

        cable: cableItems.map((x) => ({
          id: x.id,
          name: x.cable_name,
        })),

        betting: bettingItems.map((x) =>
          text(x.name)
        ),

        epins: [],
      },

      raw: {
        networks,
        discos,
        cables,
        betting,
      },
    };
  }

  async function buyAirtime({
    request_id,
    phone,
    service_id,
    amount,
  }) {
    const recipient = nigeriaPhone(phone);

    return normalizePurchaseResponse(
      await post("/topup", {
        network: networkId(service_id),
        phone: recipient,
        plan_type: "VTU",
        amount: Number(amount),
        "request-id": text(request_id),
        bypass: false,
      })
    );
  }

  async function buyData({
    request_id,
    phone,
    plan,
    service_id,
  }) {
    const recipient = nigeriaPhone(phone);

    const planId =
      plan?.meta?.provider_plan_id ||
      plan?.meta?.plan_id ||
      plan?.purchase_key ||
      plan?.id;

    if (!planId) {
      throw new Error(
        "A valid MySubWallet data plan ID is required."
      );
    }

    const sourceNetwork =
      plan?.meta?.network || service_id;

    return normalizePurchaseResponse(
      await post("/data", {
        network: networkId(sourceNetwork),
        phone: recipient,
        data_plan: Number(planId),
        "request-id": text(request_id),
        bypass: false,
      })
    );
  }

  async function buyCable({
    request_id,
    customer_id,
    service_id,
    variation_id,
    plan,
  }) {
    const provider = plan?.meta?.cable_provider_id
      ? { id: plan.meta.cable_provider_id }
      : await findCableRecord(service_id);

    const planId =
      plan?.meta?.cable_plan_id ||
      plan?.meta?.plan_id ||
      variation_id ||
      plan?.id;

    if (!planId) {
      throw new Error(
        "A valid MySubWallet cable plan ID is required."
      );
    }

    return normalizePurchaseResponse(
      await post("/cable", {
        cable: Number(provider.id),
        cable_plan: Number(planId),
        iuc: text(customer_id),
        bypass: 0,
        "request-id": text(request_id),
      })
    );
  }

  async function verifyCableCustomer({
    customer_id,
    service_id,
  }) {
    const provider = await findCableRecord(service_id);

    return get("/cable/cable-validation", {
      cable: Number(provider.id),
      iuc: text(customer_id),
    });
  }

  async function buyElectricity({
    request_id,
    customer_id,
    service_id,
    variation_id,
    amount,
  }) {
    const disco = await findDiscoRecord(service_id);

    const meterType = text(
      variation_id || "prepaid"
    ).toLowerCase();

    return normalizePurchaseResponse(
      await post("/bill", {
        disco: Number(disco.plan_id ?? disco.id),
        meter_type: meterType,
        meter_number: text(customer_id),
        amount: Number(amount),
        "request-id": text(request_id),
      })
    );
  }

  async function verifyElectricityCustomer({
    customer_id,
    service_id,
    variation_id,
  }) {
    const disco = await findDiscoRecord(service_id);

    return get("/bill/bill-validation", {
      disco: Number(disco.plan_id ?? disco.id),
      meter_number: text(customer_id),
      meter_type: text(
        variation_id || "prepaid"
      ).toLowerCase(),
    });
  }

  async function verifyBettingCustomer({
    customer_id,
    service_id,
  }) {
    const betting = await findBettingRecord(service_id);

    return post("/verifybetting", {
      betting_id: String(
        betting.id ??
          betting.betting_id ??
          betting.biller_id
      ),
      customer_id: text(customer_id),
    });
  }

  async function buyBetting({
    request_id,
    customer_id,
    service_id,
    amount,
  }) {
    const betting = await findBettingRecord(service_id);

    return normalizePurchaseResponse(
      await post("/fund/betting", {
        betting_id: String(
          betting.id ??
            betting.betting_id ??
            betting.biller_id
        ),
        customer_id: text(customer_id),
        amount: Number(amount),
        "request-id": text(request_id),
      })
    );
  }

  async function buyEpins() {
    throw new Error(
      "MySubWallet's documented exam-pin product is not compatible with FUNSUB's existing network recharge/ePIN purchase payload. Keep these services on AICAF."
    );
  }

  async function getBalance() {
    return get("/balance");
  }

  async function requery(reference) {
    const response = await get(
      `/requery/${encodeURIComponent(text(reference))}`
    );

    const transaction =
      response?.data ||
      response?.transaction ||
      response;

    const transactionStatus =
      transaction?.transaction_status ||
      transaction?.status ||
      response?.status;

    return {
      ...response,
      status: text(transactionStatus).toLowerCase(),
      transaction_status: text(
        transactionStatus
      ).toLowerCase(),
      data: transaction,
      provider: "mysubwallet",
    };
  }

  return {
    name: "mysubwallet",

    isConfigured: () => Boolean(apiKey),

    get,
    post,
    getProviders,

    getVariations: async ({
      product,
      service_id,
    } = {}) => {
      if (product === "data") {
        return getDataPlans({ service_id });
      }

      if (product === "cable") {
        return getCablePlans({ service_id });
      }

      throw new Error(
        `MySubWallet does not support variations for '${product}'.`
      );
    },

    getDataPlans,

    getBudgetPlans: async () => ({
      plans: [],
      provider: "mysubwallet",
      unsupported: true,
    }),

    getCablePlans,

    buyAirtime,
    buyData,
    buyCable,

    verifyCableCustomer,

    buyElectricity,
    verifyElectricityCustomer,

    verifyBettingCustomer,
    buyBetting,

    buyEpins,

    getBalance,
    requery,
  };
}

module.exports = {
  createMySubWalletGateway,
  networkId,
};