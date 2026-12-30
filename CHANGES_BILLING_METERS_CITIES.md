# Bills with/without rent, meter reading history, PG cities, rent/security 0 or 1

## Deploy
1. Deploy `backend` and `frontend`, then restart the backend. New columns are added automatically:
   `pgs.city`, `bills.rent_included`, `bills.rent_note`, `bill_group_members.rent_included`.
   No existing PG data is filled in or changed.
2. Build and release the app after the backend is live.
3. Set each PG's city in PG Management (the city filters stay hidden until at least one PG has a city).

## Rules
- A month's rent counts as paid when the paid periods cover the whole month or its 15th day.
  A tenant already billed rent for that month is also left unticked.
- "Latest 4 readings" = the last 4 bills that have meter data. Older meter PHOTOS are deleted from
  cloud storage when the next bill is created, only for paid bills. Numbers and bills are kept.
  Deleted photos cannot be restored, and links to them in old e-mails stop working.

## Public website (not part of this package)
- `GET /api/public/pgs/cities` -> `{ data: [{ city, pg_count }] }`
- `GET /api/public/pgs?city=Delhi` filters; every PG also has a `city` field.
