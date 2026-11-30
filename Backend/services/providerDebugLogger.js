"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const crypto = require("node:crypto");

const requestContext = new AsyncLocalStorage();

function redactText(value, maxLength = 240) {
  let text = String(value ?? "");
  text = text
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [REDACTED]")
    .replace(/\bToken\s+[^\s,;]+/gi, "Token [REDACTED]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\b\d{10,}\b/g, "[REDACTED_NUMBER]")
    .replace(/(api[_ -]?key|secret|password|authorization|token|pin)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]");
  return text.slice(0, maxLength);
}

function summarizePayload(payload) {
  if (Array.isArray(payload)) {
    return {
      type: "array",
      count: payload.length,
      firstItemKeys: payload[0] && typeof payload[0] === "object"
        ? Object.keys(payload[0]).slice(0, 20)
        : [],
    };
  }

  if (!payload || typeof payload !== "object") {
    return { type: payload === null ? "null" : typeof payload };
  }

  const arrayCounts = {};
  for (const [key, value] of Object.entries(payload)) {
    if (Array.isArray(value)) arrayCounts[key] = value.length;
  }

  return {
    type: "object",
    keys: Object.keys(payload).slice(0, 30),
    arrayCounts,
    nestedDataType: payload.data === null ? "null" : Array.isArray(payload.data)
      ? "array"
      : typeof payload.data,
  };
}

function errorDetails(error) {
  const body = error?.response?.data;
  const providerError = body?.error;
  const providerCode = providerError?.code ?? body?.code ?? body?.error_code ?? body?.response_code ?? null;
  const providerMessage = providerError?.message ?? body?.message ?? body?.response_description ?? null;

  return {
    errorName: redactText(error?.name || "Error", 80),
    errorCode: redactText(error?.code || "", 100) || null,
    upstreamStatus: Number(error?.response?.status || 0) || null,
    upstreamCode: providerCode == null ? null : redactText(providerCode, 100),
    upstreamMessage: providerMessage == null
      ? redactText(error?.message || "Request failed", 240)
      : redactText(providerMessage, 240),
    failureLayer: error?.isAxiosError && error?.response
      ? "provider_http"
      : error?.response
        ? "provider_adapter_or_response"
        : "backend_or_network",
  };
}

function createProviderDebugLogger({ enabled } = {}) {
  const active = enabled === undefined
    ? String(process.env.PROVIDER_DEBUG || "true").toLowerCase() !== "false"
    : Boolean(enabled);

  function log(event, details = {}) {
    if (!active) return;

    const context = requestContext.getStore() || {};
    const record = {
      timestamp: new Date().toISOString(),
      level: "debug",
      scope: "provider",
      event: String(event || "unknown"),
      requestId: context.requestId || null,
      ...details,
    };

    // Only pass intentionally selected metadata to this logger. Never pass request
    // bodies, headers, tokens, PINs, customer identifiers or provider credentials.
    console.log(`[FUNSUB_PROVIDER_DEBUG] ${JSON.stringify(record)}`);
  }

  function logError(event, error, details = {}) {
    log(event, { ...details, ...errorDetails(error) });
  }

  function requestMiddleware(req, res, next) {
    const path = String(req.path || "");
    const relevant =
      path.startsWith("/api/services/") ||
      path.startsWith("/api/admin/vtu/providers");

    if (!relevant) return next();

    const requestId = crypto.randomUUID();
    const startedAt = Date.now();
    const authHeader = String(req.headers.authorization || "");
    const authScheme = authHeader.includes(" ") ? authHeader.split(" ")[0] : (authHeader ? "unknown" : "none");

    res.setHeader("X-FUNSUB-Request-ID", requestId);

    return requestContext.run({ requestId }, () => {
      log("http.request.received", {
        method: String(req.method || "GET").toUpperCase(),
        path,
        authScheme,
        authHeaderPresent: Boolean(authHeader),
        queryParameterNames: Object.keys(req.query || {}).slice(0, 20),
      });

      res.on("finish", () => {
        log("http.request.completed", {
          method: String(req.method || "GET").toUpperCase(),
          path,
          httpStatus: res.statusCode,
          durationMs: Date.now() - startedAt,
        });
      });

      return next();
    });
  }

  return {
    enabled: active,
    log,
    logError,
    requestMiddleware,
    summarizePayload,
  };
}

module.exports = {
  createProviderDebugLogger,
  summarizePayload,
  errorDetails,
  redactText,
};
