'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildWalletFundingQuote,
  validateFlutterwaveFundingTransaction
} = require('../services/walletFunding');

test('funding quote uses the supplied environment fee rate', () => {
  assert.deepEqual(buildWalletFundingQuote(100, 2), {
    requestedAmount: 100,
    feePercent: 2,
    feeAmount: 2,
    payableAmount: 102
  });
  assert.deepEqual(buildWalletFundingQuote(100, 5), {
    requestedAmount: 100,
    feePercent: 5,
    feeAmount: 5,
    payableAmount: 105
  });
});

test('funding quote rounds monetary amounts to two decimal places', () => {
  assert.deepEqual(buildWalletFundingQuote(150, 2.5), {
    requestedAmount: 150,
    feePercent: 2.5,
    feeAmount: 3.75,
    payableAmount: 153.75
  });
});

test('funding quote rejects invalid amounts and fee rates', () => {
  assert.throws(() => buildWalletFundingQuote(99, 2), /Minimum funding amount/);
  assert.throws(() => buildWalletFundingQuote(100, -1), /between 0 and 100/);
  assert.throws(() => buildWalletFundingQuote(100, 101), /between 0 and 100/);
});

test('Flutterwave funding verification accepts exact base and charged amounts', () => {
  const quote = buildWalletFundingQuote(100, 2);
  const result = validateFlutterwaveFundingTransaction({
    tx_ref: 'fund-ref-1',
    status: 'successful',
    currency: 'NGN',
    amount: 100,
    charged_amount: 102
  }, 'fund-ref-1', quote);

  assert.deepEqual(result, { ok: true, amount: 100, chargedAmount: 102 });
});

test('Flutterwave funding verification rejects a payment that only covers the wallet amount', () => {
  const quote = buildWalletFundingQuote(100, 2);
  const result = validateFlutterwaveFundingTransaction({
    tx_ref: 'fund-ref-1',
    status: 'successful',
    currency: 'NGN',
    amount: 100,
    charged_amount: 100
  }, 'fund-ref-1', quote);

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'Payment charge amount mismatch');
});

test('Flutterwave funding verification rejects overpayments, wrong references, currencies and statuses', () => {
  const quote = buildWalletFundingQuote(100, 2);
  const base = {
    tx_ref: 'fund-ref-1', status: 'successful', currency: 'NGN', amount: 100, charged_amount: 102
  };

  assert.equal(validateFlutterwaveFundingTransaction({ ...base, charged_amount: 103 }, 'fund-ref-1', quote).ok, false);
  assert.equal(validateFlutterwaveFundingTransaction(base, 'different-ref', quote).ok, false);
  assert.equal(validateFlutterwaveFundingTransaction({ ...base, currency: 'USD' }, 'fund-ref-1', quote).ok, false);
  assert.equal(validateFlutterwaveFundingTransaction({ ...base, status: 'pending' }, 'fund-ref-1', quote).ok, false);
});
