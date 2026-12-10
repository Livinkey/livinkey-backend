# Checkout approval flow (Dec 2026)

**Flow:** tenant requests (leaving date >= 1 month ahead) -> admin approves / rejects (reason required) ->
only the tenant checks out in the app (on/after the approved leaving date, no dues) -> security deposit handed
back in cash and recorded by an admin.

## Database (automatic at server start, or `npm run migrate`)
- New table `checkout_requests` (one ledger row per departure; keeps a snapshot so history survives a permanent delete).
- New permission module `checkouts` (off by default for non-super admins) - grant it in Admins.
- `tenant_notifications.type` widened: `checkout_approved`, `checkout_rejected`.
- Tenants already checked out are back-filled into the ledger as completed (deposit status unknown -> not tracked).

## API
Tenant (app): `GET /api/tenants/checkout/status`, `POST .../checkout/request`, `POST .../checkout/cancel`, `POST /api/tenants/checkout` (complete).
Admin: `GET /api/checkouts`, `/stats`, `/:id`; `POST /:id/approve`, `/:id/reject`, `/:id/refund`.
`POST /api/tenants/:id/checkout` is now super-admin only ("override") and writes to the same ledger.
Older app builds can no longer skip approval: the old direct checkout call is refused with a clear message.

## Admin console
- New **Checkouts** page: pipeline map, 12-month trend, next departures, full ledger, per-tenant journey, approve/reject/return-deposit.
- **Tenant archive** now lists only archived (non-checkout) tenants. Checked-out tenants live in Checkouts (restore / delete there).
