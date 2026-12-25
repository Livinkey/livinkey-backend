/**
 * Secure, HttpOnly copy of the admin sign-in. It lets the panel restore a session
 * when the browser has cleared website storage. It lasts exactly as long as the
 * token itself (JWT_EXPIRES_IN) and is read ONLY by /api/auth/restore.
 */
const jwt = require("jsonwebtoken");

const NAME = "lk_admin_session";
const base = () => ({
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth"
});

const setSessionCookie = (res, token) => {
    const exp = jwt.decode(token)?.exp;
    if (exp) res.cookie(NAME, token, { ...base(), expires: new Date(exp * 1000) });
};

const clearSessionCookie = (res) => res.clearCookie(NAME, base());

module.exports = { NAME, setSessionCookie, clearSessionCookie };
