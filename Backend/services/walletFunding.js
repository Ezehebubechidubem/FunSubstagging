'use strict';

function toMinorUnits(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  return Math.round((amount + Number.EPSILON) * 100);
}

function fromMinorUnits(value) {
  return Number((value / 100).toFixed(2));
}

function buildWalletFundingQuote(requestedAmount, feePercent, minimumAmount = 100) {
  const requestedMinor = toMinorUnits(requestedAmount);
  const rate = Number(feePercent);
  const minimumMinor = toMinorUnits(minimumAmount);

  if (requestedMinor === null || requestedMinor < minimumMinor) {
    throw new Error(`Minimum funding amount is ${minimumAmount}`);
  }
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new Error('FLW_WALLET_FEE_PERCENT must be a number between 0 and 100');
  }

  const feeMinor = Math.round(requestedMinor * rate / 100);
  const payableMinor = requestedMinor + feeMinor;

  return {
    requestedAmount: fromMinorUnits(requestedMinor),
    feePercent: Number(rate.toFixed(2)),
    feeAmount: fromMinorUnits(feeMinor),
    payableAmount: fromMinorUnits(payableMinor)
  };
}

function validateFlutterwaveFundingTransaction(transaction, expectedReference, quote) {
  const tx = transaction && typeof transaction === 'object' ? transaction : {};
  const txReference = String(tx.tx_ref || tx.reference || '').trim();
  if (!txReference || txReference !== String(expectedReference || '').trim()) {
    return { ok: false, reason: 'Transaction reference mismatch' };
  }

  const status = String(tx.status || tx.tx_status || '').trim().toLowerCase();
  if (!['successful', 'success', 'completed', 'complete', 'paid', 'ok'].includes(status)) {
    return { ok: false, reason: `Payment status is ${status || 'unknown'}` };
  }

  const currency = String(tx.currency || '').trim().toUpperCase();
  if (currency !== 'NGN') {
    return { ok: false, reason: 'Payment currency mismatch' };
  }

  const principalMinor = toMinorUnits(tx.amount);
  const chargedMinor = toMinorUnits(
    tx.charged_amount ?? tx.amount_charged ?? tx.amount
  );
  const expectedPrincipalMinor = toMinorUnits(quote.requestedAmount);
  const expectedChargedMinor = toMinorUnits(quote.payableAmount);

  if (principalMinor === null || principalMinor !== expectedPrincipalMinor) {
    return {
      ok: false,
      reason: 'Wallet funding amount mismatch',
      actualAmount: principalMinor === null ? null : fromMinorUnits(principalMinor),
      expectedAmount: quote.requestedAmount
    };
  }

  if (chargedMinor === null || chargedMinor !== expectedChargedMinor) {
    return {
      ok: false,
      reason: 'Payment charge amount mismatch',
      actualChargedAmount: chargedMinor === null ? null : fromMinorUnits(chargedMinor),
      expectedChargedAmount: quote.payableAmount
    };
  }

  return {
    ok: true,
    amount: fromMinorUnits(principalMinor),
    chargedAmount: fromMinorUnits(chargedMinor)
  };
}

module.exports = {
  buildWalletFundingQuote,
  validateFlutterwaveFundingTransaction
};
