const { WEBSITE_URL, appDownloadLink } = require("../utils/links");
const transporter = require("../config/mail");
const { 
    buildEmailTemplate, 
    buildOTPContent, 
    buildWelcomeContent, 
    buildPasswordResetByAdminContent,
    buildBillContent,
    buildCustomMessageContent,
    buildEFRROExpiryContent 
} = require("../utils/email.template");

// ============ OTP EMAIL ============
const sendOTPEmail = async (email, otp, purpose = "Login") => {
    const content = buildOTPContent(otp, purpose);
    const html = buildEmailTemplate({
        title: `🔐 Livinkey ${purpose} Verification`,
        content,
        headerIcon: '🔐',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: `If you didn't request this code, please ignore this email. Your account remains secure.`,
        alertColor: '#92C24A',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `🔐 Livinkey ${purpose} Verification`,
        html
    });
};

// ============ PASSWORD RESET BY AN ADMINISTRATOR (new credentials) ============
const sendPasswordResetByAdminEmail = async (email, name, loginId, temporaryPassword, loginUrl = null) => {
    const html = buildEmailTemplate({
        title: '🔑 Your Livinkey password was reset',
        content: buildPasswordResetByAdminContent(name, loginId, temporaryPassword, loginUrl),
        headerIcon: '🔑',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'For your security, you will be asked to set a new password after you sign in.',
        alertColor: '#92C24A',
        footerText: 'This is an automated message, please do not reply.'
    });
    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: '🔑 Your Livinkey password was reset',
        html
    });
};

// ============ WELCOME ADMIN EMAIL ============
const sendWelcomeAdminEmail = async (email, name, temporaryPassword) => {
    const content = buildWelcomeContent(name, email, temporaryPassword);
    const html = buildEmailTemplate({
        title: '🎉 Welcome to Livinkey - Your Admin Account',
        content,
        headerIcon: '🎉',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'Login to your dashboard to manage tenants, guests, bills, and more. Explore the features and start managing your properties efficiently.',
        alertColor: '#92C24A',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: "🎉 Welcome to Livinkey - Your Admin Account",
        html
    });
};

// ============ WELCOME TENANT EMAIL ============
const sendWelcomeTenantEmail = async (email, name, role, password, pgName = null, roomNumber = null) => {
    const roleLabel = role === 'tenant' ? 'Tenant' : 'Guest';
    const extraFields = {};
    if (role === 'tenant') {
        if (pgName) extraFields['PG'] = pgName;
        if (roomNumber) extraFields['Room'] = roomNumber;
    }

    const content = buildWelcomeContent(name, email, password, extraFields);
    const html = buildEmailTemplate({
        title: `🎉 Welcome to Livinkey - Your ${roleLabel} Account`,
        content,
        headerIcon: '🏠',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        buttonUrl: appDownloadLink('welcome', 'email'),
        buttonText: 'Download the Livinkey app',
        alertMessage: `Download the Livinkey app to access your account, view your property details, and manage your stay.`,
        alertColor: '#92C24A',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `🎉 Welcome to Livinkey - Your ${roleLabel} Account`,
        html
    });
};

// ============ WELCOME GUEST EMAIL ============
const sendWelcomeGuestEmail = async (email, guestName, nationality, country_code, phone) => {
    const extraFields = {
        'Phone': `${country_code} ${phone}`,
        'Nationality': nationality
    };
    
    const content = buildWelcomeContent(guestName, email, '********', extraFields);
    const html = buildEmailTemplate({
        title: '🎉 Welcome to Livinkey - Your Guest Account',
        content,
        headerIcon: '🎉',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        buttonUrl: appDownloadLink('welcome', 'email'),
        buttonText: 'Download the Livinkey app',
        alertMessage: 'Login to your account to explore PGs, view ratings, and find the perfect place to stay.',
        alertColor: '#92C24A',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: "🎉 Welcome to Livinkey - Your Guest Account",
        html
    });
};

// ============ GUEST MESSAGE EMAIL ============
const sendGuestMessageEmail = async (email, guestName, adminName, message, subject = null) => {
    const formattedMessage = message.replace(/\n/g, '<br>');
    const emailSubject = subject || `📩 Message from Livinkey Admin`;

    const content = `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Hello ${guestName}!
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            You have received a message from <strong>${adminName}</strong> regarding your stay at Livinkey.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 12px 0; text-align: center;">📝 Message</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 20px; border: 1px solid #e8ecf1; min-height: 80px;">
                            <p style="color: #4a5568; font-size: 15px; line-height: 1.8; margin: 0; white-space: pre-wrap;">
                                ${formattedMessage}
                            </p>
                        </div>
                        <p style="color: #718096; font-size: 13px; margin-top: 12px; margin-bottom: 0; text-align: center;">
                            Sent on: ${new Date().toLocaleString()}
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;

    const html = buildEmailTemplate({
        title: emailSubject,
        content,
        headerIcon: '📩',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'If you have any questions, please reply to this email or contact the Livinkey support team.',
        alertColor: '#92C24A',
        footerText: 'This is an automated message from the Livinkey Management.'
    });

    await transporter.sendMail({
        from: `"Livinkey Admin" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: emailSubject,
        html
    });
};

// ============ PASSWORD RESET EMAIL ============
const sendPasswordResetEmail = async (email, name) => {
    const content = `
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            Hello <strong>${name}</strong>,
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center;">
            We received a request to reset your password for your Livinkey account.
            A verification code has been sent to your email to confirm your identity.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px; text-align: center;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0;">
                            Check your email for the OTP code
                        </p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 2px dashed #92C24A;">
                            <span style="color: #000000; font-size: 16px; font-weight: 500; font-family: 'Courier New', monospace;">
                                You will need to enter the OTP to proceed
                            </span>
                        </div>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;

    const html = buildEmailTemplate({
        title: '🔑 Password Reset Request - Livinkey',
        content,
        headerIcon: '🔑',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'If you didn\'t request this password reset, please ignore this email. Your account remains secure.',
        alertColor: '#e74c3c',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: "🔑 Password Reset Request - Livinkey",
        html
    });
};

// ============ BILL EMAIL ============
const sendBillEmail = async (email, tenantName, billData, qrCodeUrl, partialQrUrl, meterImageUrl = null, adminQrUrl = null, meterImageUrl2 = null) => {
    const totalAmount = parseFloat(billData.total_amount) || 0;
    const fineAmount = parseFloat(billData.fine_amount) || 0;
    const totalDue = totalAmount + fineAmount;
    const partialAmount = totalDue * 0.5;

    // Earlier readings are listed in the e-mail too, so the tenant can check the figures.
    let readingHistory = [];
    if (billData.tenant_id && billData.current_reading !== null && billData.current_reading !== undefined) {
        try {
            const MeterHistory = require("./meter.history.service");
            readingHistory = (await MeterHistory.forTenant(billData.tenant_id))
                .filter(r => Number(r.bill_id) !== Number(billData.id) && r.current_reading !== null)
                .slice(0, MeterHistory.HISTORY_LIMIT - 1);
        } catch (e) { console.error("Reading history for e-mail:", e.message); }
    }

    const content = buildBillContent({ ...billData, reading_history: readingHistory }, totalDue, partialAmount, qrCodeUrl, partialQrUrl, meterImageUrl, adminQrUrl, meterImageUrl2);
    
    const html = buildEmailTemplate({
        title: '📄 New Bill Generated - Livinkey',
        content: `
        <tr>
            <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
                Hello ${tenantName}!
            </td>
        </tr>
        ${content}
        `,
        headerIcon: '📄',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `📄 New Bill Generated - Livinkey`,
        html
    });
};

// ============ FINE NOTIFICATION EMAIL ============
const sendFineNotificationEmail = async (email, tenantName, billData, fineAmount, daysDelayed, hasPartialPayment, fullQrUrl, partialQrUrl, previousFineArg) => {
    const money = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const totalAmount = money(billData.total_amount);
    const paidAmount = money(billData.paid_amount);
    // The fine that is on the bill NOW. Never trust a missing value.
    const currentFine = money(fineAmount !== undefined && fineAmount !== null ? fineAmount : billData.fine_amount);
    // billData is normally re-read AFTER the fine was saved, so its fine_amount is the
    // new fine. The fine before this run must therefore be passed in explicitly.
    const previousFine = Math.min(
        money(previousFineArg !== undefined && previousFineArg !== null ? previousFineArg : 0),
        currentFine
    );
    const fineAdded = Math.max(currentFine - previousFine, 0);
    const newTotal = Math.max(totalAmount + currentFine - paidAmount, 0); // outstanding, after any payments
    const partialAmount = newTotal * 0.5;
    const daysOverdue = Math.max(parseInt(daysDelayed, 10) || 0, 0);
    const showPartial = !hasPartialPayment && partialQrUrl && newTotal > 0;

    const content = `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Hello ${tenantName}!
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            Your bill payment is <strong style="color: #e74c3c;">${daysOverdue} days overdue</strong>. A late payment fee has been applied.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0; text-align: center;">💰 Updated Bill Details</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                            <table width="100%" style="border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Original Bill Amount</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">₹${totalAmount.toFixed(2)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Previous Late Fees</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">₹${previousFine.toFixed(2)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #e74c3c; font-weight: 600;">New Late Fee Added</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 600; color: #e74c3c;">+ ₹${fineAdded.toFixed(2)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 10px 0 0 0; border-top: 2px solid #e8ecf1; font-weight: 600; color: #000000;">Total Amount Due</td>
                                    <td style="padding: 10px 0 0 0; border-top: 2px solid #e8ecf1; text-align: right; font-weight: 700; color: #e74c3c; font-size: 18px;">₹${newTotal.toFixed(2)}</td>
                                </tr>
                            </table>
                        </div>
                        <p style="color: #4a5568; font-size: 13px; margin-top: 12px; margin-bottom: 0; text-align: center;">
                            ${hasPartialPayment ? '⚠️ A partial payment has been received. The remaining balance must now be paid in full.' : '⚠️ A late fee is added for each day beyond the 7-day grace period.'}
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    ${fullQrUrl && newTotal > 0 ? `
    <tr>
        <td style="padding: 0 40px 20px;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px; text-align: center;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0;">📱 Scan to Pay Full Amount</p>
                        <div style="display: inline-block; background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                            <img src="${fullQrUrl}" alt="Payment QR Code" style="width: 200px; height: 200px; display: block; margin: 0 auto;">
                        </div>
                        <p style="color: #4a5568; font-size: 14px; margin-top: 12px; margin-bottom: 0;">
                            Scan this QR code to pay the outstanding amount of <strong>₹${newTotal.toFixed(2)}</strong>
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    ` : ''}
    ${showPartial ? `
    <tr>
        <td style="padding: 0 40px 20px;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px; text-align: center;">
                        <p style="color: #000000; font-size: 14px; font-weight: 600; margin: 0 0 12px 0;">💳 Partial Payment (50%)</p>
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
    </tr>
    ` : ''}
    `;

    const html = buildEmailTemplate({
        title: '⚠️ Late Payment Fee Applied - Livinkey',
        content,
        headerIcon: '⚠️',
        headerLabel: 'Livinkey',
        headerColor: '#e74c3c',
        alertMessage: 'Please pay your outstanding bill as soon as possible to avoid additional late fees. New QR codes have been generated with the updated total amount.',
        alertColor: '#e74c3c',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `⚠️ Late Payment Fee Applied - Livinkey`,
        html
    });
};

// ============ CUSTOM BILL MESSAGE EMAIL ============
const sendCustomBillMessageEmail = async (email, tenantName, adminName, subject, message, qrCodeUrl, adminQrUrl, totalDue, pgName, roomNumber, qrExpiresAt) => {
    const content = buildCustomMessageContent(adminName, message, pgName, roomNumber, totalDue, qrCodeUrl, adminQrUrl, qrExpiresAt);
    
    const html = buildEmailTemplate({
        title: `📩 ${subject}`,
        content,
        headerIcon: '📩',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        footerText: 'This is an automated message from the Livinkey Management.'
    });

    await transporter.sendMail({
        from: `"Livinkey Admin" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `📩 ${subject}`,
        html
    });
};

// ============ CASH PAYMENT OTP EMAIL ============
const sendCashPaymentOTPEmail = async (email, tenantName, otp, amount, pgName, roomNumber) => {
    amount = Number(amount) || 0;
    const content = `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Cash Payment Verification
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            Hello <strong>${tenantName}</strong>,
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center;">
            A cash payment of <strong>₹${amount.toFixed(2)}</strong> for your stay at <strong>${pgName || 'Livinkey'}</strong> (Room ${roomNumber || 'N/A'}) is being processed.
            Please give the code below to the Livinkey staff member who is collecting your cash, so they can record the payment.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px; text-align: center;">
                        <div style="background: #ffffff; border-radius: 8px; padding: 20px; border: 2px dashed #92C24A;">
                            <span style="font-size: 48px; font-weight: 700; letter-spacing: 16px; color: #000000; font-family: 'Courier New', monospace;">
                                ${otp}
                            </span>
                        </div>
                        <p style="color: #4a5568; font-size: 14px; margin-top: 16px; margin-bottom: 0;">
                            This OTP expires in <strong style="color: #e74c3c;">5 minutes</strong>
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;

    const html = buildEmailTemplate({
        title: '🔐 Cash Payment Verification OTP - Livinkey',
        content,
        headerIcon: '🔐',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'Give this code to the Livinkey staff member who is collecting your cash payment. Do not share it with anyone else.',
        alertColor: '#e74c3c',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey Admin" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `🔐 Cash Payment Verification OTP - Livinkey`,
        html
    });
};

// ============ PAYMENT LINK EMAIL ============
const sendPaymentLinkEmail = async (email, tenantName, billData, paymentOptions, orderData) => {
    const totalDue = Math.max(
        parseFloat(billData.total_amount) + parseFloat(billData.fine_amount || 0) -
        parseFloat(billData.paid_amount || 0),
        0
    );

    const content = `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Hello ${tenantName}!
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            Your payment link is ready for <strong>${billData.pg_name}</strong>, Room <strong>${billData.room_number}</strong>.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0; text-align: center;">💰 Payment Details</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                            <table width="100%" style="border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Amount Due</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 700; color: #000000; font-size: 18px;">₹${totalDue.toFixed(2)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">PG</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">${billData.pg_name}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Room</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">${billData.room_number}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Transaction ID</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000; font-family: monospace;">${paymentOptions.transaction_id}</td>
                                </tr>
                            </table>
                        </div>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    ${paymentOptions.qr_code ? `
    <tr>
        <td style="padding: 0 40px 20px;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px; text-align: center;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0;">📱 Scan to Pay</p>
                        <div style="display: inline-block; background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                            <img src="${paymentOptions.qr_code}" alt="Payment QR Code" style="width: 200px; height: 200px; display: block; margin: 0 auto;">
                        </div>
                        <p style="color: #4a5568; font-size: 13px; margin-top: 10px; margin-bottom: 0;">
                            Scan with any UPI app (PhonePe, Paytm, Google Pay)
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>` : ''}
    <tr>
        <td style="padding: 0 40px 20px;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%">
                <tr>
                    <td style="padding: 10px; text-align: center;">
                        <p style="color: #4a5568; font-size: 14px; margin: 0 0 10px 0;">
                            <strong>📱 Pay in the Livinkey app</strong>
                        </p>
                        <p style="color: #4a5568; font-size: 13px; margin: 0 0 14px 0;">
                            Open the app, go to <strong>Payments</strong> and tap <strong>Pay now</strong> to pay with PhonePe, Google Pay, Paytm or any UPI app.
                        </p>
                        <a href="${appDownloadLink("bill_email", "email")}" target="_blank" style="display: inline-block; background: #92C24A; color: #000000; padding: 10px 22px; border-radius: 8px; text-decoration: none; font-weight: 700; font-size: 14px;">
                            Open Livinkey
                        </a>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;

    const html = buildEmailTemplate({
        title: '💳 Payment Link - Livinkey',
        content,
        headerIcon: '💳',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'Your payment is processed securely through encrypted channels. All transactions are protected.',
        alertColor: '#92C24A',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey Payments" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `💳 Payment Link - Livinkey`,
        html
    });
};

// ============ E-FRRO EXPIRY TENANT EMAIL ============
const sendEFRROExpiryTenantEmail = async (email, tenantName, tenantData) => {
    const efrroRules = require('../utils/efrro');
    const days = Number(tenantData.days_until_expiry);
    const expired = days < 0;
    const today = days === 0;

    let urgencyColor = '#e67e22';
    let urgencyLevel = '⚠️';
    if (expired || today || days <= 7) {
        urgencyColor = '#e74c3c';
        urgencyLevel = expired ? '🚨 EXPIRED' : '🚨 URGENT';
    } else if (days <= 14) {
        urgencyColor = '#e67e22';
        urgencyLevel = '🔴 Soon';
    }

    const subject = expired
        ? `🚨 Your e-FRRO has expired (${efrroRules.when(days)})`
        : today
            ? '🚨 Your e-FRRO expires today'
            : `⚠️ e-FRRO Expiry Alert - ${days} day${days === 1 ? '' : 's'} remaining`;

    const content = buildEFRROExpiryContent(tenantData, days, urgencyColor);

    const html = buildEmailTemplate({
        title: subject,
        content: `
        <tr>
            <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
                Hello ${efrroRules.esc(tenantName)}!
            </td>
        </tr>
        ${content}
        `,
        headerIcon: urgencyLevel,
        headerLabel: 'Livinkey',
        headerColor: urgencyColor,
        alertMessage: expired
            ? 'Your e-FRRO has expired. Please renew it immediately to avoid legal complications, and contact the Livinkey admin for help with the renewal process.'
            : 'Please renew your e-FRRO before the expiry date to avoid any legal complications. Contact the Livinkey admin for assistance with the renewal process.',
        alertColor: urgencyColor,
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject,
        html
    });
};

// ============ E-FRRO EXPIRY ADMIN EMAIL ============
// `tenants` = every active international tenant that is expired, expires today or expires within 30 days.
const sendEFRROExpiryAdminEmail = async (adminEmail, adminName, tenants) => {
    const efrroRules = require('../utils/efrro');
    const list = [...tenants].sort((a, b) => Number(a.days_until_expiry) - Number(b.days_until_expiry));
    const expiredCount = list.filter((t) => Number(t.days_until_expiry) < 0).length;
    const soonCount = list.length - expiredCount;

    const styleFor = (days) => {
        if (days < 0) return { color: '#b91c1c', badge: '⛔ EXPIRED' };
        if (days <= 7) return { color: '#e74c3c', badge: '🚨 URGENT' };
        if (days <= 14) return { color: '#e67e22', badge: '🔴 Soon' };
        return { color: '#92C24A', badge: '🟡 Upcoming' };
    };

    let tenantRows = '';
    list.forEach((tenant, index) => {
        const days = Number(tenant.days_until_expiry);
        const { color, badge } = styleFor(days);
        tenantRows += `
            <tr style="${index % 2 === 0 ? 'background: #f8faf5;' : ''}">
                <td style="padding: 10px 8px; color: #000000; font-weight: 500;">${efrroRules.esc(tenant.full_name)}</td>
                <td style="padding: 10px 8px; color: #4a5568;">${efrroRules.esc(tenant.pg_name || 'N/A')}</td>
                <td style="padding: 10px 8px; color: #4a5568;">${efrroRules.esc(tenant.room_number || 'N/A')}</td>
                <td style="padding: 10px 8px; color: #4a5568;">${efrroRules.esc(tenant.email)}</td>
                <td style="padding: 10px 8px; color: #4a5568;">${efrroRules.esc(tenant.phone || 'N/A')}</td>
                <td style="padding: 10px 8px; text-align: center; color: ${color}; font-weight: 600;">${efrroRules.shortLabel(days)}</td>
                <td style="padding: 10px 8px; text-align: center;"><span style="background: ${color}; color: #ffffff; padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 600;">${badge}</span></td>
            </tr>
        `;
    });

    const summary = [
        expiredCount ? `<strong style="color: #b91c1c;">${expiredCount} tenant(s) already have an EXPIRED e-FRRO</strong>` : '',
        soonCount ? `<strong style="color: #e67e22;">${soonCount} tenant(s)</strong> have an e-FRRO expiring within the next 30 days` : ''
    ].filter(Boolean).join(' and ');

    const content = `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Hello ${efrroRules.esc(adminName)}!
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            ${summary}. Please review the list below and take appropriate action.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 20px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0; text-align: center;">📋 e-FRRO Expiry List</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 10px; border: 1px solid #e8ecf1; overflow-x: auto;">
                            <table width="100%" style="border-collapse: collapse; font-size: 13px;">
                                <thead>
                                    <tr style="background: #92C24A; color: #ffffff;">
                                        <th style="padding: 10px 8px; text-align: left;">Name</th>
                                        <th style="padding: 10px 8px; text-align: left;">PG</th>
                                        <th style="padding: 10px 8px; text-align: left;">Room</th>
                                        <th style="padding: 10px 8px; text-align: left;">Email</th>
                                        <th style="padding: 10px 8px; text-align: left;">Phone</th>
                                        <th style="padding: 10px 8px; text-align: center;">e-FRRO</th>
                                        <th style="padding: 10px 8px; text-align: center;">Status</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${tenantRows}
                                </tbody>
                            </table>
                        </div>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;

    const subject = expiredCount
        ? `🚨 e-FRRO Alert - ${expiredCount} expired, ${soonCount} expiring soon`
        : `🚨 e-FRRO Expiry Alert - ${list.length} tenant(s) expiring soon`;

    const html = buildEmailTemplate({
        title: subject,
        content,
        headerIcon: '🚨',
        headerLabel: 'Livinkey',
        headerColor: '#e74c3c',
        alertMessage: `
            <strong>Recommended Actions:</strong><br>
            • Contact tenants with an <strong style="color: #b91c1c;">expired</strong> e-FRRO or <strong style="color: #e74c3c;">7 or fewer days</strong> remaining immediately<br>
            • Assist tenants with the e-FRRO renewal process<br>
            • Verify updated e-FRRO documents after renewal<br>
            • Update the system with new e-FRRO expiry dates (reminders stop once the date is updated)
        `,
        alertColor: '#e74c3c',
        footerText: 'This is an automated system alert.'
    });

    await transporter.sendMail({
        from: `"Livinkey System" <${process.env.EMAIL_USER}>`,
        to: adminEmail,
        subject,
        html
    });
};


// ============================================================
// NEW: Maintenance Completion Reminder Email
// ============================================================
const sendMaintenanceCompletionReminder = async (email, tenantName, requestData) => {
    const content = `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Hello ${tenantName}!
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            We noticed your maintenance request for <strong>${requestData.issue_type}</strong> 
            at <strong>${requestData.pg_name || 'Livinkey'}</strong> (Room ${requestData.room_number || 'N/A'}) 
            is still in progress.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px; text-align: center;">
                        <div style="background: #ffffff; border-radius: 8px; padding: 20px; border: 2px dashed #92C24A;">
                            <span style="font-size: 24px; font-weight: 700; color: #000000; font-family: 'Courier New', monospace;">
                                🔧 Is your maintenance completed?
                            </span>
                        </div>
                        <p style="color: #4a5568; font-size: 14px; margin-top: 16px; margin-bottom: 0;">
                            Please open the Livinkey app and mark your maintenance request as <strong style="color: #92C24A;">completed</strong> 
                            if the work has been finished.
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    <tr>
        <td style="padding: 10px 0; text-align: center;">
            <a href="${WEBSITE_URL}" target="_blank" style="display: inline-block; background-color: #92C24A; color: #000000; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 700; font-size: 15px;">
                Open Maintenance
            </a>
        </td>
    </tr>
    `;

    const html = buildEmailTemplate({
        title: '🔧 Is Your Maintenance Completed?',
        content,
        headerIcon: '🔧',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'If the maintenance work is not yet complete, please contact your admin. If it is complete, mark it as done in the app.',
        alertColor: '#e67e22',
        footerText: 'This is an automated reminder, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `🔧 Is Your Maintenance Completed? - Livinkey`,
        html
    });
};

/**
 * Send fine adjusted email to tenant
 */
const sendFineAdjustedEmail = async (email, tenantName, billData, oldFine, newFine, reason) => {
    const money = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const totalAmount = money(billData.total_amount);
    const paidAmount = money(billData.paid_amount);
    oldFine = money(oldFine);
    newFine = money(newFine);
    const rawDue = totalAmount + newFine - paidAmount;
    const newTotalDue = Math.max(rawDue, 0);
    const reductionAmount = Math.max(oldFine - newFine, 0);
    const safeReason = reason ? String(reason).replace(/</g, '&lt;').replace(/>/g, '&gt;') : '';

    const content = `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Hello ${tenantName}!
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            Your late fee has been adjusted by the admin.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 16px 0; text-align: center;">💰 Fine Adjustment Details</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 16px; border: 1px solid #e8ecf1;">
                            <table width="100%" style="border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Original Bill Amount</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #000000;">₹${totalAmount.toFixed(2)}</td>
                                </tr>
                                ${paidAmount > 0 ? `<tr>
                                    <td style="padding: 6px 0; color: #2ecc71;">Already Paid</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #2ecc71;">- ₹${paidAmount.toFixed(2)}</td>
                                </tr>` : ''}
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">Previous Late Fee</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: #e74c3c;">₹${oldFine.toFixed(2)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #2ecc71; font-weight: 600;">Reduction</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 600; color: #2ecc71;">- ₹${reductionAmount.toFixed(2)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #4a5568;">New Late Fee</td>
                                    <td style="padding: 6px 0; text-align: right; font-weight: 500; color: ${newFine === 0 ? '#2ecc71' : '#e67e22'};">₹${newFine.toFixed(2)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 10px 0 0 0; border-top: 2px solid #e8ecf1; font-weight: 600; color: #000000;">${newTotalDue === 0 ? 'Balance Due' : 'New Total Due'}</td>
                                    <td style="padding: 10px 0 0 0; border-top: 2px solid #e8ecf1; text-align: right; font-weight: 700; color: #92C24A; font-size: 18px;">₹${newTotalDue.toFixed(2)}</td>
                                </tr>
                            </table>
                        </div>
                        ${safeReason ? `
                        <div style="background: #f8faf5; border-radius: 8px; padding: 12px 16px; margin-top: 12px;">
                            <span style="font-size: 13px; color: #666; font-weight: 500;">Reason for adjustment:</span>
                            <p style="font-size: 13px; color: #555; margin-top: 4px;">${safeReason}</p>
                        </div>` : ''}
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    `;

    const html = buildEmailTemplate({
        title: '💰 Late Fee Adjusted - Livinkey',
        content,
        headerIcon: '💰',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'Please check your updated bill in the Livinkey app. Your QR codes have been regenerated with the new outstanding amount.',
        alertColor: '#92C24A',
        footerText: 'This is an automated message, please do not reply.'
    });

    await transporter.sendMail({
        from: `"Livinkey" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `💰 Late Fee Adjusted - Livinkey`,
        html
    });
};

/**
 * Send custom admin notification email to tenant
 */
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Escape, keep line breaks, and turn bare http(s) URLs into real, clickable links. */
const linkifyHtml = (text) => escHtml(text)
    .replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" target="_blank" style="color:#4d7c0f;word-break:break-all;">${u}</a>`)
    .replace(/\n/g, '<br>');

const sendCustomAdminNotificationEmail = async (email, tenantName, title, message, adminName, opts = {}) => {
    const { ctaUrl = null, ctaLabel = null, footerNote = null } = opts || {};
    const formattedMessage = linkifyHtml(message);
    const safeTitle = escHtml(title);
    const button = ctaUrl
        ? `<a href="${escHtml(ctaUrl)}" target="_blank" style="display: inline-block; background-color: #92C24A; color: #000000; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 700; font-size: 15px;">${escHtml(ctaLabel || 'Open in app')}</a>`
        : '';
    const weakFooter = footerNote
        ? `<tr><td style="padding: 6px 0 0; text-align: center; color: #a0aec0; font-size: 12px;">(${escHtml(footerNote)})</td></tr>`
        : '';

    const content = `
    <tr>
        <td style="color: #000000; font-size: 24px; font-weight: 600; padding-bottom: 8px; text-align: center;">
            Hello ${escHtml(tenantName)}!
        </td>
    </tr>
    <tr>
        <td style="color: #4a5568; font-size: 16px; line-height: 1.6; text-align: center; padding-bottom: 10px;">
            You have received a new message from <strong>${escHtml(adminName)}</strong>.
        </td>
    </tr>
    <tr>
        <td style="padding: 20px 0;">
            <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: #f8faf5; border-radius: 12px; border: 1px solid #e8ecf1;">
                <tr>
                    <td style="padding: 30px;">
                        <p style="color: #000000; font-size: 16px; font-weight: 600; margin: 0 0 12px 0; text-align: center;">📢 ${safeTitle}</p>
                        <div style="background: #ffffff; border-radius: 8px; padding: 20px; border: 1px solid #e8ecf1; min-height: 80px;">
                            <p style="color: #4a5568; font-size: 15px; line-height: 1.8; margin: 0;">
                                ${formattedMessage}
                            </p>
                        </div>
                        <p style="color: #718096; font-size: 13px; margin-top: 12px; margin-bottom: 0; text-align: center;">
                            Sent on: ${new Date().toLocaleString('en-IN', { timeZone: process.env.APP_TIMEZONE || 'Asia/Kolkata' })}
                        </p>
                    </td>
                </tr>
            </table>
        </td>
    </tr>
    <tr>
        <td style="padding: 10px 0; text-align: center;">
            ${button}
        </td>
    </tr>
    ${weakFooter}
    `;

    const html = buildEmailTemplate({
        title: `📢 ${safeTitle}`,
        content,
        headerIcon: '📢',
        headerLabel: 'Livinkey',
        headerColor: '#92C24A',
        alertMessage: 'This is an official message from the Livinkey admin team. Please read carefully.',
        alertColor: '#3498db',
        footerText: 'This is an automated message from the Livinkey Management.'
    });

    await transporter.sendMail({
        from: `"Livinkey Admin" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: `📢 ${title}`,
        html
    });
};

// ============ TENANT STAY EXPIRY EMAILS ============
const sendTenantStayExpiryEmail = async (email, tenantName, pgName, endDate) => {
    const content = `
      <tr><td style="color:#000;font-size:22px;font-weight:600;padding-bottom:10px;text-align:center;">Stay Period Ending Soon</td></tr>
      <tr><td style="color:#4a5568;font-size:16px;line-height:1.7;text-align:center;">Hello <strong>${tenantName}</strong>, your agreed stay at <strong>${pgName || 'Livinkey'}</strong> will end in one month, on <strong>${endDate}</strong>, as per your agreement.</td></tr>
      <tr><td style="color:#4a5568;font-size:16px;line-height:1.7;text-align:center;padding-top:10px;">If you need an extension, please contact the Super Admin before your agreement ends.</td></tr>`;
    const html = buildEmailTemplate({ title:'🏠 Livinkey Stay Period Ending Soon', content, headerIcon:'🏠', headerLabel:'Livinkey', headerColor:'#92C24A', alertMessage:'Please contact the Super Admin if you require an extension.', alertColor:'#e67e22', footerText:'This is an automated message, please do not reply.' });
    await transporter.sendMail({ from:`"Livinkey" <${process.env.EMAIL_USER}>`, to:email, subject:'🏠 Livinkey - Your Stay Period Ends in One Month', html });
};

// One e-mail per room: room = { pgName, roomNumber, totalTenants, tenants: [{ name, phone, endDate }] }
const sendAdminStayExpiryEmail = async (email, adminName, room) => {
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const rows = room.tenants.map((t, i) => `
      <tr><td style="color:#4a5568;font-size:15px;line-height:1.6;text-align:center;padding-top:8px;">${i + 1}. <strong>${esc(t.name)}</strong> · ${esc(t.phone)} · ends <strong>${esc(t.endDate)}</strong></td></tr>`).join('');
    const content = `
      <tr><td style="color:#000;font-size:22px;font-weight:600;padding-bottom:10px;text-align:center;">Room Stay Expiry Alert</td></tr>
      <tr><td style="color:#4a5568;font-size:16px;line-height:1.7;text-align:center;">Hello <strong>${esc(adminName)}</strong>, <strong>${esc(room.pgName)}</strong>, Room <strong>${esc(room.roomNumber)}</strong><br>Tenants in room: ${room.totalTenants}, stay ending: ${room.tenants.length}</td></tr>${rows}
      <tr><td style="color:#4a5568;font-size:16px;line-height:1.7;text-align:center;padding-top:10px;">Please contact them if an extension is required.</td></tr>`;
    const html = buildEmailTemplate({ title:'⚠️ Livinkey Room Stay Expiry', content, headerIcon:'⚠️', headerLabel:'Livinkey Admin', headerColor:'#92C24A', alertMessage:'Review the tenant agreements and extension requests if applicable.', alertColor:'#e67e22', footerText:'This is an automated message from Livinkey.' });
    await transporter.sendMail({ from:`"Livinkey Admin" <${process.env.EMAIL_USER}>`, to:email, subject:`⚠️ Livinkey - ${room.pgName} Room ${room.roomNumber} Stay Ending Soon`, html });
};

module.exports = {
    sendOTPEmail,
    sendPasswordResetByAdminEmail,
    sendWelcomeAdminEmail,
    sendWelcomeTenantEmail,
    sendWelcomeGuestEmail,
    sendGuestMessageEmail,
    sendPasswordResetEmail,
    sendBillEmail,
    sendFineNotificationEmail,
    sendFineAdjustedEmail,
    sendCustomBillMessageEmail,
    sendCashPaymentOTPEmail,
    sendPaymentLinkEmail,
    sendEFRROExpiryTenantEmail,
    sendEFRROExpiryAdminEmail,
    sendMaintenanceCompletionReminder,
    sendCustomAdminNotificationEmail,
    sendTenantStayExpiryEmail,
    sendAdminStayExpiryEmail
};