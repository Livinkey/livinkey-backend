# Messaging fix – credentials not reaching international tenants

## What happened
* Bigtos replies "Messages Sent Successfully" the moment it QUEUES a message. For a number that is not on
  WhatsApp it then fails (dashboard: "The number does not exist on whatsapp"). Our server only saw the first reply.
* The code sent ONE message to the first number and used e-mail only as a "fallback" – which therefore never ran.
  The comment in password.reset.service.js said an e-mail copy was sent too, but that copy had been removed.
* The History-API verifier, meant to catch this, did not recognise Bigtos' wording ("does not exist on whatsapp"),
  could not always match the row (Bigtos time zone), and when unsure it did nothing (MESSAGING_UNVERIFIED_ACTION=none).

## Changes
1. messaging.service.js – new setting MESSAGING_CREDENTIALS_MODE. `fallback` (default): credentials go to ONE channel;
   the other number / e-mail are used only when the History check proves failure (or, if it cannot confirm,
   per MESSAGING_UNVERIFIED_ACTION). `everywhere`: every number + e-mail at once.
2. bigtos.client.js – NOT_ON_WHATSAPP now recognises "does not exist on whatsapp".
3. bigtos.history.js – looks in every column for the failure reason; tolerates a time-zone mismatch when matching.
4. delivery.verifier.js – default MESSAGING_UNVERIFIED_ACTION is now `email_critical` (OTP/credentials that cannot be
   confirmed are e-mailed); logs a warning when History cannot confirm a message.
5. tenant.controller.js – reset-password message no longer implies WhatsApp delivery was confirmed.

## On your live server
Set `MESSAGING_UNVERIFIED_ACTION=email_critical` (or delete the line). Nothing else in .env changes.
Reminder: the tenant's second number needs its country code (e.g. +265 …); a bare 10-digit number is skipped.
