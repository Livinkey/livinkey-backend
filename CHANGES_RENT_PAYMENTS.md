# Rent payments: editing a tenant no longer touches money

## The problem that was fixed
Saving **Edit Tenant** always re-ran the "initial rent" sync, so:

1. A name / e-FRRO / arrival-date edit silently rewrote the tenant's first payment (resetting fines and the verifier).
2. Changing *paid from / paid till* **overwrote** the old payment instead of adding a new one (history and receipts lost).
3. For tenants without the `INITIAL-RENT` marker, an edit could create a brand-new bill + cash payment (duplicate rent).
4. If later payments had moved `paid_till` forward, the edit form re-submitted that newer period and rewrote the *first* bill with it.

## How it works now
| Action | What happens |
|---|---|
| Add tenant | "Rent was collected at move-in" (ticked by default) records **one** move-in payment. Unticked = **no** payment, no fake paid period. |
| Edit tenant (profile) | Never creates or changes a bill / payment / paid period. Old clients that still send `paid_from/paid_till` are ignored. |
| Edit tenant + "Also record a new rent payment now" | Profile + exactly one NEW payment, in **one transaction** (all or nothing). |
| Tenant action menu → **Rent payments** | History, paid period, duplicate warnings, **Record payment**, **Correct**, **Void**. |

* **Record** = append-only: new bill + verified cash payment + ledger row. Never edits existing rows.
* **Correct** = audited in-place fix of an admin-recorded payment (reason required, before/after saved in `bill_audit_logs`).
* **Void** = audited reversal (reason required): the cash record is kept as `cancelled`, the ledger row is removed (revenue, dashboards, receipts and the tenant app all drop it), the bill is soft-deleted, and the paid period falls back to the remaining payments (or "no payment on record").
* OTP-verified cash, payment proofs and gateway payments are **not** touched by any of this (still managed in Bills).
* `tenant_details.paid_from / paid_till` (what the tenant app reads) is derived from the payment ledger, never typed in.

Safety nets: idempotency key per submit (double-click / retry / timeout never records twice), per-tenant row lock (two admins cannot interleave), overlap detection (HTTP 409 `PERIOD_OVERLAP`, confirm to override), sanity limits (amount, ≤ 12 months per payment, dates), archived tenants are read-only, permissions (`tenants.edit` to record/correct, plus `bills.delete` to void).

## API (all under `/api/tenants/:id`)
* `GET  /rent-payments` – history, paid window, coverage, warnings, suggested next period
* `POST /rent-payments` – record (`amount, paid_from, paid_till, received_on?, notes?, request_id?, allow_overlap?, notify_tenant?`)
* `PUT  /rent-payments/:paymentId` – correct (same fields + `reason`)
* `DELETE /rent-payments/:paymentId` – void (`{ reason }`)
* `PUT  /:id` – unchanged, plus optional `new_payment` (JSON). `POST /` – plus optional `rent_collected=false`.

## Database
Applied automatically at start-up (see `src/migrations/019_rent_payment_ledger.sql`): new `cash_payments` columns (`source, request_id, cancelled_*`), `tenant_details.paid_from/paid_till` become nullable, old `INITIAL-RENT` ledger-only rows are converted to proper cash payments. No data is deleted or changed in amount.

## After deploying: look for old duplicates
Open **Rent payments** for each tenant. Any two payments with overlapping periods are flagged "Possible duplicate"; use **Void** (with a reason) on the wrong one. Tenants whose stored *paid till* has no payment record behind it are flagged too - record the payment to complete the history.

## Mobile app
No app change and no API change for the tenant app: it reads the same fields as before (a tenant with no payment simply shows "Payment period not set").
