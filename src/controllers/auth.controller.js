const attemptGuard = require("../utils/attempt.guard");
const { validatePassword } = require("../utils/password.policy");
const ActivityService = require("../services/activity.log.service");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const db = require("../config/db");
const Admin = require("../models/admin.model");
const ApiResponse = require("../utils/ApiResponse");
const { generateAndSendOTP, compareOTP } = require("../services/otp.service");
const { generateToken } = require("../services/token.service");
const { NAME: SESSION_COOKIE, setSessionCookie, clearSessionCookie } = require("../utils/session.cookie");
const { verifyRequestToken, assertAccountActive } = require("../utils/auth.core");
const { isAdminRole } = require("../utils/roles");

exports.login = async (req, res) => {
    try {
        const { email, password } = req.body;
        if (attemptGuard.guard(res, "admin-login", email, { max: 8 })) return;

        if (!email || !password) {
            return res.status(400).json(
                new ApiResponse(false, "Email and password are required.")
            );
        }

        const admin = await Admin.findByEmail(email);

        if (!admin) {
            return res.status(401).json(
                new ApiResponse(false, "Invalid email or password.")
            );
        }

        if (!admin.is_active) {
            return res.status(403).json(
                new ApiResponse(false, "Account is disabled.")
            );
        }

        const matched = await bcrypt.compare(password, admin.password);

        if (!matched) {
            return res.status(401).json(
                new ApiResponse(false, "Invalid email or password.")
            );
        }

        // Check if admin must change password
        if (admin.must_change_password === 1) {
            // Generate token with must_change_password flag
            const token = generateToken({
                id: admin.id,
                role: admin.role,
                email: admin.email,
                must_change_password: true
            });

            // FIX: Fetch full admin record (with permissions) instead of
            // returning the raw row from findByEmail, which has no
            // permissions attached at all.
            const fullAdmin = await Admin.getAdminById(admin.id);

            return res.json({
                success: true,
                message: "Please change your password before continuing.",
                must_change_password: true,
                token,
                user: fullAdmin
            });
        }

        const { otp, hashedOTP, expiry, delivery } = await generateAndSendOTP(admin, "Login");

        await Admin.updateOTP(admin.id, hashedOTP, expiry);

        return res.json(
            new ApiResponse(true, "OTP sent successfully.", delivery)
        );

    } catch (error) {
        if (error.status === 429) {
            return res.status(429).json(
                new ApiResponse(false, error.message)
            );
        }
        return res.status(500).json(
            new ApiResponse(false, "Internal server error.")
        );
    }
};

exports.verifyOTP = async (req, res) => {
    try {
        const { email, otp } = req.body;
        if (attemptGuard.guard(res, "admin-otp", email, { max: 5, onLock: attemptGuard.clearOtpFor("admins", email) })) return;

        const admin = await Admin.findByEmail(email);

        if (!admin) {
            return res.status(400).json(new ApiResponse(false, "Invalid or expired code. Please request a new one."));
        }

        if (!admin.otp) {
            return res.status(400).json(
                new ApiResponse(false, "OTP not found.")
            );
        }

        if (new Date() > new Date(admin.otp_expiry)) {
            return res.status(400).json(
                new ApiResponse(false, "OTP expired.")
            );
        }

        const valid = await compareOTP(otp, admin.otp);

        if (!valid) {
            return res.status(400).json(
                new ApiResponse(false, "Invalid OTP.")
            );
        }

        await Admin.clearOTP(admin.id);

        // Remember the PREVIOUS sign-in so the console can show "last sign-in"
        // before it is overwritten by this one.
        const previousLogin = {
            at: admin.last_login_at || null,
            ip: admin.last_login_ip || null,
            device: admin.last_login_device || null
        };
        const fwd = req.headers["x-forwarded-for"];
        const clientIp = (fwd ? fwd.split(",")[0].trim() : req.ip || "").replace("::ffff:", "");
        await Admin.recordLogin(admin.id, clientIp, req.get("user-agent"));

        await ActivityService.log(req, {
            actorType: "admin", actorName: admin.name,
            actorPosition: ActivityService.roleLabel(admin.role),
            action: "login", module: "auth", performedByAdminId: admin.id,
            metadata: { result: "success" }
        });

        const token = generateToken(admin);
        setSessionCookie(res, token);

        // FIX: The `admin` object here comes from Admin.findByEmail(), a
        // plain `SELECT * FROM admins` with no join to admin_permissions.
        // That means every login was handing the frontend an empty
        // permissions object, regardless of what the super admin had
        // actually configured on the Admins Management page. Fetch the
        // full record (name/email/phone/permissions) the same way the
        // Admins page does, via getAdminById, so the session the client
        // stores actually reflects granted view/add/edit/delete access.
        const fullAdmin = await Admin.getAdminById(admin.id);
        if (fullAdmin) fullAdmin.previous_login = previousLogin;

        return res.json({
            success: true,
            message: "Login successful.",
            token,
            user: fullAdmin
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Internal server error."
        });
    }
};

exports.resendOTP = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({
                success: false,
                message: "Email is required."
            });
        }

        const admin = await Admin.findByEmail(email);

        if (!admin) {
            return res.json({ success: true, message: "If this email is registered, a verification code has been sent." });
        }

        const { otp, hashedOTP, expiry, delivery } = await generateAndSendOTP(admin, "Resend");

        await Admin.updateOTP(admin.id, hashedOTP, expiry);

        return res.json({
            success: true,
            message: "New OTP sent successfully.",
            data: delivery
        });

    } catch (error) {
        if (error.status === 429) {
            return res.status(429).json({
                success: false,
                message: error.message
            });
        }
        return res.status(500).json({
            success: false,
            message: "Internal Server Error"
        });
    }
};

exports.forgotPassword = async (req, res) => {
    try {
        const { email } = req.body;

        const admin = await Admin.findByEmail(email);

        if (!admin) {
            return res.json({ success: true, message: "If this email is registered, a verification code has been sent." });
        }

        const { otp, hashedOTP, expiry, delivery } = await generateAndSendOTP(admin, "Forgot Password");

        await Admin.updateOTP(admin.id, hashedOTP, expiry);

        return res.json({
            success: true,
            message: "OTP sent successfully.",
            data: delivery
        });

    } catch (error) {
        if (error.status === 429) {
            return res.status(429).json({
                success: false,
                message: error.message
            });
        }
        return res.status(500).json({
            success: false,
            message: "Internal server error."
        });
    }
};

exports.resendForgotPasswordOTP = exports.forgotPassword;

exports.verifyForgotPasswordOTP = async (req, res) => {
    try {
        const { email, otp } = req.body;
        if (attemptGuard.guard(res, "admin-otp", email, { max: 5, onLock: attemptGuard.clearOtpFor("admins", email) })) return;

        const admin = await Admin.findByEmail(email);

        if (!admin) {
            return res.status(400).json({ success: false, message: "Invalid or expired code. Please request a new one." });
        }

        if (!admin.otp) {
            return res.status(400).json({
                success: false,
                message: "OTP not found."
            });
        }

        if (new Date() > new Date(admin.otp_expiry)) {
            return res.status(400).json({
                success: false,
                message: "OTP expired."
            });
        }

        const valid = await compareOTP(otp.toString(), admin.otp);

        if (!valid) {
            await ActivityService.log(req, {
                actorType: "admin", actorName: admin.name,
                actorPosition: ActivityService.roleLabel(admin.role),
                action: "login_failed", module: "auth", performedByAdminId: admin.id,
                metadata: { result: "invalid_otp" }
            });
            return res.status(400).json({
                success: false,
                message: "Invalid OTP."
            });
        }

        const resetToken = crypto.randomBytes(32).toString("hex");
        const expiry = new Date(Date.now() + 10 * 60 * 1000);

        await Admin.saveResetToken(admin.id, resetToken, expiry);
        await Admin.clearOTP(admin.id);

        return res.json({
            success: true,
            message: "OTP verified.",
            resetToken
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Internal server error."
        });
    }
};

exports.resetPassword = async (req, res) => {
    try {
        const { resetToken, password, confirmPassword } = req.body;

        if (!resetToken) {
            return res.status(400).json({
                success: false,
                message: "Reset token is required."
            });
        }

        if (password !== confirmPassword) {
            return res.status(400).json({
                success: false,
                message: "Passwords do not match."
            });
        }

        const pwErr = validatePassword(password);
        if (pwErr) {
            return res.status(400).json({ success: false, message: pwErr });
        }

        const admin = await Admin.findByResetToken(resetToken);

        if (!admin) {
            return res.status(400).json({
                success: false,
                message: "Invalid or expired reset token."
            });
        }

        if (new Date() > new Date(admin.reset_token_expiry)) {
            return res.status(400).json({
                success: false,
                message: "Reset token expired."
            });
        }

        const hashedPassword = await bcrypt.hash(password, 12);

        await Admin.updatePassword(admin.id, hashedPassword);

        return res.json({
            success: true,
            message: "Password changed successfully."
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Internal server error."
        });
    }
};

// NEW: Change password for admin (when must_change_password is true)
exports.changePassword = async (req, res) => {
    try {
        const adminId = req.admin.id;
        const { current_password, new_password, confirm_password } = req.body;

        if (!current_password || !new_password || !confirm_password) {
            return res.status(400).json({
                success: false,
                message: "Current password, new password, and confirm password are required."
            });
        }

        if (new_password !== confirm_password) {
            return res.status(400).json({
                success: false,
                message: "New password and confirm password do not match."
            });
        }

        const pwErr = validatePassword(new_password);
        if (pwErr) {
            return res.status(400).json({ success: false, message: pwErr });
        }

        const admin = await Admin.findById(adminId);

        if (!admin) {
            return res.status(404).json({
                success: false,
                message: "Admin not found."
            });
        }

        // Get full admin with password
        const fullAdmin = await Admin.findByEmail(admin.email);

        const matched = await bcrypt.compare(current_password, fullAdmin.password);

        if (!matched) {
            return res.status(401).json({
                success: false,
                message: "Current password is incorrect."
            });
        }

        const hashedPassword = await bcrypt.hash(new_password, 12);

        // Update password and clear must_change_password flag
        await Admin.updatePasswordAndClearFlag(adminId, hashedPassword);

        return res.json({
            success: true,
            message: "Password changed successfully. Please login again."
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Internal server error."
        });
    }
};

/**
 * Validate the current admin token and return the current admin profile.
 * GET /api/auth/validate
 */
exports.validate = async (req, res) => {
    try {
        const adminId = req.admin?.id;
        if (!adminId) {
            return res.status(401).json({ success: false, message: "Unauthorized" });
        }

        const admin = await Admin.getAdminById(adminId);
        if (!admin || admin.is_active === 0) {
            return res.status(401).json({ success: false, message: "Session is invalid or account is disabled." });
        }

        // Sessions that began before this cookie existed get it on their next check.
        const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        if (bearer && !req.admin.must_change_password) setSessionCookie(res, bearer);

        return res.status(200).json({
            success: true,
            message: "Token is valid.",
            user: admin
        });
    } catch (error) {
        console.error("Auth validate error:", error);
        return res.status(500).json({ success: false, message: "Internal server error." });
    }
};

exports.restore = async (req, res) => {
    try {
        const token = req.cookies?.[SESSION_COOKIE];
        const decoded = verifyRequestToken({ headers: { authorization: token ? `Bearer ${token}` : "" }, method: "GET" });
        if (!isAdminRole(decoded.role) || decoded.must_change_password) throw new Error("not restorable");
        await assertAccountActive(decoded);
        const admin = await Admin.getAdminById(decoded.id);
        return res.json({ success: true, token, user: admin });
    } catch (error) {
        // A server/database problem keeps the cookie; anything else removes it.
        if (error.status !== 503) clearSessionCookie(res);
        return res.status(error.status === 503 ? 503 : 401).json({ success: false, message: "Please sign in." });
    }
};

exports.logout = (req, res) => {
    clearSessionCookie(res);
    return res.json({ success: true, message: "Logged out." });
};
