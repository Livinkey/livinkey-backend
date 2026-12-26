# Shared-room rent payments + message channels

## Rent payments (Tenants > Rent payments > Record payment)
Shown only when the room has 2 or more active tenants:
- **This tenant only** (default): same as before.
- **Split by roommate**: one separate payment per ticked roommate, each with its own amount. All saved together or none.
- **Whole room**: one shared payment (rent counted once, pre-filled with the highest rent in the room, as in Bills). Every roommate sees it, all paid periods move together, and correct / void apply to all of them.

Overlaps are checked for every person covered, and recording now warns if an unpaid rent bill exists for those dates.

## Bills > Send message
- **App + WhatsApp** (default), **App only**, **WhatsApp only** (email if WhatsApp fails; the configured SMS step, if any, is unchanged).
- Shared room bills now send to every roommate (previously only one).
- API: `POST /api/bills/:id/send-message` accepts `channel=both|app|external` (omitted = external).

No new database tables or columns. Deploy the backend and frontend together.
