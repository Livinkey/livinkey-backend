-- 019_rent_payment_ledger.sql
-- Rent payments recorded by an admin (move-in rent, manual entries, corrections, voids).
--
-- You do NOT need to run this by hand: services/rent.payment.service.js applies exactly these
-- changes (idempotently) when the server starts and again before the first rent-payment action.
-- It is kept here as documentation / for DBAs who prefer to run DDL themselves.
-- Run it once with a user that may ALTER tables. Re-running it is NOT harmless for the ADD COLUMN lines
-- (MySQL has no IF NOT EXISTS for columns) - skip lines that already exist.

ALTER TABLE cash_payments
  ADD COLUMN source        VARCHAR(20)  NULL,      -- 'initial_rent' | 'admin_recorded' | NULL (OTP-verified cash)
  ADD COLUMN request_id    VARCHAR(64)  NULL,      -- idempotency key: the same request never records twice
  ADD COLUMN cancelled_at  DATETIME     NULL,      -- set when an admin voids the payment
  ADD COLUMN cancelled_by  INT          NULL,
  ADD COLUMN cancel_reason VARCHAR(500) NULL,
  ADD UNIQUE KEY uq_cash_payments_request_id (request_id);

-- "No payment on record" is stored as NULL / NULL (the tenant app already shows "Payment period not set").
ALTER TABLE tenant_details
  MODIFY COLUMN paid_from DATE NULL,
  MODIFY COLUMN paid_till DATE NULL;

-- Provenance of rows created before these columns existed
UPDATE cash_payments SET source = 'initial_rent'   WHERE source IS NULL AND notes = 'INITIAL-RENT';
UPDATE cash_payments SET source = 'admin_recorded' WHERE source IS NULL AND otp = 'ADMIN';

-- Legacy move-in rent that only exists as a ledger row (transaction_id 'INITIAL-RENT-%') is converted into a
-- proper verified cash payment by the server at start-up (it needs row-by-row logic, so it is not repeated here).
