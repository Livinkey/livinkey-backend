const bcrypt = require("bcrypt");
const crypto = require("crypto");
const db = require("../config/db");
const adminService = require("../services/admin.service");

const Admin = require("../models/admin.model");

const { uploadFile, deleteFile } = require("../services/upload.service");
const { sendWelcomeAdminEmail } = require("../services/mail.service");
const messagingService = require("../services/messaging.service");
const { ADMIN_URL } = require("../utils/links");
const { roleLabel } = require("../utils/roles");

/**
 * A Developer account is above the Super Admin: nobody except the developer himself may view,
 * edit, reset, change permissions of or delete it. Returns true (and answers 403) when blocked.
 */
const blockedByDeveloperRule = (req, res, target) => {
    if (!target || target.role !== "developer") return false;
    if (req.admin && req.admin.isDeveloper && Number(req.admin.id) === Number(target.id)) return false;
    res.status(403).json({
        success: false,
        code: "DEVELOPER_PROTECTED",
        message: "This is a Developer account. It can only be viewed or changed by the developer himself."
    });
    return true;
};

exports.createAdmin = async (req, res) => {

    try {

        let {
            name,
            email,
            phone
        } = req.body;

        name = name?.trim();
        email = email?.trim().toLowerCase();
        phone = phone?.trim();

        if (!name || !email || !phone) {

            return res.status(400).json({

                success: false,

                message: "Name, email and phone are required."

            });

        }

        // Only a developer can create a Super Admin or another Developer.
        const requestedRole = String(req.body.role || "admin").trim();
        if (!["admin", "super_admin", "developer"].includes(requestedRole)) {
            return res.status(400).json({ success: false, message: "Invalid role." });
        }
        if (requestedRole !== "admin" && !(req.admin && req.admin.isDeveloper)) {
            return res.status(403).json({ success: false, message: "Only the developer can create a Super Admin or Developer account." });
        }

        const existingEmail = await Admin.findByEmail(email);

        if (existingEmail) {

            return res.status(400).json({

                success: false,

                message: "Email already exists."

            });

        }

        const existingPhone = await Admin.findByPhone(phone);

        if (existingPhone) {

            return res.status(400).json({

                success: false,

                message: "Phone number already exists."

            });

        }

        let idDocument = null;
        let idDocumentPublicId = null;
        let idDocumentResourceType = null;

        if (req.file) {

            const uploadResult = await uploadFile(
            req.file,
            "livinkey/admins"
        );

        idDocument = uploadResult.secure_url;
        idDocumentPublicId = uploadResult.public_id;
        idDocumentResourceType = uploadResult.resource_type;

        }

        // Generate Temporary Password
        const temporaryPassword =
            crypto.randomBytes(6).toString("base64url") + "@A1";

        const hashedPassword =
            await bcrypt.hash(
                temporaryPassword,
                12
            );

        const adminId = await adminService.createAdmin({

            name,

            email,

            phone,

            password: hashedPassword,

            role: requestedRole,

            id_document: idDocument,

            id_document_public_id: idDocumentPublicId,

            id_document_resource_type: idDocumentResourceType,

            must_change_password: true

        });

        // Login details go to WhatsApp; the e-mail is only used if WhatsApp could not take it.
        try {
            await messagingService.sendMessage({
                userId: adminId, userType: "admin", phone, email, name,
                type: "custom", sensitive: true, previewText: "Welcome to Livinkey Admin - login details sent",
                title: "Welcome to Livinkey Admin",
                body: `Your admin account is ready.\n\nLogin: ${ADMIN_URL}\n• Email: ${email}${phone ? `\n• Phone: ${phone}` : ""}\n• Temporary password: ${temporaryPassword}\n\nYou can sign in with your email or phone number. You will be asked to set a new password the first time. Never share this password.`,
                link: { url: ADMIN_URL, label: "Admin login" },
                richEmail: () => sendWelcomeAdminEmail(email, name, temporaryPassword),
            });
        } catch (sendErr) {
            console.error("Admin welcome message failed on every channel:", sendErr.message);
        }

        return res.status(201).json({

            success: true,

            message: "Admin created successfully.",

            adminId

        });

    } catch (error) {

        console.error("Create Admin Error:", error);

        return res.status(500).json({

            success: false,

            message: "Internal server error."

        });

    }

};

exports.getAllAdmins = async (req, res) => {

    try {

        const { search } = req.query;

        const admins = await Admin.getAllAdmins(search);

        return res.status(200).json({

            success: true,

            count: admins.length,

            data: admins

        });

    } catch (error) {

        console.error("Get All Admins Error:", error);

        return res.status(500).json({

            success: false,

            message: "Internal server error."

        });

    }

};

exports.updatePermissions = async (req, res) => {

    try {

        const adminId = req.params.id;

        const { permissions } = req.body;

        if (!permissions) {

            return res.status(400).json({

                success: false,

                message: "Permissions are required."

            });

        }

        const admin = await Admin.findById(adminId);

        if (!admin) {

            return res.status(404).json({

                success: false,

                message: "Admin not found."

            });

        }

        if (admin.role !== "admin") {

            return res.status(403).json({

                success: false,

                message: "Permissions can only be updated for normal admins."

            });

        }

        await adminService.updatePermissions(
            adminId,
            permissions
        );

        return res.status(200).json({

            success: true,

            message: "Permissions updated successfully."

        });

    } catch (error) {

        console.error("Update Permissions Error:", error);

        return res.status(400).json({

            success: false,

            message: error.message

        });

    }

};

exports.getAdmin = async (req, res) => {

    try {

        const admin = await Admin.getAdminById(
            req.params.id
        );
        if (blockedByDeveloperRule(req, res, admin)) return;

        if (!admin) {

            return res.status(404).json({

                success:false,

                message:"Admin not found."

            });

        }

        return res.json({

            success:true,

            data:admin

        });

    } catch(error){

        console.error(error);

        return res.status(500).json({

            success:false,

            message:"Internal server error."

        });

    }

};

exports.updateAdmin = async (req, res) => {

    try {

        const admin = await Admin.getAdminById(req.params.id);
        if (blockedByDeveloperRule(req, res, admin)) return;

        if (!admin) {

            return res.status(404).json({

                success: false,

                message: "Admin not found."

            });

        }

        let {
            name,
            email,
            phone
        } = req.body;

        name = name?.trim();
        email = email?.trim().toLowerCase();
        phone = phone?.trim();

        if (!name || !email || !phone) {

            return res.status(400).json({

                success: false,

                message: "Name, email and phone are required."

            });

        }

        // Check email uniqueness
        const existingEmail = await Admin.findByEmail(email);

        if (existingEmail && existingEmail.id != req.params.id) {

            return res.status(400).json({

                success: false,

                message: "Email already exists."

            });

        }

        // Check phone uniqueness
        const existingPhone = await Admin.findByPhone(phone);

        if (existingPhone && existingPhone.id != req.params.id) {

            return res.status(400).json({

                success: false,

                message: "Phone number already exists."

            });

        }

        let idDocument = admin.id_document;
        let publicId = admin.id_document_public_id;
        let resourceType = admin.id_document_resource_type;

        const oldPublicId = admin.id_document_public_id;
        const oldResourceType = admin.id_document_resource_type;

        // ============================================================
        // FIX: Previously, ANY edit that didn't include a re-uploaded
        // ID document was treated as "remove the document" (the old
        // `else` branch nulled out the fields whenever `oldPublicId`
        // existed, then the delete block below ran unconditionally via
        // `if (req.file || !req.file)` — a tautology that always
        // deleted the old Cloudinary file). That meant simply editing
        // an admin's name/email/phone silently destroyed their stored
        // ID document.
        //
        // Now: a new file uploaded -> replace it. An explicit
        // `remove_document` flag from the caller -> remove it.
        // Otherwise -> keep the existing document untouched.
        // ============================================================
        const wantsRemoval = req.body.remove_document === 'true' || req.body.remove_document === true;

        if (req.file) {

            const upload = await uploadFile(
                req.file,
                "livinkey/admins"
            );

            idDocument = upload.secure_url;
            publicId = upload.public_id;
            resourceType = upload.resource_type;

        } else if (wantsRemoval) {
            idDocument = null;
            publicId = null;
            resourceType = null;
        }
        // else: no new file and no explicit removal request -> keep
        // the existing document exactly as it was.

        await Admin.updateAdmin({

            id: req.params.id,

            name,

            email,

            phone,

            id_document: idDocument,

            id_document_public_id: publicId,

            id_document_resource_type: resourceType

        });

        // Only delete the OLD Cloudinary file when it was actually
        // replaced by a new upload, or explicitly removed - never when
        // it's simply being kept as-is.
        if (oldPublicId && (req.file || wantsRemoval)) {
            try {
                await deleteFile(
                    oldPublicId,
                    oldResourceType
                );
            } catch (cloudErr) {
                console.error("Failed to delete old admin ID document from Cloudinary:", cloudErr);
                // Don't fail the request - the DB update already succeeded.
            }
        }

        return res.status(200).json({

            success: true,

            message: "Admin updated successfully."

        });

    } catch (error) {

        console.error("Update Admin Error:", error);

        return res.status(500).json({

            success: false,

            message: "Internal server error."

        });

    }

};

exports.deleteAdmin = async (req, res) => {

    try {

        const admin = await Admin.getAdminById(req.params.id);
        if (blockedByDeveloperRule(req, res, admin)) return;
        if (admin && admin.role !== "admin") {
            return res.status(403).json({ success: false, message: "Super Admin and Developer accounts cannot be deleted here." });
        }

        if (!admin) {

            return res.status(404).json({

                success: false,

                message: "Admin not found."

            });

        }

        // Delete from Cloudinary first
        if (admin.id_document_public_id) {

            try {
                await deleteFile(
                    admin.id_document_public_id,
                    admin.id_document_resource_type
                );
            } catch (cloudinaryError) {
                console.error("Cloudinary deletion failed:", cloudinaryError);
                // Continue with database deletion even if Cloudinary fails
                // Log the error for manual cleanup later
            }

        }

        // Then delete from database
        await Admin.deleteAdmin(req.params.id);

        return res.status(200).json({

            success: true,

            message: "Admin deleted successfully."

        });

    } catch (error) {

        console.error("Delete Admin Error:", error);

        return res.status(500).json({

            success: false,

            message: "Internal server error."

        });

    }

};

// Get Admin Dashboard 
exports.getAdminDashboard = async (req, res) => {
    try {
        const adminId = req.admin.id;

        const connection = await db.getConnection();
        const [admins] = await connection.execute(
            `
            SELECT name, email, role, must_change_password FROM admins WHERE id = ? AND is_active = 1
            `,
            [adminId]
        );
        connection.release();

        if (admins.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Admin not found"
            });
        }

        const admin = admins[0];
        
        // Check if admin must change password
        if (admin.must_change_password === 1) {
            return res.json({
                success: true,
                data: {
                    greeting: "Welcome",
                    name: admin.name,
                    email: admin.email,
                    role: admin.role,
                    role_display: roleLabel(admin.role),
                    must_change_password: true,
                    message: "Please change your password to continue."
                }
            });
        }

        const hours = new Date().getHours();
        let greeting = '';
        if (hours >= 5 && hours < 12) greeting = 'Good Morning';
        else if (hours >= 12 && hours < 17) greeting = 'Good Afternoon';
        else if (hours >= 17 && hours < 21) greeting = 'Good Evening';
        else greeting = 'Good Night';

        let roleDisplay = roleLabel(admin.role);

        return res.json({
            success: true,
            data: {
                greeting: greeting,
                name: admin.name,
                email: admin.email,
                role: admin.role,
                role_display: roleDisplay,
                must_change_password: false,
                message: `${greeting}, ${admin.name}! Welcome to Livinkey Admin Dashboard.`
            }
        });

    } catch (error) {
        console.error("Get Admin Dashboard Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * POST /api/admins/:id/reset-password  (super admin only)
 * New temporary credentials are generated and sent to the admin; the super admin never sees them.
 */
exports.resetAdminPassword = async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!id) return res.status(400).json({ success: false, message: "Invalid admin id." });

        const target = await Admin.getAdminById(id);
        if (blockedByDeveloperRule(req, res, target)) return;
        const out = await require("../services/password.reset.service").resetAdminPassword(id, req.admin.id);
        try {
            await require("../services/activity.log.service").adminAction(req, "admin_password_reset", "admins", {
                entityType: "admin", entityId: id, metadata: { channels: out.channels }
            });
        } catch (_) {}

        const via = out.channels.length ? ` by ${out.channels.join(" and ")}` : "";
        return res.json({ success: true, message: `A new temporary password was sent to ${out.name}${via}.`, data: { channels: out.channels } });
    } catch (error) {
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error("Reset admin password error:", error);
        return res.status(500).json({ success: false, message: "Could not reset the password." });
    }
};
