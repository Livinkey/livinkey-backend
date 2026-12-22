const db = require("../config/db");
const TenantDocumentModel = require("../models/tenant.document.model");
const TenantModel = require("../models/tenant.model");
const { uploadFile, deleteFile } = require("./upload.service");
const { INTERNATIONAL_DOCUMENTS, NATIONAL_DOCUMENTS, VEHICLE_DOCUMENTS, VEHICLE_DOCUMENT_KEYS, DOCUMENT_TYPES, LEGACY_ALIASES } = require("../config/document.types");
const fs = require('fs');
const path = require('path');
const os = require('os');
const axios = require('axios');
const { fetchDocumentFile } = require('./document.file.service');
const JSZip = require('jszip'); // Using JSZip instead of archiver

// Get required documents based on tenant residency
const getRequiredDocuments = (residency) => {
    if (residency === 'international') {
        return INTERNATIONAL_DOCUMENTS;
    } else {
        return NATIONAL_DOCUMENTS;
    }
};

// Tell admins a document needs review (in-app bell; shows as NEW in the Documents page)
const notifyAdminsOfUpload = async (tenant, label, document, isReupload) => {
    try {
        const NotificationService = require("./notification.service");
        await NotificationService.sendNotificationToAllAdmins('DOCUMENT_UPLOADED', {
            title: isReupload ? 'Document re-uploaded' : 'New document to review',
            message: `${tenant.full_name} uploaded ${label}${tenant.pg_name ? ' (' + tenant.pg_name + ')' : ''}. Please review it.`,
            entity_id: document ? document.id : null,
            entity_type: 'document',
            link: '/documents'
        });
    } catch (e) { console.error('Document upload notification failed:', e.message); }
};

const reviewDocument = async (documentId, action, note, admin, { waitForScan = true } = {}) => {
    if (!['approve', 'reject'].includes(action)) throw new Error('Choose approve or reject.');
    const doc = await TenantDocumentModel.getDocumentById(documentId);
    if (!doc) throw new Error('Document not found');
    const cleanNote = note ? String(note).trim().slice(0, 500) : null;
    if (action === 'reject' && !cleanNote) throw new Error('Please tell the tenant why the document was rejected.');
    // A decision is final: approved documents stay approved, rejected ones are removed.
    if (doc.review_status === 'approved') throw new Error('This document is already approved.');
    const status = action === 'approve' ? 'approved' : 'rejected';
    const label = (DOCUMENT_TYPES[doc.document_type] || {}).label || doc.document_type;
    if (action === 'approve') {
        await TenantDocumentModel.setReview(documentId, status, cleanNote, admin.id);
    } else {
        // Rejected files are deleted automatically (storage + database); the tenant is told why and re-uploads.
        if (doc.document_public_id) {
            try { await deleteFile(doc.document_public_id, doc.document_resource_type); }
            catch (e) { console.error('Rejected document file cleanup failed:', e.message); }
        }
        const conn = await db.getConnection();
        try { await TenantDocumentModel.deleteDocument(conn, documentId, doc.tenant_id); }
        finally { conn.release(); }
    }
    try {
        const tenantNotifs = require('./tenant.notification.service');
        await tenantNotifs.sendTenantNotification(doc.tenant_id, action === 'approve' ? 'DOCUMENT_APPROVED' : 'DOCUMENT_REJECTED', {
            title: action === 'approve' ? 'Document approved' : 'Document needs attention',
            message: action === 'approve' ? `Your ${label} has been approved.` : `Your ${label} was rejected: ${cleanNote} Please upload it again.`,
            entity_id: action === 'approve' ? doc.id : null, entity_type: 'document', link: '/documents'
        });
    } catch (e) { console.error('Document review notification failed:', e.message); }
    // An approved e-FRRO sets the tenant's validity dates by itself. A failure here never undoes the approval.
    let efrro = null;
    if (action === 'approve' && doc.document_type === 'efrro') {
        try {
            efrro = await require('./efrro.dates.service').startScan(documentId, waitForScan ? {} : { waitMs: 0 });
        } catch (e) { console.error('e-FRRO date reading could not start:', e.message); }
    }
    return { id: doc.id, review_status: status, review_note: cleanNote, tenant_id: doc.tenant_id, label, removed: action === 'reject', efrro };
};

// Upload document
const uploadDocument = async (tenantId, documentType, file) => {
    const connection = await db.getConnection();

    try {
        await connection.beginTransaction();

        // Check if tenant exists
        const tenant = await TenantModel.findById(tenantId);
        if (!tenant) {
            throw new Error("Tenant not found");
        }

        // Validate document type: residency docs OR vehicle docs
        const isVehicleDoc = VEHICLE_DOCUMENT_KEYS.includes(documentType);
        const allowedDocuments = getRequiredDocuments(tenant.residency);
        const documentDefinition = isVehicleDoc
            ? VEHICLE_DOCUMENTS.find(doc => doc.key === documentType)
            : allowedDocuments.find(doc => doc.key === documentType);
        if (!documentDefinition || !DOCUMENT_TYPES[documentType]) {
            throw new Error("Invalid document type for this tenant");
        }

        // Vehicle docs only allowed when tenant has toggled has_vehicle
        if (isVehicleDoc) {
            const [rows] = await connection.execute(
                `SELECT has_vehicle FROM tenant_details WHERE tenant_id = ? LIMIT 1`,
                [tenantId]
            );
            if (!rows.length || !rows[0].has_vehicle) {
                throw new Error("Enable 'Has Vehicle' in your profile before uploading vehicle documents");
            }
        }

        // The agreement has several pages, so it must be ONE PDF (the upload middleware has already
        // replaced the declared mimetype with the real one, read from the file's magic bytes).
        if (documentDefinition.pdfOnly && (!file || file.mimetype !== 'application/pdf')) {
            throw new Error(`The ${documentDefinition.label} has more than one page, so please upload it as a single PDF file.`);
        }

        // Check if document already exists (an old single-sided Aadhaar upload counts as the front)
        let existing = await TenantDocumentModel.getDocumentsByTenantAndType(tenantId, documentType);
        if (!existing && LEGACY_ALIASES[documentType]) {
            existing = await TenantDocumentModel.getDocumentsByTenantAndType(tenantId, LEGACY_ALIASES[documentType]);
        }
        let replacedOld = null;
        let isRenewal = false;
        if (existing) {
            if (existing.review_status === 'rejected') {
                replacedOld = existing; // tenant is re-uploading a rejected document
            } else if (existing.review_status === 'approved' && documentType === 'efrro') {
                // An approved e-FRRO can be replaced only AFTER it has expired. The old one stays on file.
                const renewal = await require('./efrro.dates.service').renewalState(tenantId, existing);
                if (!renewal.allowed) throw new Error(renewal.message);
                isRenewal = true;
            } else if (existing.review_status === 'approved') {
                throw new Error(`"${documentDefinition.label}" is already approved. Contact the office if it needs to change.`);
            } else {
                throw new Error(`"${documentDefinition.label}" is already uploaded and waiting for review.`);
            }
        }

        // Upload to Cloudinary
        const uploadResult = await uploadFile(
            file,
            `livinkey/tenants/${tenantId}/documents`
        );

        if (!uploadResult) {
            throw new Error("Failed to upload document");
        }

        // Create document record
        if (replacedOld) {
            await TenantDocumentModel.deleteDocument(connection, replacedOld.id, tenantId);
        }
        const documentId = await TenantDocumentModel.createDocument(connection, {
            review_status: 'pending',
            uploaded_by_type: 'tenant',
            tenant_id: tenantId,
            document_type: documentType,
            document_url: uploadResult.secure_url,
            document_public_id: uploadResult.public_id,
            document_resource_type: uploadResult.resource_type || 'image',
            original_name: file.originalname,
            file_size: file.size
        });

        await connection.commit();

        if (replacedOld && replacedOld.document_public_id) {
            deleteFile(replacedOld.document_public_id, replacedOld.document_resource_type).catch(() => {});
        }
        const document = await TenantDocumentModel.getDocumentById(documentId);
        notifyAdminsOfUpload(tenant, documentDefinition.label, document, !!replacedOld || isRenewal).catch(() => {});
        return document;

    } catch (error) {
        await connection.rollback();
        console.error("Upload Document Error:", error);
        throw error;

    } finally {
        connection.release();
    }
};

// Get all documents for a tenant. `forTenant` = the list the tenant's own app shows.
const getTenantDocuments = async (tenantId, { forTenant = false } = {}) => {
    const documents = await TenantDocumentModel.getDocumentsByTenant(tenantId);
    const tenant = await TenantModel.findById(tenantId);
    
    if (!tenant) {
        throw new Error("Tenant not found");
    }

    // Get required documents based on residency
    const requiredDocs = getRequiredDocuments(tenant.residency);
    
    // Check which documents are uploaded
    const uploadedTypes = documents.map(doc => doc.document_type);
    
    const documentStatus = requiredDocs.map(doc => {
        const legacyKey = LEGACY_ALIASES[doc.key];
        const found = documents.find(d => d.document_type === doc.key)
            || (legacyKey ? documents.find(d => d.document_type === legacyKey) : null)
            || null;
        return {
            ...doc,
            uploaded: uploadedTypes.includes(doc.key) || !!found,
            document: found
        };
    });

    // An expired e-FRRO is listed as "to be uploaded" for the tenant, so the upload button comes back.
    // The released app builds its cards from uploaded_documents, so the expired file must leave that list too.
    // Nothing is deleted: the office still sees every e-FRRO.
    let visibleDocuments = documents;
    if (forTenant) {
        const newestEfrro = documents.find(d => d.document_type === 'efrro'); // the list is newest first
        visibleDocuments = documents.filter(d => d.document_type !== 'efrro' || d === newestEfrro);
        const item = documentStatus.find(d => d.key === 'efrro');
        if (item && item.document && item.document.review_status === 'approved') {
            const renewal = await require('./efrro.dates.service').renewalState(tenant.id, item.document);
            if (renewal.allowed) {
                visibleDocuments = documents.filter(d => d.document_type !== 'efrro');
                Object.assign(item, { uploaded: false, document: null, expired: true, can_reupload: true, expired_on: renewal.till, previous_document: item.document });
            }
        }
    }

    return {
        tenant: {
            id: tenant.id,
            full_name: tenant.full_name,
            residency: tenant.residency,
            pg_name: tenant.pg_name,
            room_number: tenant.room_number
        },
        documents: documentStatus,
        uploaded_documents: visibleDocuments
    };
};

// Get document by ID
const getDocumentById = async (documentId) => {
    return await TenantDocumentModel.getDocumentById(documentId);
};

// Delete document (for tenant - only if they have uploaded it)
const deleteDocumentByTenant = async (documentId, tenantId) => {
    const connection = await db.getConnection();

    try {
        await connection.beginTransaction();

        const document = await TenantDocumentModel.getDocumentById(documentId);
        if (!document) {
            throw new Error("Document not found");
        }

        if (document.tenant_id !== parseInt(tenantId)) {
            throw new Error("Unauthorized: Document does not belong to this tenant");
        }

        // Delete from Cloudinary
        if (document.document_public_id) {
            try {
                await deleteFile(document.document_public_id, document.document_resource_type);
            } catch (error) {
                console.error("Failed to delete from Cloudinary:", error);
            }
        }

        // Delete from database
        const deleted = await TenantDocumentModel.deleteDocument(connection, documentId, tenantId);
        
        await connection.commit();
        return deleted > 0;

    } catch (error) {
        await connection.rollback();
        console.error("Delete Document Error:", error);
        throw error;

    } finally {
        connection.release();
    }
};

// Admin delete document
const deleteDocumentByAdmin = async (documentId) => {
    const connection = await db.getConnection();

    try {
        await connection.beginTransaction();

        const document = await TenantDocumentModel.getDocumentById(documentId);
        if (!document) {
            throw new Error("Document not found");
        }

        // Delete from Cloudinary
        if (document.document_public_id) {
            try {
                await deleteFile(document.document_public_id, document.document_resource_type);
            } catch (error) {
                console.error("Failed to delete from Cloudinary:", error);
            }
        }

        // Delete from database
        const deleted = await TenantDocumentModel.deleteDocument(connection, documentId);
        
        await connection.commit();
        return deleted > 0;

    } catch (error) {
        await connection.rollback();
        console.error("Admin Delete Document Error:", error);
        throw error;

    } finally {
        connection.release();
    }
};

// Admin delete all documents for a tenant
const deleteAllDocumentsByAdmin = async (tenantId) => {
    const connection = await db.getConnection();

    try {
        await connection.beginTransaction();

        // Get all documents for tenant
        const documents = await TenantDocumentModel.getDocumentsByTenant(tenantId);
        
        // Delete from Cloudinary
        for (const doc of documents) {
            if (doc.document_public_id) {
                try {
                    await deleteFile(doc.document_public_id, doc.document_resource_type);
                } catch (error) {
                    console.error("Failed to delete from Cloudinary:", error);
                }
            }
        }

        // Delete from database
        const deleted = await TenantDocumentModel.deleteAllDocumentsByTenant(connection, tenantId);
        
        await connection.commit();
        return deleted;

    } catch (error) {
        await connection.rollback();
        console.error("Admin Delete All Documents Error:", error);
        throw error;

    } finally {
        connection.release();
    }
};

// Admin get documents with filters
const getDocumentsAdmin = async (filters = {}) => {
    return await TenantDocumentModel.getDocumentsWithFilters(filters);
};

// Get document types by residency
const getDocumentTypesByResidency = (residency) => {
    return getRequiredDocuments(residency);
};

// ============================================================
// FIXED: Download multiple documents as zip - Using JSZip
// ============================================================
const downloadDocumentsAsZip = async (documentIds) => {
    try {
        const documents = [];
        for (const id of documentIds) {
            const doc = await TenantDocumentModel.getDocumentById(id);
            if (doc) {
                documents.push(doc);
            }
        }

        if (documents.length === 0) {
            throw new Error("No documents found to download");
        }

        // Create a new JSZip instance
        const zip = new JSZip();

        let addedCount = 0;

        // Download each document and add to zip
        for (const doc of documents) {
            try {
                // Get file extension from URL
                // Fetched server-side (signed / authenticated fallbacks) so PDFs are included too.
                const file = await fetchDocumentFile(doc);
                const extension = file.ext;
                const fileName = `${doc.tenant_name || 'tenant'}_${doc.document_type || 'document'}_${doc.id}.${extension}`;
                const response = { data: file.buffer };

                // Add the file to the zip
                zip.file(fileName, response.data);
                addedCount++;
                
            } catch (error) {
                console.error(`Failed to download document ${doc.id}:`, error.message);
                // Continue with other documents
            }
        }

        if (addedCount === 0) {
            throw new Error("Failed to download any documents");
        }

        // Generate the zip file
        const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });

        // Save to temp file
        const tempDir = os.tmpdir();
        const zipFileName = `documents_${Date.now()}.zip`;
        const zipFilePath = path.join(tempDir, zipFileName);
        
        fs.writeFileSync(zipFilePath, zipBuffer);

        return zipFilePath;

    } catch (error) {
        console.error("Download Documents Error:", error);
        throw error;
    }
};

// Alternative: Return zip as buffer directly (for streaming response)
const downloadDocumentsAsZipBuffer = async (documentIds) => {
    try {
        const documents = [];
        for (const id of documentIds) {
            const doc = await TenantDocumentModel.getDocumentById(id);
            if (doc) {
                documents.push(doc);
            }
        }

        if (documents.length === 0) {
            throw new Error("No documents found to download");
        }

        const zip = new JSZip();
        let addedCount = 0;

        for (const doc of documents) {
            try {
                // Fetched server-side (signed / authenticated fallbacks) so PDFs are included too.
                const file = await fetchDocumentFile(doc);
                const extension = file.ext;
                const fileName = `${doc.tenant_name || 'tenant'}_${doc.document_type || 'document'}_${doc.id}.${extension}`;
                const response = { data: file.buffer };

                zip.file(fileName, response.data);
                addedCount++;
                
            } catch (error) {
                console.error(`Failed to download document ${doc.id}:`, error.message);
            }
        }

        if (addedCount === 0) {
            throw new Error("Failed to download any documents");
        }

        return await zip.generateAsync({ type: 'nodebuffer' });

    } catch (error) {
        console.error("Download Documents Error:", error);
        throw error;
    }
};

/**
 * Get vehicle status + documents for a tenant
 */
const getVehicleStatus = async (tenantId) => {
    const connection = await db.getConnection();
    try {
        const [details] = await connection.execute(
            `SELECT has_vehicle, vehicle_number FROM tenant_details WHERE tenant_id = ? LIMIT 1`,
            [tenantId]
        );
        const hasVehicle = details.length ? !!details[0].has_vehicle : false;
        const vehicleNumber = details.length ? (details[0].vehicle_number || null) : null;

        const documents = await TenantDocumentModel.getDocumentsByTenant(tenantId);
        const vehicleDocs = documents.filter(d => VEHICLE_DOCUMENT_KEYS.includes(d.document_type));
        const uploadedTypes = vehicleDocs.map(d => d.document_type);

        const documentStatus = VEHICLE_DOCUMENTS.map(doc => ({
            ...doc,
            uploaded: uploadedTypes.includes(doc.key),
            document: vehicleDocs.find(d => d.document_type === doc.key) || null
        }));

        const allRequiredUploaded = documentStatus.every(d => d.uploaded) && !!vehicleNumber;

        return {
            has_vehicle: hasVehicle,
            vehicle_number: vehicleNumber,
            documents: documentStatus,
            uploaded_documents: vehicleDocs,
            complete: hasVehicle ? allRequiredUploaded : true
        };
    } finally {
        connection.release();
    }
};

/**
 * Toggle has_vehicle and optionally set vehicle_number
 */
const updateVehicleInfo = async (tenantId, { has_vehicle, vehicle_number }) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        // Ensure tenant_details row exists
        const [existing] = await connection.execute(
            `SELECT tenant_id FROM tenant_details WHERE tenant_id = ? LIMIT 1`,
            [tenantId]
        );
        if (!existing.length) {
            await connection.execute(
                `INSERT INTO tenant_details (tenant_id, has_vehicle, vehicle_number) VALUES (?, ?, ?)`,
                [tenantId, has_vehicle ? 1 : 0, vehicle_number || null]
            );
        } else {
            if (typeof has_vehicle !== 'undefined' && typeof vehicle_number !== 'undefined') {
                await connection.execute(
                    `UPDATE tenant_details SET has_vehicle = ?, vehicle_number = ? WHERE tenant_id = ?`,
                    [has_vehicle ? 1 : 0, vehicle_number || null, tenantId]
                );
            } else if (typeof has_vehicle !== 'undefined') {
                await connection.execute(
                    `UPDATE tenant_details SET has_vehicle = ? WHERE tenant_id = ?`,
                    [has_vehicle ? 1 : 0, tenantId]
                );
            } else if (typeof vehicle_number !== 'undefined') {
                await connection.execute(
                    `UPDATE tenant_details SET vehicle_number = ? WHERE tenant_id = ?`,
                    [vehicle_number || null, tenantId]
                );
            }
        }

        // If turning OFF vehicle, do NOT auto-delete docs (admin must delete)
        await connection.commit();
        return await getVehicleStatus(tenantId);
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
};

module.exports = {
    reviewDocument,
    uploadDocument,
    getTenantDocuments,
    getDocumentById,
    deleteDocumentByTenant,
    deleteDocumentByAdmin,
    deleteAllDocumentsByAdmin,
    getDocumentsAdmin,
    getDocumentTypesByResidency,
    getRequiredDocuments,
    downloadDocumentsAsZip,
    downloadDocumentsAsZipBuffer,
    getVehicleStatus,
    updateVehicleInfo,
    VEHICLE_DOCUMENTS,
    VEHICLE_DOCUMENT_KEYS
};