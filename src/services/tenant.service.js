const db = require("../config/db");
const bcrypt = require("bcrypt");
const TenantModel = require("../models/tenant.model");
const BillModel = require("../models/bill.model");
const { uploadFile, deleteFile } = require("./upload.service");
const messagingService = require("./messaging.service");
const AppSettings = require("./app.settings.service");
const { sendWelcomeTenantEmail, sendEFRROExpiryTenantEmail, sendEFRROExpiryAdminEmail } = require("./mail.service");
const NotificationEventManager = require("../utils/notification.events");
const agreementService = require('./agreement.service');
const {
    generatePassword,
    normalizeNumberOfTenants,
    getTimeBasedGreeting
} = require("../utils/helpers");

const incrementRoomOccupancy = async (connection, roomId, amount) => {
    await connection.execute(
        `
        INSERT INTO room_occupancy (room_id, occupied_count)
        VALUES (?, ?)
        ON DUPLICATE KEY UPDATE occupied_count = occupied_count + ?
        `,
        [roomId, amount, amount]
    );
};

const decrementRoomOccupancy = async (connection, roomId, amount) => {
    await connection.execute(
        `
        UPDATE room_occupancy
        SET occupied_count = GREATEST(0, occupied_count - ?)
        WHERE room_id = ?
        `,
        [amount, roomId]
    );
};

// Helper function to convert date values to proper NULL - imported from model
const toDateOrNull = (value) => {
    if (!value || value === '' || value === 'null' || value === 'NULL' || value === '0000-00-00') {
        return null;
    }
    return value;
};

// Keep the paid period, bill and payment ledger synchronized when an admin edits a tenant.
// Auto-created initial rent is recorded as a verified cash payment (cash_payments +
// bill_payments with CASH-{id} transaction_id) so the payments UI shows Type=Cash Payment,
// Gateway/Method=cash, and Status=verified — not pending Online Payment.
const syncInitialRentPayment = async (connection, tenantId, tenantData, fallbackCreatedBy) => {
    const paidFromValue = toDateOrNull(tenantData.paid_from);
    const paidTillValue = toDateOrNull(tenantData.paid_till);
    const rentAmount = Number(tenantData.rent);

    // Clearing either date does not erase a historical payment automatically.
    if (!paidFromValue || !paidTillValue || !Number.isFinite(rentAmount) || rentAmount <= 0) return;

    const paidFrom = String(paidFromValue).slice(0, 10);
    const paidTill = String(paidTillValue).slice(0, 10);
    const fromDate = new Date(`${paidFrom}T00:00:00Z`);
    const tillDate = new Date(`${paidTill}T00:00:00Z`);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(tillDate.getTime()) || tillDate < fromDate) {
        throw new Error('Paid-till date must be on or after paid-from date');
    }

    const billingMonth = `${fromDate.getUTCFullYear()}-${String(fromDate.getUTCMonth() + 1).padStart(2, '0')}`;

    const [creatorRows] = await connection.execute('SELECT created_by FROM tenants WHERE id = ? LIMIT 1', [tenantId]);
    const createdBy = tenantData.created_by || fallbackCreatedBy || creatorRows[0]?.created_by;
    if (!createdBy) throw new Error('Unable to determine the admin who created this tenant for the rent bill.');

    // Helper: create (or reuse) a verified cash payment + matching bill_payments ledger row.
    // Uses notes='INITIAL-RENT' so we can find and update the same auto-payment on re-edit.
    const ensureVerifiedCashPayment = async (billId, amount) => {
        // Prefer an existing INITIAL-RENT cash row for this bill
        const [existingCash] = await connection.execute(
            `SELECT id FROM cash_payments
             WHERE bill_id = ? AND notes = 'INITIAL-RENT'
             ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            [billId]
        );

        if (existingCash.length) {
            const cashId = existingCash[0].id;
            await connection.execute(
                `UPDATE cash_payments
                 SET amount = ?, paid_from = ?, paid_till = ?, status = 'verified', verified_by = ?
                 WHERE id = ?`,
                [amount, paidFrom, paidTill, createdBy, cashId]
            );
            // Keep bill_payments ledger in sync (CASH-{id} or legacy INITIAL-RENT-*)
            const [ledgerRows] = await connection.execute(
                `SELECT id FROM bill_payments
                 WHERE bill_id = ?
                   AND (transaction_id = ? OR transaction_id LIKE ?)
                 ORDER BY id DESC LIMIT 1 FOR UPDATE`,
                [billId, `CASH-${cashId}`, `INITIAL-RENT-${tenantId}-%`]
            );
            if (ledgerRows.length) {
                await connection.execute(
                    `UPDATE bill_payments
                     SET amount = ?, payment_method = 'cash', transaction_id = ?,
                         paid_from = ?, paid_till = ?, is_partial = 0
                     WHERE id = ?`,
                    [amount, `CASH-${cashId}`, paidFrom, paidTill, ledgerRows[0].id]
                );
            } else {
                await BillModel.createBillPayment(connection, {
                    bill_id: billId,
                    amount,
                    payment_method: 'cash',
                    transaction_id: `CASH-${cashId}`,
                    is_partial: 0,
                    paid_from: paidFrom,
                    paid_till: paidTill
                });
            }
            return cashId;
        }

        // Also handle legacy ledger-only INITIAL-RENT rows (no cash_payments yet)
        const [legacyLedger] = await connection.execute(
            `SELECT id FROM bill_payments
             WHERE bill_id = ? AND transaction_id LIKE ?
             ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            [billId, `INITIAL-RENT-${tenantId}-%`]
        );

        const cashPaymentId = await BillModel.createCashPayment(connection, {
            bill_id: billId,
            tenant_id: tenantId,
            amount,
            paid_from: paidFrom,
            paid_till: paidTill,
            verified_by: createdBy,
            otp: 'ADMIN',
            notes: 'INITIAL-RENT'
        });

        if (legacyLedger.length) {
            await connection.execute(
                `UPDATE bill_payments
                 SET amount = ?, payment_method = 'cash', transaction_id = ?,
                     paid_from = ?, paid_till = ?, is_partial = 0
                 WHERE id = ?`,
                [amount, `CASH-${cashPaymentId}`, paidFrom, paidTill, legacyLedger[0].id]
            );
        } else {
            await BillModel.createBillPayment(connection, {
                bill_id: billId,
                amount,
                payment_method: 'cash',
                transaction_id: `CASH-${cashPaymentId}`,
                is_partial: 0,
                paid_from: paidFrom,
                paid_till: paidTill
            });
        }
        return cashPaymentId;
    };

    // Find existing auto-created initial-rent bill (via cash notes or legacy INITIAL-RENT marker)
    const [autoRows] = await connection.execute(
        `SELECT b.id AS bill_id
         FROM bills b
         WHERE b.tenant_id = ? AND b.deleted_at IS NULL
           AND (
             EXISTS (
               SELECT 1 FROM cash_payments cp
               WHERE cp.bill_id = b.id AND cp.notes = 'INITIAL-RENT'
             )
             OR EXISTS (
               SELECT 1 FROM bill_payments bp
               WHERE bp.bill_id = b.id AND bp.transaction_id LIKE ?
             )
           )
         ORDER BY b.id DESC LIMIT 1 FOR UPDATE`,
        [tenantId, `INITIAL-RENT-${tenantId}-%`]
    );

    if (autoRows.length) {
        const billId = autoRows[0].bill_id;
        await connection.execute(
            `UPDATE bills SET room_id = ?, billing_month = ?, period_from = ?, period_till = ?,
             rent_amount = ?, electricity_amount = 0, maintenance_amount = 0, other_charges = 0,
             total_amount = ?, paid_amount = ?, status = 'paid', valid_until = ?, fine_start_date = ?,
             fine_amount = 0, max_fine = 0 WHERE id = ?`,
            [tenantData.room_id, billingMonth, paidFrom, paidTill, rentAmount, rentAmount, rentAmount, paidTill, paidTill, billId]
        );
        await ensureVerifiedCashPayment(billId, rentAmount);
        return;
    }

    // If a matching rent-only bill already exists, settle its remaining balance rather
    // than creating a duplicate bill. Bills with additional charges are left untouched.
    const [matchingBills] = await connection.execute(
        `SELECT b.id, b.total_amount, b.paid_amount
         FROM bills b
         WHERE b.tenant_id = ? AND b.room_id = ? AND b.period_from = ? AND b.period_till = ?
           AND b.deleted_at IS NULL AND ABS(b.total_amount - ?) < 0.01
         ORDER BY b.id DESC LIMIT 1 FOR UPDATE`,
        [tenantId, tenantData.room_id, paidFrom, paidTill, rentAmount]
    );
    if (matchingBills.length) {
        const bill = matchingBills[0];
        const alreadyPaid = Number(bill.paid_amount || 0);
        const remaining = Math.max(0, rentAmount - alreadyPaid);
        if (remaining > 0) {
            // Avoid duplicate INITIAL-RENT cash for this bill
            const [existingMarker] = await connection.execute(
                `SELECT id FROM cash_payments
                 WHERE bill_id = ? AND notes = 'INITIAL-RENT' LIMIT 1 FOR UPDATE`,
                [bill.id]
            );
            if (!existingMarker.length) {
                await ensureVerifiedCashPayment(bill.id, remaining);
                await connection.execute(
                    `UPDATE bills SET paid_amount = ?, status = ? WHERE id = ?`,
                    [
                        Math.min(rentAmount, alreadyPaid + remaining),
                        alreadyPaid + remaining >= rentAmount ? 'paid' : 'partially_paid',
                        bill.id
                    ]
                );
            }
        }
        return;
    }

    const billId = await BillModel.createBill(connection, {
        tenant_id: tenantId, room_id: tenantData.room_id, billing_month: billingMonth,
        period_from: paidFrom, period_till: paidTill, rent_amount: rentAmount,
        electricity_amount: 0, maintenance_amount: 0, other_charges: 0,
        total_amount: rentAmount, sent_at: new Date(), valid_until: paidTill,
        created_by: createdBy, fine_applied_days: 0, initial_email_sent: 0,
        fine_start_date: paidTill, daily_fine_rate: 100, max_fine: 0
    });
    await ensureVerifiedCashPayment(billId, rentAmount);
    await connection.execute(
        `UPDATE bills SET status = 'paid', paid_amount = ? WHERE id = ?`,
        [rentAmount, billId]
    );
};

const createTenant = async (tenantData, files = {}) => {
    const connection = await db.getConnection();
    let createdTenant = null;

    try {
        await connection.beginTransaction();

        if (tenantData.role === 'tenant') {
            await connection.execute(
                `SELECT id FROM rooms WHERE id = ? FOR UPDATE`,
                [tenantData.room_id]
            );
        }

        const existingEmail = await TenantModel.findByEmail(tenantData.email);
        if (existingEmail) {
            throw new Error(`Email "${tenantData.email}" is already registered`);
        }

        const existingPhone = await TenantModel.findByPhone(
            tenantData.country_code, 
            tenantData.phone
        );
        if (existingPhone) {
            throw new Error(`Phone number "${tenantData.country_code}${tenantData.phone}" is already registered`);
        }

        const numberOfTenants = normalizeNumberOfTenants(tenantData.number_of_tenants);

        if (tenantData.role === 'tenant') {
            const availability = await TenantModel.checkRoomAvailability(
                tenantData.room_id,
                numberOfTenants
            );
            if (!availability.available) {
                throw new Error(availability.message);
            }
        }

        const plainPassword = generatePassword();
        const hashedPassword = await bcrypt.hash(plainPassword, 12);

        const tenantId = await TenantModel.createTenant(connection, {
            role: tenantData.role,
            full_name: tenantData.full_name,
            email: tenantData.email,
            nationality: tenantData.nationality,
            country_code: tenantData.country_code,
            phone: tenantData.phone,
            international_phone: tenantData.international_phone || null,
            parent_phone: tenantData.parent_phone || null,
            gender: tenantData.gender,
            password: hashedPassword,
            created_by: tenantData.created_by,
            residency: tenantData.residency
        });

        if (tenantData.role === 'tenant') {
            let documentUrl = null;
            let documentPublicId = null;
            let documentResourceType = null;

            if (files.document && files.document.length > 0) {
                const uploadResult = await uploadFile(
                    files.document[0],
                    "livinkey/tenants/documents"
                );
                if (uploadResult) {
                    documentUrl = uploadResult.secure_url;
                    documentPublicId = uploadResult.public_id;
                    documentResourceType = uploadResult.resource_type;
                }
            }

            // Use toDateOrNull for all date fields
            await TenantModel.createTenantDetails(connection, {
                tenant_id: tenantId,
                pg_id: tenantData.pg_id,
                room_id: tenantData.room_id,
                residency: tenantData.residency,
                aadhaar_id: tenantData.aadhaar_id,
                father_aadhaar_id: tenantData.father_aadhaar_id,
                c_form_number: tenantData.c_form_number,
                efrro_from: toDateOrNull(tenantData.efrro_from),
                efrro_till: toDateOrNull(tenantData.efrro_till),
                rent: tenantData.rent,
                security_fee: tenantData.security_fee,
                payment_date: tenantData.payment_date,
                paid_from: toDateOrNull(tenantData.paid_from),
                paid_till: toDateOrNull(tenantData.paid_till),
                arrival_date: toDateOrNull(tenantData.arrival_date),
                period_of_stay: tenantData.period_of_stay,
                document_url: documentUrl,
                document_public_id: documentPublicId,
                document_resource_type: documentResourceType
            });

            // Record the entered paid period in the bill and payment ledger.
            await syncInitialRentPayment(connection, tenantId, tenantData, tenantData.created_by);

            try {
                await incrementRoomOccupancy(connection, tenantData.room_id, numberOfTenants);
            } catch (occupancyError) {
                if (occupancyError.code === 'ER_NO_SUCH_TABLE') {
                    console.warn('room_occupancy table does not exist; occupancy not tracked.');
                } else {
                    throw occupancyError;
                }
            }

            if (files.otherDocuments && files.otherDocuments.length > 0) {
                for (const file of files.otherDocuments) {
                    const uploadResult = await uploadFile(
                        file,
                        "livinkey/tenants/documents"
                    );
                    if (uploadResult) {
                        await TenantModel.createTenantDocument(
                            connection,
                            tenantId,
                            uploadResult.secure_url,
                            uploadResult.public_id,
                            uploadResult.resource_type,
                            'id_proof'
                        );
                    }
                }
            }
        }

        await connection.commit();

        let pgName = null;
        let roomNumber = null;
        if (tenantData.role === 'tenant') {
            const [pgResult] = await connection.execute(
                `SELECT name FROM pgs WHERE id = ?`,
                [tenantData.pg_id]
            );
            pgName = pgResult[0]?.name || null;

            const [roomResult] = await connection.execute(
                `SELECT room_number FROM rooms WHERE id = ?`,
                [tenantData.room_id]
            );
            roomNumber = roomResult[0]?.room_number || null;
        }

        try {
            // Login credentials go to WhatsApp; the credentials e-mail is only the fallback.
            const isGuestRole = tenantData.role !== 'tenant';
            await messagingService.sendMessage({
                userId: tenantId,
                userType: isGuestRole ? "guest" : "tenant",
                phone: tenantData.phone,
                countryCode: tenantData.country_code || null,
                email: tenantData.email,
                name: tenantData.full_name,
                type: "custom",
                sensitive: true,
                previewText: "Welcome to Livinkey - login details sent",
                title: "Welcome to Livinkey",
                body: `Your Livinkey account is ready.\n\nSign in with your phone number or email:\n• Email: ${tenantData.email}\n• Phone: ${tenantData.phone}\n• Temporary password: ${plainPassword}\n\nYou will be asked to set a new password the first time you sign in. Never share your password with anyone.\n\nDownload the app: ${require("../utils/links").appDownloadLink("welcome")}`,
                richEmail: () => sendWelcomeTenantEmail(
                    tenantData.email, tenantData.full_name, tenantData.role, plainPassword, pgName, roomNumber
                ),
                dedupKey: `welcome:${tenantId}`, dedupWindowSec: 3600,
            });
        } catch (emailError) {
            console.error("Welcome message failed on every channel:", emailError.message);
        }

        createdTenant = await TenantModel.getTenantWithDocuments(tenantId);

        try {
            if (tenantData.role === 'tenant') {
                await NotificationEventManager.onTenantCreated(createdTenant);
            } else {
                await NotificationEventManager.onGuestCreated(createdTenant);
            }
        } catch (notifError) {
            console.error("Failed to send tenant/guest notification:", notifError);
        }

        return createdTenant;

    } catch (error) {
        await connection.rollback();
        if (error.code === 'ER_DUP_ENTRY') {
            throw new Error("This tenant (email or phone) was already just registered.");
        }
        console.error("Tenant Creation Error:", error);
        throw error;
    } finally {
        connection.release();
    }
};

const getAllTenants = async (search = null, role = null, gender = null, bill_status = null, pg_id = null) => {
    const tenants = await TenantModel.findAll(search, role, gender, bill_status, pg_id);
    return Promise.all(tenants.map(async tenant => {
        if (tenant.role !== 'tenant') return { ...tenant, agreement_status: 'not_required' };
        try {
            const agreement = await agreementService.getTenantAgreement(tenant.id);
            return { ...tenant, agreement_status: !agreement || !agreement.enabled ? 'not_required' : (agreement.accepted ? 'accepted' : 'pending') };
        } catch (_) {
            return { ...tenant, agreement_status: 'pending' };
        }
    }));
};

const getTenantById = async (tenantId) => {
    return await TenantModel.getTenantWithDocuments(tenantId);
};

const getTenantStats = async () => {
    return await TenantModel.getStats();
};

const getGuestStats = async () => {
    return await TenantModel.getGuestStats();
};

const updateTenant = async (tenantId, tenantData, files = {}) => {
    const connection = await db.getConnection();

    try {
        await connection.beginTransaction();

        const existingTenant = await TenantModel.findById(tenantId);
        if (!existingTenant) {
            throw new Error("Tenant not found");
        }

        const existingEmail = await TenantModel.findByEmail(tenantData.email, tenantId);
        if (existingEmail) {
            throw new Error(`Email "${tenantData.email}" is already registered`);
        }

        const existingPhone = await TenantModel.findByPhone(
            tenantData.country_code, 
            tenantData.phone, 
            tenantId
        );
        if (existingPhone) {
            throw new Error(`Phone number "${tenantData.country_code}${tenantData.phone}" is already registered`);
        }

        await TenantModel.updateTenant(connection, tenantId, {
            full_name: tenantData.full_name,
            email: tenantData.email,
            nationality: tenantData.nationality,
            country_code: tenantData.country_code,
            phone: tenantData.phone,
            international_phone: tenantData.international_phone || null,
            parent_phone: tenantData.parent_phone || null,
            gender: tenantData.gender,
            residency: tenantData.residency
        });

        if (tenantData.role === 'tenant') {
            const numberOfTenants = normalizeNumberOfTenants(tenantData.number_of_tenants);
            const roomChanged = existingTenant.room_id !== tenantData.room_id;

            if (roomChanged) {
                await connection.execute(
                    `SELECT id FROM rooms WHERE id IN (?, ?) FOR UPDATE`,
                    [existingTenant.room_id, tenantData.room_id]
                );

                const availability = await TenantModel.checkRoomAvailability(
                    tenantData.room_id,
                    numberOfTenants
                );
                if (!availability.available) {
                    throw new Error(availability.message);
                }
            }

            let documentUrl = existingTenant.document_url;
            let documentPublicId = existingTenant.document_public_id;
            let documentResourceType = existingTenant.document_resource_type;

            if (files.document && files.document.length > 0) {
                if (existingTenant.document_public_id) {
                    try {
                        await deleteFile(
                            existingTenant.document_public_id,
                            existingTenant.document_resource_type
                        );
                    } catch (error) {
                        console.error("Failed to delete old document:", error);
                    }
                }

                const uploadResult = await uploadFile(
                    files.document[0],
                    "livinkey/tenants/documents"
                );
                if (uploadResult) {
                    documentUrl = uploadResult.secure_url;
                    documentPublicId = uploadResult.public_id;
                    documentResourceType = uploadResult.resource_type;
                }
            }

            await TenantModel.updateTenantDetails(connection, tenantId, {
                residency: tenantData.residency,
                aadhaar_id: tenantData.aadhaar_id,
                father_aadhaar_id: tenantData.father_aadhaar_id,
                c_form_number: tenantData.c_form_number,
                efrro_from: toDateOrNull(tenantData.efrro_from),
                efrro_till: toDateOrNull(tenantData.efrro_till),
                rent: tenantData.rent,
                security_fee: tenantData.security_fee,
                payment_date: tenantData.payment_date,
                paid_from: toDateOrNull(tenantData.paid_from),
                paid_till: toDateOrNull(tenantData.paid_till),
                arrival_date: toDateOrNull(tenantData.arrival_date),
                period_of_stay: tenantData.period_of_stay
            });

            // Editing paid_from/paid_till or rent updates the existing auto-payment
            // in place; it never creates a duplicate on repeated edits.
            await syncInitialRentPayment(connection, tenantId, tenantData, existingTenant.created_by);

            if (roomChanged) {
                try {
                    await decrementRoomOccupancy(connection, existingTenant.room_id, numberOfTenants);
                    await incrementRoomOccupancy(connection, tenantData.room_id, numberOfTenants);
                } catch (occupancyError) {
                    if (occupancyError.code === 'ER_NO_SUCH_TABLE') {
                        console.warn('room_occupancy table does not exist; occupancy not tracked.');
                    } else {
                        throw occupancyError;
                    }
                }

                await connection.execute(
                    `UPDATE tenant_details SET room_id = ? WHERE tenant_id = ?`,
                    [tenantData.room_id, tenantId]
                );
            }

            if (files.otherDocuments && files.otherDocuments.length > 0) {
                const oldDocuments = await TenantModel.getTenantDocuments(tenantId);
                for (const doc of oldDocuments) {
                    try {
                        await deleteFile(doc.document_public_id, doc.document_resource_type);
                    } catch (error) {
                        console.error("Failed to delete old additional document:", error);
                    }
                }

                await TenantModel.deleteTenantDocuments(connection, tenantId);

                for (const file of files.otherDocuments) {
                    const uploadResult = await uploadFile(
                        file,
                        "livinkey/tenants/documents"
                    );
                    if (uploadResult) {
                        await TenantModel.createTenantDocument(
                            connection,
                            tenantId,
                            uploadResult.secure_url,
                            uploadResult.public_id,
                            uploadResult.resource_type,
                            'id_proof'
                        );
                    }
                }
            }

            if (files.document && files.document.length > 0) {
                await connection.execute(
                    `
                    UPDATE tenant_details
                    SET
                        document_url = ?,
                        document_public_id = ?,
                        document_resource_type = ?
                    WHERE tenant_id = ?
                    `,
                    [documentUrl, documentPublicId, documentResourceType, tenantId]
                );
            }
        }

        await connection.commit();

        const updatedTenant = await TenantModel.getTenantWithDocuments(tenantId);
        return updatedTenant;

    } catch (error) {
        await connection.rollback();
        if (error.code === 'ER_DUP_ENTRY') {
            throw new Error("This tenant (email or phone) was already just updated elsewhere.");
        }
        console.error("Tenant Update Error:", error);
        throw error;
    } finally {
        connection.release();
    }
};

/**
 * Soft-archive a tenant (replaces hard delete for business history).
 * status: 'archived' | 'checked_out'
 * Does NOT remove Cloudinary files — permanentDelete does that.
 */
const archiveTenant = async (tenantId, {
    status = 'archived',
    checkoutDate = null,
    reason = null,
    archivedBy = null,
    connection: externalConnection = null   // join the caller's transaction (caller commits / rolls back)
} = {}) => {
    const ownsConnection = !externalConnection;
    const connection = externalConnection || await db.getConnection();

    try {
        if (ownsConnection) await connection.beginTransaction();

        const tenant = await TenantModel.findById(tenantId);
        if (!tenant) {
            throw new Error("Tenant not found");
        }

        if (tenant.status && tenant.status !== 'active' && tenant.is_active === 0) {
            throw new Error("Tenant is already archived or checked out");
        }

        // Free room occupancy
        if (tenant.room_id) {
            try {
                await decrementRoomOccupancy(connection, tenant.room_id, 1);
            } catch (occupancyError) {
                if (occupancyError.code === 'ER_NO_SUCH_TABLE') {
                    console.warn('room_occupancy table does not exist; occupancy not tracked.');
                } else {
                    throw occupancyError;
                }
            }
        }

        await TenantModel.archiveTenant(connection, tenantId, {
            status,
            checkoutDate: checkoutDate || (status === 'checked_out' ? new Date().toISOString().slice(0, 10) : null),
            reason,
            archivedBy
        });

        // Soft-flag documents
        await TenantModel.softDeleteTenantDocuments(connection, tenantId, archivedBy, reason);

        if (ownsConnection) await connection.commit();
        return true;
    } catch (error) {
        if (ownsConnection) await connection.rollback();
        console.error("Tenant Archive Error:", error);
        throw error;
    } finally {
        if (ownsConnection) connection.release();
    }
};

/** Backward-compatible name used by existing controller */
const deleteTenant = async (tenantId, options = {}) => {
    return archiveTenant(tenantId, {
        status: 'archived',
        reason: options.reason || null,
        archivedBy: options.archivedBy || null
    });
};

const checkoutTenant = async (tenantId, checkoutDate, archivedBy = null, reason = null, connection = null) => {
    if (!checkoutDate) {
        throw new Error("Checkout date is required");
    }
    return archiveTenant(tenantId, {
        status: 'checked_out',
        checkoutDate,
        reason: reason || 'Checked out',
        archivedBy,
        connection
    });
};

const restoreTenant = async (tenantId) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT t.*, td.room_id FROM tenants t
             LEFT JOIN tenant_details td ON td.tenant_id = t.id
             WHERE t.id = ? FOR UPDATE`,
            [tenantId]
        );
        if (!rows.length) throw new Error("Tenant not found");
        const tenant = rows[0];
        if (tenant.status === 'active' && tenant.is_active === 1) {
            throw new Error("Tenant is already active");
        }

        const result = await TenantModel.restoreTenant(connection, tenantId);
        if (!result.ok) {
            throw new Error(result.message || "Restore failed");
        }

        await TenantModel.restoreTenantDocuments(connection, tenantId);

        // A restored tenant is living here again: close any un-refunded checkout record so the Checkouts
        // module does not keep showing a deposit to return. (A deposit already handed back stays on record.)
        try {
            await connection.execute(
                `UPDATE checkout_requests
                 SET status = 'cancelled', cancelled_at = NOW(), refund_status = 'not_due',
                     decision_note = LEFT(CONCAT('Reversed: tenant restored by admin. ', COALESCE(decision_note, '')), 500)
                 WHERE tenant_id = ? AND status = 'completed' AND refund_status <> 'refunded'`,
                [tenantId]
            );
        } catch (e) {
            if (e.code !== 'ER_NO_SUCH_TABLE') throw e;
        }

        // Re-occupy room if still valid
        if (tenant.room_id) {
            try {
                const availability = await TenantModel.checkRoomAvailability(tenant.room_id, 1);
                if (availability.available) {
                    await incrementRoomOccupancy(connection, tenant.room_id, 1);
                } else {
                    console.warn(`Room ${tenant.room_id} full on restore; occupancy not increased.`);
                }
            } catch (e) {
                if (e.code !== 'ER_NO_SUCH_TABLE') console.warn('Occupancy restore skip:', e.message);
            }
        }

        await connection.commit();
        return true;
    } catch (error) {
        await connection.rollback();
        console.error("Tenant Restore Error:", error);
        throw error;
    } finally {
        connection.release();
    }
};

/**
 * Permanent delete — removes DB rows and Cloudinary assets.
 */
const permanentDeleteTenant = async (tenantId) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const tenant = await TenantModel.findById(tenantId);
        if (!tenant) throw new Error("Tenant not found");

        // Only allow permanent delete for already archived/checked-out
        if (tenant.status === 'active' && tenant.is_active !== 0) {
            throw new Error("Active tenants must be archived or checked out before permanent delete");
        }

        if (tenant.document_public_id) {
            try {
                await deleteFile(tenant.document_public_id, tenant.document_resource_type);
            } catch (error) {
                console.error("Failed to delete main document:", error);
            }
        }

        // Include soft-deleted docs
        const [docs] = await connection.execute(
            `SELECT document_public_id, document_resource_type FROM tenant_documents WHERE tenant_id = ?`,
            [tenantId]
        );
        for (const doc of docs) {
            try {
                await deleteFile(doc.document_public_id, doc.document_resource_type);
            } catch (error) {
                console.error("Failed to delete document:", error);
            }
        }

        await TenantModel.deleteTenantDocuments(connection, tenantId);
        await TenantModel.deleteTenant(connection, tenantId);

        await connection.commit();
        return true;
    } catch (error) {
        await connection.rollback();
        console.error("Tenant Permanent Delete Error:", error);
        throw error;
    } finally {
        connection.release();
    }
};

const getArchivedTenants = async (filters = {}) => {
    return TenantModel.findArchived(filters);
};

const getArchiveStats = async () => {
    return TenantModel.getArchiveStats();
};


/**
 * Daily e-FRRO job (9:00 AM).
 *   - Tenants: WhatsApp -> SMS -> e-mail (+ in-app / push). Inside the 30-day window, on the expiry day AND after
 *     the e-FRRO has expired (daily for 7 days, then weekly) - see utils/efrro.js for the exact rules.
 *   - Super admins: ONE summary (expired first) over WhatsApp -> SMS -> e-mail.
 * Only ACTIVE international tenants are considered.
 *
 * @param {{dryRun?: boolean}} opts dryRun = work out who WOULD be messaged and send nothing.
 */
const checkAndSendEFRROExpiryNotifications = async ({ dryRun = false } = {}) => {
    const rules = require("../utils/efrro");
    try {
        const all = await TenantModel.getTenantsWithExpiringEFRRO(); // expired + today + next 30 days
        const expired = all.filter((t) => Number(t.days_until_expiry) < 0);
        const expiring = all.filter((t) => Number(t.days_until_expiry) >= 0);

        const result = {
            dryRun,
            sent: 0,
            totalTenants: all.length,
            expiredCount: expired.length,
            expiringCount: expiring.length,
            tenantEmailsSent: 0, // kept for older callers: tenants whose reminder was delivered on ANY channel
            tenantEmailErrors: 0,
            adminEmailsSent: 0,
            adminEmailErrors: 0,
            skippedDuplicates: 0,
            skippedNotDueToday: 0,
            byChannel: { whatsapp: 0, sms: 0, email: 0 },
            failures: [],
            tenantDetails: all.map((t) => ({
                name: t.full_name,
                email: t.email,
                daysUntilExpiry: Number(t.days_until_expiry),
                status: Number(t.days_until_expiry) < 0 ? "expired" : Number(t.days_until_expiry) === 0 ? "expires_today" : "expiring",
                expiryDate: t.efrro_till,
                remindToday: rules.shouldRemindTenant(t.days_until_expiry),
            })),
            message: all.length === 0 ? "No tenants with an expired or expiring e-FRRO." : undefined,
        };
        if (all.length === 0) return result;

        const day = rules.todayKey();

        // ---------------- tenants ----------------
        for (const tenant of all) {
            const days = Number(tenant.days_until_expiry);
            if (!rules.shouldRemindTenant(days)) { result.skippedNotDueToday++; continue; }
            if (dryRun) { result.tenantEmailsSent++; continue; }

            try {
                const r = await messagingService.sendMessage({
                    userId: tenant.id,
                    userType: "tenant",
                    phone: tenant.phone,
                    email: tenant.email,
                    name: tenant.full_name,
                    type: "efrro",
                    templateData: { daysLeft: days },
                    link: { target: "documents", params: { title: "e-FRRO renewal", subtitle: "Open your documents" } },
                    dedupKey: `efrro:${tenant.id}:${day}`, dedupWindowSec: 20 * 3600,
                    richEmail: () => sendEFRROExpiryTenantEmail(tenant.email, tenant.full_name, tenant),
                });
                if (r?.skippedDuplicate) result.skippedDuplicates++;
                else {
                    result.tenantEmailsSent++;
                    if (r?.channel && result.byChannel[r.channel] !== undefined) result.byChannel[r.channel]++;
                }
            } catch (error) {
                result.tenantEmailErrors++;
                result.failures.push({ who: tenant.full_name, kind: "tenant", error: error.message });
                console.error(`Failed to send e-FRRO reminder to ${tenant.full_name}:`, error.message);
            }

            // In-app notification (+ push), at most once a day per tenant even if the job is triggered manually twice
            try {
                const [already] = await db.execute(
                    `SELECT id FROM tenant_notifications WHERE tenant_id = ? AND type = 'efrro_expiry' AND created_at >= CURDATE() LIMIT 1`,
                    [tenant.id]
                );
                if (!already.length) await NotificationEventManager.onTenantEFRROExpiry(tenant, days);
            } catch (notifError) {
                console.error(`Failed to send e-FRRO app notification to ${tenant.full_name}:`, notifError.message);
            }
        }

        // ---------------- super admins: one summary ----------------
        const superAdmins = await TenantModel.getSuperAdmins();
        if (superAdmins.length > 0) {
            const line = (t) => `• ${t.full_name} - ${rules.shortLabel(t.days_until_expiry)}`;
            const part = (list, max) => list.slice(0, max).map(line).join("\n") + (list.length > max ? `\n…and ${list.length - max} more` : "");
            const sections = [];
            if (expired.length) sections.push(`EXPIRED (${expired.length}):\n${part(expired, 6)}`); // list is already ordered most overdue first
            if (expiring.length) sections.push(`EXPIRING SOON (${expiring.length}):\n${part(expiring, 6)}`);
            const headline = [
                expired.length ? `${expired.length} tenant(s) have an EXPIRED e-FRRO` : "",
                expiring.length ? `${expiring.length} expiring within 30 days` : "",
            ].filter(Boolean).join(", ");
            const body = `${headline}.\n${sections.join("\n")}`;

            for (const admin of superAdmins) {
                try {
                    if (!(await AppSettings.isAdminMessageEnabled(admin.id, "efrro_expiry"))) continue;
                    if (dryRun) { result.adminEmailsSent++; continue; }
                    const r = await messagingService.sendMessage({
                        userId: admin.id, userType: "admin", phone: admin.phone, email: admin.email, name: admin.full_name,
                        type: "custom", title: expired.length ? "e-FRRO expiry report - action needed" : "e-FRRO expiry report",
                        body,
                        link: { url: require("./links.service").adminPage("tenants"), label: "Open tenants" },
                        dedupKey: `efrro-admin:${admin.id}:${day}`, dedupWindowSec: 20 * 3600,
                        richEmail: () => sendEFRROExpiryAdminEmail(admin.email, admin.full_name, all),
                    });
                    if (r?.skippedDuplicate) result.skippedDuplicates++;
                    else {
                        result.adminEmailsSent++;
                        if (r?.channel && result.byChannel[r.channel] !== undefined) result.byChannel[r.channel]++;
                    }
                } catch (error) {
                    result.adminEmailErrors++;
                    result.failures.push({ who: admin.full_name, kind: "admin", error: error.message });
                    console.error(`Failed to send e-FRRO expiry report to super admin ${admin.full_name}:`, error.message);
                }
            }
        }

        result.sent = result.tenantEmailsSent + result.adminEmailsSent;
        return result;
    } catch (error) {
        console.error("Error in checkAndSendEFRROExpiryNotifications:", error);
        throw error;
    }
};

const checkAndSendDocumentReminders = async () => {
    try {

        const [tenants] = await db.query(
            `
            SELECT id, full_name, email, residency
            FROM tenants
            WHERE role = 'tenant' AND is_active = 1
            `
        );

        if (tenants.length === 0) {
            return { sent: 0, message: "No active tenants found." };
        }

        const { INTERNATIONAL_DOCUMENTS, NATIONAL_DOCUMENTS, LEGACY_ALIASES } = require("../config/document.types");

        let notificationsSent = 0;
        const details = [];

        for (const tenant of tenants) {
            const requiredDocs = tenant.residency === 'international'
                ? INTERNATIONAL_DOCUMENTS.filter(d => d.required)
                : NATIONAL_DOCUMENTS.filter(d => d.required);

            const [uploadedDocs] = await db.query(
                `SELECT document_type FROM tenant_documents WHERE tenant_id = ?`,
                [tenant.id]
            );
            const uploadedTypes = uploadedDocs.map(d => d.document_type);

            // an old single-sided Aadhaar upload still counts as the front side
            const missingDocs = requiredDocs.filter(d => !uploadedTypes.includes(d.key) && !(LEGACY_ALIASES[d.key] && uploadedTypes.includes(LEGACY_ALIASES[d.key])));

            if (missingDocs.length > 0) {
                const docLabel = missingDocs.length === 1
                    ? missingDocs[0].label
                    : `${missingDocs[0].label} and ${missingDocs.length - 1} other document${missingDocs.length - 1 === 1 ? '' : 's'}`;

                try {
                    await NotificationEventManager.onTenantDocumentReminder(tenant, docLabel);
                    notificationsSent++;
                    // WhatsApp -> SMS -> e-mail, once a week (Monday) so tenants are not messaged every day
                    if (new Date().getDay() === 1) {
                        try {
                            await messagingService.sendMessage({
                                userId: tenant.id, userType: "tenant", name: tenant.full_name,
                                type: "reminder", title: "Documents pending",
                                body: `Please upload your pending document${missingDocs.length === 1 ? "" : "s"}: ${docLabel}.\nOpen the Livinkey app > Documents to upload.`,
                                link: { target: "documents", params: { title: "Upload your documents", subtitle: "Open Documents" } },
                                dedupKey: `doc-reminder:${tenant.id}:${new Date().toISOString().slice(0, 10)}`, dedupWindowSec: 20 * 3600,
                            });
                        } catch (msgErr) {
                            console.error(`Document reminder message failed for ${tenant.full_name}:`, msgErr.message);
                        }
                    }
                    details.push({ tenant: tenant.full_name, missing: missingDocs.map(d => d.label) });
                } catch (notifError) {
                    console.error(`Failed to send document reminder to ${tenant.full_name}:`, notifError.message);
                }
            }
        }

        return { sent: notificationsSent, totalChecked: tenants.length, details };

    } catch (error) {
        console.error("Error in checkAndSendDocumentReminders:", error);
        throw error;
    }
};

const getEFRROStats = async () => {
    return await TenantModel.getEFRROStats();
};

const getEFRROExpiringList = async (daysRange = null) => {
    return await TenantModel.getEFRROExpiringList(daysRange);
};

module.exports = {
    archiveTenant,
    checkoutTenant,
    restoreTenant,
    permanentDeleteTenant,
    getArchivedTenants,
    getArchiveStats,
    createTenant,
    getAllTenants,
    getTenantById,
    getTenantStats,
    getGuestStats,
    updateTenant,
    deleteTenant,
    checkAndSendEFRROExpiryNotifications,
    checkAndSendDocumentReminders,
    getEFRROStats,
    getEFRROExpiringList,
    toDateOrNull
};