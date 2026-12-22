# Update 22 Dec 2026 - automatic e-FRRO dates, Tenant Archive split

## e-FRRO dates are read on approval
- Approving an e-FRRO reads FROM / TILL from the file (PDF text, or OCR for scans and photos) on your own server
  and writes them to the tenant. Expiring / Expired status and reminders follow from those columns as before.
- Admins are asked to type them only when the read is not safe: not an e-FRRO, name does not match, only visa /
  passport dates, two different validity periods, unclear scan, HEIC photo, or a TILL earlier than the one on record.
- Documents page: status on every e-FRRO, "Enter dates" pop-up, "e-FRRO dates needed" filter, and "Read dates" for
  e-FRROs approved before this update.
- Tenant edit form: automatically read dates are locked; "Correct manually" unlocks them.
- New: PUT /api/documents/admin/:id/efrro-dates, POST /api/documents/admin/:id/efrro-rescan.

## Tenant Archive
- All / Tenants / Guests tabs, type labels, separate totals that match the list.
- Fixed: the detail pop-up showed placeholder e-mail / phone and blank archive date.
- Fixed: the Guests totals counted archived guests; "Delete guest" now says it archives.

## Deploying
1. Backend: `npm install` (new: pdfjs-dist, tesseract.js, @napi-rs/canvas, @tesseract.js-data/eng), then restart.
   Database columns are added automatically at start-up (same as migrations/020_efrro_auto_dates.sql).
2. Upload the frontend.
3. `https://api.livinkey.com/` should show build `2026-12-22-efrro-auto-dates`.
- Reading a scan or photo needs roughly 400-650 MB of memory for a few seconds, one document at a time, in a
  separate process. On a 512 MB instance it may fail; the document then falls back to manual entry.
