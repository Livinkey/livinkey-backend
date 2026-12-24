# App status accuracy

One definition of app status (`src/services/app.status.service.js`): Active, Signed out, Inactive 30+ days,
Likely uninstalled, Not seen yet. The user list, tenant list, tenant profile, adoption figures and CSV filter use it.

Fixed: logout on a phone without a push token signed out every phone; automatic sign-outs were never recorded;
"Last active" froze for older builds; one person could be counted on two versions; times could shift if the
database and server used different time zones.

New: `tenant_app_installs` table and `tenant_devices.install_id` column (created at server start),
`POST /api/app/session-ended`.

Deploy order: 1) backend, 2) admin frontend, 3) new app build. Older app builds keep working.
Install ids, per-phone records and automatic sign-out reporting apply once a phone has the new build.
