/**
 * Build HTML email template with consistent styling
 * @param {Object} params - Email parameters
 * @param {string} params.title - Email title
 * @param {string} params.content - Main content (HTML)
 * @param {string} params.headerColor - Header background color (default: #92C24A)
 * @param {string} params.headerIcon - Header icon (default: 🔐)
 * @param {string} params.headerLabel - Header label (default: Livinkey)
 * @param {string} params.buttonUrl - Optional button URL
 * @param {string} params.buttonText - Optional button text
 * @param {string} params.alertMessage - Optional alert message (with color)
 * @param {string} params.alertColor - Alert color (default: #92C24A)
 * @param {string} params.footerText - Footer text
 * @returns {string} - HTML email template
 */
const buildEmailTemplate = ({
    title,
    content,
    headerColor = '#92C24A',
    headerIcon = '🔐',
    headerLabel = 'Livinkey',
    buttonUrl = null,
    buttonText = null,
    alertMessage = null,
    alertColor = '#92C24A',
    footerText = 'This is an automated message, please do not reply.'
}) => {
    const buttonHtml = buttonUrl && buttonText 
        ? `
        <tr>
            <td style="padding: 20px 40px 30px; text-align: center;">
                <a href="${buttonUrl}" target="_blank" style="display: inline-block; background-color: #92C24A; color: #ffffff; padding: 14px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">
                    ${buttonText}
                </a>
            </td>
        </tr>` 
        : '';

    const alertHtml = alertMessage 
        ? `
        <tr>
            <td style="padding: 0 40px 30px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 8px; border-left: 4px solid ${alertColor};">
                    <tr>
                        <td style="padding: 16px 20px;">
                            <div style="display: flex; align-items: flex-start;">
                                <span style="font-size: 18px; margin-right: 12px;">ℹ️</span>
                                <div>
                                    <p style="color: #000000; font-size: 14px; font-weight: 600; margin: 0 0 4px 0;">Note</p>
                                    <p style="color: #4a5568; font-size: 13px; line-height: 1.5; margin: 0;">${alertMessage}</p>
                                </div>
                            </div>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>` 
        : '';

    return `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${title}</title>
        <style>
            @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');
        </style>
    </head>
    <body style="margin: 0; padding: 0; background-color: #f4f6f9; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
        <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 600px; background-color: #ffffff; margin: 40px auto; border-radius: 16px; box-shadow: 0 4px 24px rgba(0, 0, 0, 0.06); overflow: hidden;">
            <tr>
                <td style="background: ${headerColor}; padding: 40px 30px 30px; text-align: center;">
                    <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%">
                        <tr>
                            <td align="center">
                                <div style="display: inline-block; background: rgba(255, 255, 255, 0.15); padding: 12px 24px; border-radius: 50px; backdrop-filter: blur(10px);">
                                    <span style="color: #ffffff; font-size: 24px; font-weight: 700; letter-spacing: 1px;">${headerIcon} ${headerLabel}</span>
                                </div>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
            <tr>
                <td style="padding: 40px 40px 30px;">
                    <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%">
                        <tr>
                            <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
                                ${title}
                            </td>
                        </tr>
                        ${content}
                    </table>
                </td>
            </tr>
            ${alertHtml}
            ${buttonHtml}
            <tr>
                <td style="background: #f8faf5; padding: 30px 40px; border-top: 1px solid #e8ecf1;">
                    <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%">
                        <tr>
                            <td align="center" style="color: #4a5568; font-size: 13px; line-height: 1.6;">
                                <p style="margin: 0 0 4px 0;">
                                    <span style="font-weight: 600; color: #000000;">${headerLabel}</span> · System Notification
                                </p>
                                <p style="margin: 0 0 4px 0; color: #718096; font-size: 12px;">
                                    ${footerText}
                                </p>
                                <p style="margin: 0; color: #a0aec0; font-size: 11px;">
                                    &copy; 2022 ${headerLabel}. All rights reserved.
                                </p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    </body>
    </html>
    `;
};

/**
 * Build OTP email content
 * @param {string} otp - OTP code
 * @param {string} purpose - Purpose of OTP (Login, Forgot Password, etc.)
 * @returns {string} - OTP HTML content
 */
const buildOTPContent = (otp, purpose = "Login") => {
    return `
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            Enter the verification code below to complete your ${purpose.toLowerCase()}.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px; text-align: center;">
                        <div style="background: #ffffff; border-radius: 8px; padding: 20px; border: 2px dashed #92C24A;">
                            <span style="font-size: 42px; font-weight: 700; letter-spacing: 12px; color: #000000; font-family: 'Courier New', monospace;">
                                ${otp}
                            </span>
                        </div>
                        <p style="color: #4a5568; font-size: 14px; margin-top: 16px; margin-bottom: 0;">
                            This code expires in <strong style="color: #e74c3c;">5 minutes</strong>
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;
};

/**
 * Build welcome email content
 * @param {string} name - User name
 * @param {string} email - User email
 * @param {string} password - Temporary password
 * @param {Object} extraFields - Extra fields to display
 * @returns {string} - Welcome HTML content
 */
const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Credentials e-mail body for a password reset done by an administrator. */
const buildPasswordResetByAdminContent = (name, loginId, password, loginUrl = null) => `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Your password was reset
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            Hello <strong>${escHtml(name)}</strong>, a Livinkey administrator has reset your password. Use the temporary password below to sign in.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0; text-align: center;">Your New Login Details</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1; margin-bottom: 12px;">
                            <p style="color: #4a5568; font-size: 14px; margin: 0 0 4px 0;"><strong style="color: #000000;">Login (email or phone):</strong></p>
                            <p style="color: #000000; font-size: 16px; font-weight: 500; margin: 0; font-family: 'Courier New', monospace;">${escHtml(loginId)}</p>
                        </div>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1; margin-bottom: 12px;">
                            <p style="color: #4a5568; font-size: 14px; margin: 0 0 4px 0;"><strong style="color: #000000;">Temporary password:</strong></p>
                            <p style="color: #000000; font-size: 16px; font-weight: 500; margin: 0; font-family: 'Courier New', monospace;">${escHtml(password)}</p>
                        </div>
                        ${loginUrl ? `<p style="text-align:center;margin:16px 0 0 0;"><a href="${escHtml(loginUrl)}" style="background:#92C24A;color:#000;text-decoration:none;font-weight:600;padding:10px 22px;border-radius:8px;display:inline-block;">Sign in</a></p>` : ""}
                        <p style="color: #e74c3c; font-size: 14px; margin-top: 16px; margin-bottom: 0; text-align: center;">
                            ⚠️ You will be asked to choose a new password the first time you sign in. Never share this password. If you did not expect this, contact your PG manager.
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
`;

const buildWelcomeContent = (name, email, password, extraFields = {}) => {
    let extraHtml = '';
    for (const [key, value] of Object.entries(extraFields)) {
        if (value) {
            extraHtml += `
            <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1; margin-bottom: 12px;">
                <p style="color: #4a5568; font-size: 14px; margin: 0 0 4px 0;">
                    <strong style="color: #000000;">${key}:</strong>
                </p>
                <p style="color: #000000; font-size: 16px; font-weight: 500; margin: 0;">${value}</p>
            </div>`;
        }
    }

    return `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Welcome to Livinkey, ${name}!
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            Your account has been created successfully. You now have access to the Livinkey platform.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0; text-align: center;">
                            Your Account Details
                        </p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1; margin-bottom: 12px;">
                            <p style="color: #4a5568; font-size: 14px; margin: 0 0 4px 0;">
                                <strong style="color: #000000;">Email:</strong>
                            </p>
                            <p style="color: #000000; font-size: 16px; font-weight: 500; margin: 0; font-family: 'Courier New', monospace;">
                                ${email}
                            </p>
                        </div>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1; margin-bottom: 12px;">
                            <p style="color: #4a5568; font-size: 14px; margin: 0 0 4px 0;">
                                <strong style="color: #000000;">Password:</strong>
                            </p>
                            <p style="color: #000000; font-size: 16px; font-weight: 500; margin: 0; font-family: 'Courier New', monospace;">
                                ${password}
                            </p>
                        </div>
                        ${extraHtml}
                        <p style="color: #e74c3c; font-size: 14px; margin-top: 16px; margin-bottom: 0; text-align: center;">
                            ⚠️ Please change your password after your first login for security.
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;
};

/**
 * Build bill content for email
 * @param {Object} billData - Bill data
 * @param {number} totalDue - Total due amount
 * @param {number} partialAmount - Partial amount (50%)
 * @param {string} qrCodeUrl - Full payment QR code URL
 * @param {string} partialQrUrl - Partial payment QR code URL
 * @param {string} meterImageUrl - Meter image URL
 * @param {string} adminQrUrl - Admin QR code URL
 * @returns {string} - Bill HTML content
 */
/**
 * Meter-reading lines shown under the Electricity row of a bill.
 * One line for a normal PG, main + inverter + total for a two-meter PG.
 */
const meterReadingsHtml = (b) => {
    if (!b || b.current_reading === null || b.current_reading === undefined || b.current_reading === "") return "";
    const n = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
    const line = (label, prev, cur, units) =>
        `<tr><td colspan="2" style="padding: 2px 0 2px 12px; color: #718096; font-size: 12px;">${label}: ${n(prev)} → ${n(cur)} = <strong style="color:#4a5568;">${n(units)} units</strong></td></tr>`;
    const dual = b.meter_mode === "dual" && b.inverter_current_reading !== null && b.inverter_current_reading !== undefined;
    if (!dual) return line("Meter", b.previous_reading, b.current_reading, b.units_consumed != null ? b.units_consumed : (Number(b.current_reading) - Number(b.previous_reading || 0)));
    const mainUnits = b.main_units != null ? b.main_units : (Number(b.current_reading) - Number(b.previous_reading || 0));
    const invUnits = b.inverter_units != null ? b.inverter_units : (Number(b.inverter_current_reading) - Number(b.inverter_previous_reading || 0));
    return line("Main meter", b.previous_reading, b.current_reading, mainUnits)
        + line("Inverter meter", b.inverter_previous_reading, b.inverter_current_reading, invUnits)
        + `<tr><td colspan="2" style="padding: 2px 0 6px 12px; color: #718096; font-size: 12px;">Total used: <strong style="color:#4a5568;">${n(b.units_consumed != null ? b.units_consumed : Number(mainUnits) + Number(invUnits))} units</strong></td></tr>`;
};

/** Small table of the earlier meter readings (previous -> current). */
const readingHistoryHtml = (b) => {
    const rows = b.reading_history || [];
    if (!rows.length) return "";
    const n = (v) => (v === null || v === undefined ? "-" : Number(v));
    const cell = "padding:6px 4px;border-top:1px solid #e8ecf1;font-size:12px;color:#4a5568;";
    return `
    <tr><td style="padding: 0 0 16px 0;">
        <p style="color:#000000;font-size:14px;font-weight:600;margin:0 0 6px 0;">Previous meter readings</p>
        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
            <tr><td style="${cell}font-weight:600;">Month</td><td style="${cell}font-weight:600;">Previous &rarr; Current</td><td style="${cell}font-weight:600;text-align:right;">Units</td></tr>
            ${rows.map(r => `<tr><td style="${cell}">${String(r.billing_month || "-").replace(/[^0-9-]/g, "")}</td><td style="${cell}">${n(r.previous_reading)} &rarr; ${n(r.current_reading)}${r.inverter_current_reading !== null ? `<br>Inverter: ${n(r.inverter_previous_reading)} &rarr; ${n(r.inverter_current_reading)}` : ""}</td><td style="${cell}text-align:right;">${n(r.units)}</td></tr>`).join("")}
        </table>
    </td></tr>`;
};

const buildBillContent = (billData, totalDue, partialAmount, qrCodeUrl, partialQrUrl, meterImageUrl, adminQrUrl, meterImageUrl2 = null) => {
    const fineAmount = parseFloat(billData.fine_amount) || 0;
    
    let meterHtml = '';
    if (meterImageUrl || meterImageUrl2) {
        const images = [];
        if (meterImageUrl) {
            images.push(`<img src="${meterImageUrl}" alt="Electricity Meter 1" style="max-width: 100%; max-height: 300px; border-radius: 8px; border: 1px solid #e8ecf1; margin: 4px;">`);
        }
        if (meterImageUrl2) {
            images.push(`<img src="${meterImageUrl2}" alt="Electricity Meter 2" style="max-width: 100%; max-height: 300px; border-radius: 8px; border: 1px solid #e8ecf1; margin: 4px;">`);
        }
        meterHtml = `
        <tr>
            <td style="padding: 0 40px 30px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                    <tr>
                        <td style="padding: 20px; text-align: center;">
                            <p style="color: #000000; font-size: 14px; font-weight: 600; margin: 0 0 12px 0;">⚡ Electricity Meter Image${images.length > 1 ? 's' : ''}</p>
                            ${images.join('')}
                        </td>
                    </tr>
                </table>
            </td>
        </tr>`;
    }

    const paymentDetailsHtml = `
        <tr>
            <td style="padding: 0 40px 30px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background:#f8faf5;border-radius:12px;border:1px solid #e8ecf1;">
                    <tr><td style="padding:24px;">
                        <p style="color:#000;font-size:16px;font-weight:600;margin:0 0 14px;">🏦 Payment Details</p>
                        <table width="100%" style="border-collapse:collapse;">
                            <tr><td style="padding:5px 0;color:#4a5568;">Bank Name</td><td style="padding:5px 0;text-align:right;font-weight:600;">${billData.payment_bank_name || '—'}</td></tr>
                            <tr><td style="padding:5px 0;color:#4a5568;">Account Holder</td><td style="padding:5px 0;text-align:right;font-weight:600;">${billData.payment_account_holder_name || '—'}</td></tr>
                            <tr><td style="padding:5px 0;color:#4a5568;">Account Number</td><td style="padding:5px 0;text-align:right;font-weight:600;">${billData.payment_account_number || '—'}</td></tr>
                            <tr><td style="padding:5px 0;color:#4a5568;">IFSC</td><td style="padding:5px 0;text-align:right;font-weight:600;">${billData.payment_ifsc_code || '—'}</td></tr>
                            ${billData.payment_upi_id ? `<tr><td style="padding:5px 0;color:#4a5568;">UPI ID</td><td style="padding:5px 0;text-align:right;font-weight:600;">${billData.payment_upi_id}</td></tr>` : ''}
                        </table>
                    </td></tr>
                </table>
            </td>
        </tr>`;

    const paymentDetailsQrHtml = billData.payment_details_qr ? `
        <tr>
            <td style="padding: 0 40px 30px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background:#f8faf5;border-radius:12px;border:1px solid #e8ecf1;">
                    <tr><td style="padding:24px;text-align:center;">
                        <p style="color:#000;font-size:14px;font-weight:600;margin:0 0 12px;">📱 Payment QR Code</p>
                        <div style="display:inline-block;background:#fff;border-radius:8px;padding:12px;border:1px solid #e8ecf1;"><img src="${billData.payment_details_qr}" alt="Payment QR" style="width:180px;height:180px;display:block;"></div>
                    </td></tr>
                </table>
            </td>
        </tr>` : '';

    let adminQrHtml = '';
    if (adminQrUrl) {
        adminQrHtml = `
        <tr>
            <td style="padding: 0 40px 30px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                    <tr>
                        <td style="padding: 30px; text-align: center;">
                            <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0;">📱 Admin Provided QR Code</p>
                            <div style="display: inline-block; background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                                <img src="${adminQrUrl}" alt="Admin QR Code" style="width: 200px; height: 200px; display: block; margin: 0 auto;">
                            </div>
                            <p style="color: #4a5568; font-size: 14px; margin-top: 12px; margin-bottom: 0;">
                                Scan this QR code to pay the full amount of <strong>₹${totalDue.toFixed(2)}</strong>
                            </p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>`;
    }

    let fullQrHtml = '';
    if (qrCodeUrl) {
        fullQrHtml = `
        <tr>
            <td style="padding: 0 40px 30px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                    <tr>
                        <td style="padding: 30px; text-align: center;">
                            <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0;">📱 Auto-Generated Payment QR</p>
                            <div style="display: inline-block; background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                                <img src="${qrCodeUrl}" alt="Payment QR Code" style="width: 200px; height: 200px; display: block; margin: 0 auto;">
                            </div>
                            <p style="color: #4a5568; font-size: 14px; margin-top: 12px; margin-bottom: 0;">
                                Scan this QR code to pay the full amount of <strong>₹${totalDue.toFixed(2)}</strong>
                            </p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>`;
    }

    let partialQrHtml = '';
    if (partialQrUrl) {
        partialQrHtml = `
        <tr>
            <td style="padding: 0 40px 30px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                    <tr>
                        <td style="padding: 30px; text-align: center;">
                            <p style="color: #000000; font-size: 14px; font-weight: 600; margin: 0 0 12px 0;">💳 Auto-Generated Partial Payment QR (50%)</p>
                            <div style="display: inline-block; background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                                <img src="${partialQrUrl}" alt="Partial Payment QR Code" style="width: 150px; height: 150px; display: block; margin: 0 auto;">
                            </div>
                            <p style="color: #4a5568; font-size: 13px; margin-top: 10px; margin-bottom: 0;">
                                Scan to pay 50% (<strong>₹${partialAmount.toFixed(2)}</strong>)
                            </p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>`;
    }

    return `
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            A new bill has been generated for your stay at <strong>${billData.pg_name}</strong>, Room <strong>${billData.room_number}</strong>.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0; text-align: center;">💰 Bill Details</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                            <table width="100%" style="border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Rent</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">${billData.rent_included !== undefined && Number(billData.rent_included) === 0 ? "Not included" : `₹${parseFloat(billData.rent_amount).toFixed(2)}`}</td>
                                </tr>${billData.rent_note ? `
                                <tr><td colspan="2" style="padding: 0 0 6px 0; color: #718096; font-size: 12px;">${String(billData.rent_note).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]))}</td></tr>` : ''}
                                ${parseFloat(billData.electricity_amount || 0) > 0 ? `
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Electricity</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">₹${parseFloat(billData.electricity_amount).toFixed(2)}</td>
                                </tr>${meterReadingsHtml(billData)}` : ''}
                                ${parseFloat(billData.maintenance_amount || 0) > 0 ? `
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Maintenance</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">₹${parseFloat(billData.maintenance_amount).toFixed(2)}</td>
                                </tr>` : ''}
                                ${parseFloat(billData.other_charges || 0) > 0 ? `
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Other Charges</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">₹${parseFloat(billData.other_charges).toFixed(2)}</td>
                                </tr>` : ''}
                                ${fineAmount > 0 ? `
                                <tr>
                                    <td style="padding: 6px 0; color: #e74c3c;">Late Fee</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #e74c3c;">₹${fineAmount.toFixed(2)}</td>
                                </tr>` : ''}
                                <tr>
                                    <td style="padding: 10px 0 0 0; border-top: 2px solid #e8ecf1; font-weight: 600; color: #000000;">Total Amount</td>
                                    <td style="padding: 10px 0 0 0; border-top: 2px solid #e8ecf1; text-align: right; font-weight: 700; color: #92C24A; font-size: 18px;">₹${totalDue.toFixed(2)}</td>
                                </tr>
                            </table>
                        </div>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    <tr>
        <td style="padding: 10px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%">
                <tr>
                    <td style="padding: 16px 20px; text-align: center;">
                        <p style="color: #4a5568; font-size: 14px; margin: 0 0 8px 0;">
                            <strong>📅 Valid Until:</strong> ${new Date(billData.valid_until).toLocaleString()}
                        </p>
                        <p style="color: #e74c3c; font-size: 13px; margin: 0;">
                            ⚠️ If not paid within 7 days, a late fee of ₹100 will be applied daily.
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    ${paymentDetailsHtml}
    ${paymentDetailsQrHtml}
    ${meterHtml}
    ${readingHistoryHtml(billData)}
    ${adminQrHtml}
    ${fullQrHtml}
    ${partialQrHtml}
    `;
};

/**
 * Build custom message content
 * @param {string} adminName - Admin name
 * @param {string} message - Message content
 * @param {string} pgName - PG name
 * @param {string} roomNumber - Room number
 * @param {number} totalDue - Total due amount
 * @param {string} qrCodeUrl - QR code URL
 * @param {string} adminQrUrl - Admin QR URL
 * @param {Date} qrExpiresAt - QR expiry date
 * @returns {string} - Custom message HTML content
 */
const buildCustomMessageContent = (adminName, message, pgName, roomNumber, totalDue, qrCodeUrl, adminQrUrl, qrExpiresAt) => {
    const formattedMessage = message.replace(/\n/g, '<br>');
    const expiryFormatted = qrExpiresAt ? new Date(qrExpiresAt).toLocaleString() : 'Not set';

    let adminQrHtml = '';
    if (adminQrUrl) {
        adminQrHtml = `
        <tr>
            <td style="padding: 0 40px 20px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                    <tr>
                        <td style="padding: 20px; text-align: center;">
                            <p style="color: #000000; font-size: 14px; font-weight: 600; margin: 0 0 12px 0;">📱 Admin Provided QR Code</p>
                            <img src="${adminQrUrl}" alt="Admin QR Code" style="max-width: 200px; height: auto; border-radius: 8px; border: 1px solid #e8ecf1;">
                        </td>
                    </tr>
                </table>
            </td>
        </tr>`;
    }

    let qrHtml = '';
    if (qrCodeUrl) {
        qrHtml = `
        <tr>
            <td style="padding: 0 40px 20px;">
                <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                    <tr>
                        <td style="padding: 20px; text-align: center;">
                            <p style="color: #000000; font-size: 14px; font-weight: 600; margin: 0 0 12px 0;">💳 Payment QR Code</p>
                            <img src="${qrCodeUrl}" alt="Payment QR Code" style="max-width: 200px; height: auto; border-radius: 8px; border: 1px solid #e8ecf1;">
                            <p style="color: #4a5568; font-size: 13px; margin-top: 8px; margin-bottom: 0;">
                                Amount Due: <strong>₹${totalDue.toFixed(2)}</strong>
                            </p>
                            <p style="color: #e74c3c; font-size: 12px; margin-top: 4px; margin-bottom: 0;">
                                ⚠️ This QR code is valid until <strong>${expiryFormatted}</strong>
                            </p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>`;
    }

    return `
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            You have received a message from <strong>${adminName}</strong> regarding your stay at <strong>${pgName || 'Livinkey'}</strong> (Room ${roomNumber || 'N/A'}).
        </td>
    </tr>
    <tr>
        <td style="padding: 10px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 20px;">
                        <p style="color: #000000; font-size: 14px; font-weight: 600; margin: 0 0 8px 0;">📝 Message</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                            <p style="color: #4a5568; font-size: 15px; line-height: 1.8; margin: 0; white-space: pre-wrap;">
                                ${formattedMessage}
                            </p>
                        </div>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    ${adminQrHtml}
    ${qrHtml}
    `;
};

/**
 * Build e-FRRO expiry content
 * @param {Object} tenantData - Tenant data
 * @param {number} daysUntilExpiry - Days until expiry
 * @param {string} urgencyColor - Color for urgency level
 * @returns {string} - e-FRRO expiry HTML content
 */
const buildEFRROExpiryContent = (tenantData, daysUntilExpiry, urgencyColor) => {
    const efrroRules = require('./efrro');
    const days = Number(daysUntilExpiry);
    const expired = days < 0;
    const expiryDate = tenantData.efrro_till
        ? new Date(tenantData.efrro_till).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
        : 'N/A';
    const headline = expired
        ? `Your e-FRRO ${efrroRules.when(days)} (on ${efrroRules.esc(expiryDate)}).`
        : `Your e-FRRO ${efrroRules.when(days)}.`;
    const remainingLabel = expired ? 'Days Overdue' : 'Days Remaining';
    const remainingValue = expired ? `${-days} day${-days === 1 ? '' : 's'}` : `${days} day${days === 1 ? '' : 's'}`;

    return `
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            <strong style="color: ${urgencyColor};">${headline}</strong>
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0; text-align: center;">📋 e-FRRO Details</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                            <table width="100%" style="border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">PG</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">${efrroRules.esc(tenantData.pg_name || 'N/A')}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Room</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">${efrroRules.esc(tenantData.room_number || 'N/A')}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Valid From</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">${tenantData.efrro_from ? new Date(tenantData.efrro_from).toLocaleDateString('en-IN') : 'N/A'}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Valid Till</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 600; color: ${urgencyColor};">${expiryDate}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">${remainingLabel}</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 700; color: ${urgencyColor}; font-size: 18px;">${remainingValue}</td>
                                </tr>
                            </table>
                        </div>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;
};

module.exports = {
    buildEmailTemplate,
    buildOTPContent,
    buildWelcomeContent,
    buildPasswordResetByAdminContent,
    buildBillContent,
    buildCustomMessageContent,
    buildEFRROExpiryContent
};