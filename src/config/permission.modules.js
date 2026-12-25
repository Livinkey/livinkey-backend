// Every module an admin can be given access to. The keys match the Roles screen
// (frontend/assets/js/pages/admins.js) and the permission() checks in the routes: add new ones here.
module.exports = [
    "tenants", "guests", "bills", "pgs", "maintenance", "documents", "expenses", "feedbacks",
    "activity_logs", "conversations", "receipts", "stories", "checkouts", "archive", "ads", "about_livinkey"
];
