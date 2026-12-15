/** Only a Developer may pass. Must run after authMiddleware (which sets req.admin.isDeveloper from the database role). */
module.exports = (req, res, next) => {
    if (req.admin && req.admin.isDeveloper === true) return next();
    return res.status(403).json({ success: false, code: "DEVELOPER_ONLY", message: "This area is for the developer only." });
};
