# One security fee per room

- The room security typed at registration is the security paid. The separate "This tenant's deposit" field is gone.
- Roommates share one amount (`room_deposits`). Returning it on any one checkout closes it for all of them.
- A tenant who joins after it was returned (or after everyone left) pays a new one.
- Upgrade runs automatically at start-up, once. Old values are kept in `deposit_backup`.
- Back up the database before deploying, and deploy backend and frontend together.
