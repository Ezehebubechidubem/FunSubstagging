# FUNSUB provider switching and catalogue diagnostics

The backend writes structured diagnostics to Render logs with the prefix:

`[FUNSUB_PROVIDER_DEBUG]`

`PROVIDER_DEBUG` defaults to `true`. Set it to `false` in Render only when the diagnostics are no longer needed. Restart/redeploy after changing environment variables.

## What is logged

- Startup configuration state for AICAF and MySubWallet, without API keys.
- Admin provider-switch request and successful/failed database update.
- The active provider read from `vtu_provider_settings` for each service operation.
- Provider operation name, upstream HTTP method and endpoint path.
- HTTP status, duration, safe provider error code/message, response structure and plan/option counts.
- The final FUNSUB HTTP status and a generated request ID.

The logger does **not** write API keys, authorization values, JWTs, admin/customer PINs, full request bodies, phone numbers, meter/smartcard/account numbers, or full provider response payloads.

## How to identify the source of an HTTP 403

1. Find the browser's `Reference: <request-id>` value or the `X-FUNSUB-Request-ID` response header. Search Render logs for that value.
2. If the log shows `http.request.received` and then `http.request.completed` with status `403`, but there is no `catalogue.request.started` or `provider.operation.started`, FUNSUB rejected the request before the provider call (for example, user authentication/role/account restriction).
3. If the trace shows `provider.http.request` for `provider: iacafe`, followed by `provider.http.failure` with `upstreamStatus: 403`, AICAF returned the 403. Check the logged endpoint path, configured flag and `aicafAuthScheme`; do not expose or paste the API key.
4. If `provider.operation.succeeded` appears but `catalogue.plans.normalized` reports zero plans, the provider answered but its response did not produce usable plan rows, or its plans were filtered by availability. Compare `responseSummary`, `planCount` and `returnedPlanCount`.
5. If the admin switch shows `provider.selection.changed`, then the database update succeeded. The next `provider.selection.read` confirms which provider the customer route actually selected.

The trace ID is returned in `X-FUNSUB-Request-ID`. The data page also includes it in the displayed fetch error and browser console so that the request can be matched to Render logs.

## Important deployment check

The frontend must call the same Render backend where this updated code is deployed. The GitHub Actions variable `FUNSUB_BACKEND_URL` controls the generated `api-config.js` in the documented GitHub Pages deployment. Confirm it points to the exact Render service being updated.

## AICAF data is Budget Data only

FUNSUB must use IA-Café's dedicated Budget Data API for every AICAF data operation:

- Catalogue: `GET /budget-data/plans?network_id=...`
- Purchase: `POST /budget-data` with `request_id`, `phone`, `data_plan`, and
  `network_id` (optional in IA-Café's contract, but FUNSUB sends it).

The supported IA-Café network IDs are MTN `1`, Glo `2`, 9mobile `3`, and Airtel
`4`. The `data_plan` sent to purchase is the provider's `data_plan` value from
the catalogue, not a regular VTU `variation_id`.

The AICAF adapter deliberately rejects data requests through `/variations`, and
its data purchase adapter always uses `/budget-data`; it does not call or fall
back to regular `/data`. Render should therefore show `getBudgetPlans`,
`/budget-data/plans`, and (for a purchase) `/budget-data` for AICAF data.

MySubWallet remains separate: its data catalogue continues through its own
`/data-plan` adapter and purchases continue through its own `/data` contract.
