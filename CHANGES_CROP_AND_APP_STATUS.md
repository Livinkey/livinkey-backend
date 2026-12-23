# Document cropping + app install status

## Deploy
1. Deploy the backend first. New columns on `tenant_documents` and the `tenant_app_seen` table are
   created automatically at start-up (no manual SQL). No new npm packages.
2. Then deploy the frontend and hard-refresh the admin panel.
3. No app release needed.

## Cropping (Documents page)
- Crop button on each document and in the preview. Needs `documents.edit` (super admins always have it).
- Rectangle crop, 4-corner straightening, rotate, auto-detect, restore original.
- Non-destructive: the upload is kept; re-cropping always starts from it.
- Auto-crop runs after a tenant uploads a JPG/PNG/WebP ID-type document. It skips passport photo,
  signature, vehicle photo and agreement, and leaves the picture alone when edges are unclear
  (e.g. a white card on a white sheet). Turn off with `AUTO_CROP_DOCUMENTS=false`.
- Multi-page PDFs cannot be cropped. A cropped single-page PDF becomes a JPG.
- Documents uploaded before this update are not auto-cropped; open Crop on them.

## App status
- Installed / last opened now also come from signed-in requests made by the app.
- iPhone vs Android and the app version still need a push registration; otherwise they show
  "not reported".
- Without a registration an uninstall cannot be detected: check "last opened".
- Fixed: the 6-hourly install check could move "last opened" forward, and an invalid push message
  could mark phones as uninstalled.
