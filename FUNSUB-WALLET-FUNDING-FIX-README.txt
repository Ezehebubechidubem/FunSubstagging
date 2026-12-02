FUNSUB WALLET FUNDING FIX

Patch files are relative to the repository root. Extract them at the repository root and allow them to overwrite existing files:
- Backend/server.js
- Backend/.env.example
- Backend/services/walletFunding.js (new)
- Backend/tests/walletFunding.test.js (new)
- onlinefund.html
- fund.html

RENDER CONFIGURATION
The fee percentage stays outside the frontend and is read by the backend from FLW_WALLET_FEE_PERCENT in Render. Use a numeric value without the percent sign. Keep your current value when uploading this ZIP; to change it later, update this variable and restart/redeploy Render.

Important: this setting controls the amount FUNSUB expects. It does not change Flutterwave's own fee schedule. The backend checks that the virtual account amount returned by Flutterwave and the final charged_amount match the Render-calculated total. If they do not match, the server refuses to create/credit the funding intent rather than showing the customer an incorrect total. This is especially important when changing the rate.

FLUTTERWAVE WEBHOOK
Configure this webhook URL in Flutterwave:
https://funsub2.onrender.com/api/webhooks/flutterwave
The FLW_WEBHOOK_HASH value in Render must match the secret hash configured for the webhook in Flutterwave, if a secret hash is set. Enable charge.completed notifications and webhook retries.

FUNDING VALIDATION
The server verifies each webhook transaction directly with Flutterwave and requires the reference, successful status, NGN currency, wallet amount, and charged amount to match the saved funding intent exactly. The wallet receives only the requested wallet amount. An underpayment or overpayment is not credited. Duplicate webhook deliveries cannot credit the wallet twice.

AUTOMATIC FRONTEND UPDATE
The funding page checks the server status immediately and every 3 seconds. It also checks when the browser returns from the banking app. Once the backend confirms payment, it redirects to the dashboard, which reloads the wallet balance. No manual page refresh is required.
