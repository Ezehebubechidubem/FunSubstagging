const express = require("express");
const router = express.Router();

const {
  EPIN_LOAD_CODE,
  EPIN_CHECK_CODE,
  normalizeEpinTransaction,
} = require("../helpers/epinHelpers");

module.exports = function createEpinRoutes({ pool, requireAuth, respondOk, respondError }) {
  router.get("/history", requireAuth, async (req, res) => {
    try {
      const userId = req.user?.id || req.user?.userId;
      if (!userId) return respondError(res, 401, "Unauthorized");

      const limitRaw = Number(req.query.limit || 200);
      const limit = Math.max(1, Math.min(500, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 200));

      const result = await pool.query(
        `SELECT id, user_id, type, category, amount, currency, status, reference, description, meta, created_at, updated_at
         FROM transactions
         WHERE user_id = $1
           AND LOWER(COALESCE(category, '')) IN ('recharge_pin', 'epin', 'data_pin', 'exam_pin')
         ORDER BY created_at DESC
         LIMIT $2`,
        [userId, limit]
      );

      const transactions = result.rows
        .map(normalizeEpinTransaction)
        .filter((tx) => Array.isArray(tx.pins) && tx.pins.length > 0);

      return respondOk(
        res,
        {
          transactions,
          loadPinCode: EPIN_LOAD_CODE,
          checkBalanceCode: EPIN_CHECK_CODE,
        },
        "ePIN history loaded"
      );
    } catch (err) {
      console.error("EPIN HISTORY ERROR:", err);
      return respondError(res, 500, "Unable to load ePIN history");
    }
  });

  router.get("/history/:requestId", requireAuth, async (req, res) => {
    try {
      const userId = req.user?.id || req.user?.userId;
      const requestId = String(req.params.requestId || "").trim();

      if (!userId) return respondError(res, 401, "Unauthorized");
      if (!requestId) return respondError(res, 400, "requestId is required");

      const result = await pool.query(
        `SELECT id, user_id, type, category, amount, currency, status, reference, description, meta, created_at, updated_at
         FROM transactions
         WHERE user_id = $1
           AND (reference = $2 OR id = $2)
         ORDER BY created_at DESC
         LIMIT 1`,
        [userId, requestId]
      );

      if (!result.rows.length) {
        return respondError(res, 404, "ePIN batch not found");
      }

      const transaction = normalizeEpinTransaction(result.rows[0]);

      return respondOk(
        res,
        {
          transaction,
          loadPinCode: EPIN_LOAD_CODE,
          checkBalanceCode: EPIN_CHECK_CODE,
        },
        "ePIN batch loaded"
      );
    } catch (err) {
      console.error("EPIN HISTORY SINGLE ERROR:", err);
      return respondError(res, 500, "Unable to load ePIN batch");
    }
  });

  return router;
};