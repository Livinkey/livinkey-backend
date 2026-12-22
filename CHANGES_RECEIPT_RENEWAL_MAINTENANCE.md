# Changes (22 Dec 2026)

## E-FRRO re-upload, only after expiry
- A tenant can upload a new e-FRRO only once E-FRRO TILL has passed (the TILL day itself still counts as valid). No 30-day early window.
- The expired file stays on record. The tenant's own document list shows e-FRRO as "to be uploaded" again, with `expired`, `can_reupload`, `expired_on`.
- No app release needed: the expired file is left out of the tenant's `uploaded_documents`, so the current app shows the card as Missing with upload. The office still sees it.
- While the office is still confirming the dates of an approved e-FRRO, re-upload stays closed.

## One payment receipt
- Admin View/Download now produce the same PDF as the tenant app (`services/payment.receipt.render.js`).

## Maintenance screen
- `frontend/assets/js/maint-scene.js`: animated crew, countdown, progress, tap-to-talk, cheer, pause.
- Developer console > Maintenance > "Preview screen".
- Fixed: starting maintenance signed admins out and left them on the login page.
- Login page shows the screen too, with a "Developer sign in" button.

## Deploy
Deploy backend and frontend together. No new packages, no migration.
