const pgService = require("../services/pg.service");
const { cleanCity } = require("../utils/city");

// =============================================
// PG Controller - Request/Response Handling
// =============================================

/** Rent / security may be 0 or any positive amount; only blank or negative values are rejected. */
const isAmount = (v) => v !== undefined && v !== null && String(v).trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0;

const createPG = async (req, res) => {
    try {
        const {
            name,
            location,
            city,
            number_of_floors,
            rent,
            security_fee,
            payment_bank_name,
            payment_account_holder_name,
            payment_account_number,
            payment_ifsc_code,
            payment_upi_id,
            tenant_agreement_enabled,
            tenant_agreement_text,
            amenities,
            floors
        } = req.body;

        // Validation
        if (!name || !location || !number_of_floors) {
            return res.status(400).json({
                success: false,
                message: "Name, location and number_of_floors are required."
            });
        }

        if (!isAmount(rent)) {
            return res.status(400).json({
                success: false,
                message: "Rent is required (0 or more)."
            });
        }

        if (!payment_bank_name?.trim() || !payment_account_holder_name?.trim() || !payment_account_number?.trim() || !payment_ifsc_code?.trim()) {
            return res.status(400).json({
                success: false,
                message: "Bank Name, Account Holder Name, Account Number and IFSC are required for PG payment details."
            });
        }

        let parsedAmenities = amenities;
        let parsedFloors = floors;

        if (typeof amenities === 'string') {
            try {
                parsedAmenities = JSON.parse(amenities);
            } catch (e) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid amenities format"
                });
            }
        }

        if (typeof floors === 'string') {
            try {
                parsedFloors = JSON.parse(floors);
            } catch (e) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid floors format"
                });
            }
        }

        if (!parsedFloors || !Array.isArray(parsedFloors) || parsedFloors.length === 0) {
            return res.status(400).json({
                success: false,
                message: "At least one floor is required"
            });
        }

        let emptyFloorFound = false;
        let emptyFloorNumber = null;

        for (const floor of parsedFloors) {
            if (!floor.floor_number && floor.floor_number !== 0) {
                return res.status(400).json({
                    success: false,
                    message: "Each floor must have a floor_number"
                });
            }

            if (!floor.rooms || !Array.isArray(floor.rooms) || floor.rooms.length === 0) {
                emptyFloorFound = true;
                emptyFloorNumber = floor.floor_number || 'unknown';
                break;
            }

            for (const room of floor.rooms) {
                if (!room.room_number) {
                    return res.status(400).json({
                        success: false,
                        message: `Room on floor ${floor.floor_number} is missing a room_number`
                    });
                }
                if (!room.capacity || room.capacity < 1) {
                    return res.status(400).json({
                        success: false,
                        message: `Room ${room.room_number} on floor ${floor.floor_number} must have a capacity of at least 1`
                    });
                }
            }
        }

        if (emptyFloorFound) {
            return res.status(400).json({
                success: false,
                message: `Floor ${emptyFloorNumber} must have at least one room`
            });
        }

        const pgData = {
            name,
            location,
            // Left undefined when a client does not send it, so an update keeps the saved city.
            city: city === undefined ? undefined : cleanCity(city),
            number_of_floors: parseInt(number_of_floors),
            rent: parseFloat(rent),
            security_fee: parseFloat(security_fee) || 0,
            payment_bank_name: payment_bank_name.trim(),
            payment_account_holder_name: payment_account_holder_name.trim(),
            payment_account_number: payment_account_number.trim(),
            payment_ifsc_code: payment_ifsc_code.trim().toUpperCase(),
            payment_upi_id: payment_upi_id?.trim() || null,
            tenant_agreement_enabled: tenant_agreement_enabled === undefined || tenant_agreement_enabled === '' ? true : (tenant_agreement_enabled === true || tenant_agreement_enabled === 'true' || tenant_agreement_enabled === '1'),
            tenant_agreement_text: tenant_agreement_text?.trim() || null,
            amenities: parsedAmenities || [],
            floors: parsedFloors,
            created_by: req.admin.id
        };

        const files = {
            images: req.files?.images || [],
            paymentQr: req.files?.paymentQr || []
        };

        if (files.images.length > 5) {
            return res.status(400).json({
                success: false,
                message: "Maximum 5 images allowed"
            });
        }

        const pg = await pgService.createPG(pgData, files);

        return res.status(201).json({
            success: true,
            message: "PG created successfully",
            data: pg
        });

    } catch (error) {
        console.error("Create PG Error:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

const getAllPGs = async (req, res) => {
    try {
        const { search, is_active } = req.query;
        const isActive = is_active !== undefined ? parseInt(is_active) : null;

        const pgs = await pgService.getAllPGs(search, isActive);

        return res.status(200).json({
            success: true,
            count: pgs.length,
            data: pgs
        });

    } catch (error) {
        console.error("Get All PGs Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const getPGStats = async (req, res) => {
    try {
        const stats = await pgService.getPGStats();

        return res.status(200).json({
            success: true,
            data: stats
        });

    } catch (error) {
        console.error("Get PG Stats Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const getPGById = async (req, res) => {
    try {
        const { id } = req.params;

        const pg = await pgService.getPGById(id);

        if (!pg) {
            return res.status(404).json({
                success: false,
                message: "PG not found"
            });
        }

        return res.status(200).json({
            success: true,
            data: pg
        });

    } catch (error) {
        console.error("Get PG By ID Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

// ============================================
// FIXED: updatePG - With validation and safe update
// ============================================
const updatePG = async (req, res) => {
    try {
        const { id } = req.params;
        const {
            name,
            location,
            city,
            number_of_floors,
            rent,
            security_fee,
            payment_bank_name,
            payment_account_holder_name,
            payment_account_number,
            payment_ifsc_code,
            payment_upi_id,
            tenant_agreement_enabled,
            tenant_agreement_text,
            amenities,
            floors,
            remove_qr
        } = req.body;

        if (!name || !location || !number_of_floors) {
            return res.status(400).json({
                success: false,
                message: "Name, location and number_of_floors are required."
            });
        }

        if (!isAmount(rent)) {
            return res.status(400).json({
                success: false,
                message: "Rent is required (0 or more)."
            });
        }

        if (!payment_bank_name?.trim() || !payment_account_holder_name?.trim() || !payment_account_number?.trim() || !payment_ifsc_code?.trim()) {
            return res.status(400).json({
                success: false,
                message: "Bank Name, Account Holder Name, Account Number and IFSC are required for PG payment details."
            });
        }

        let parsedAmenities = amenities;
        let parsedFloors = floors;

        if (typeof amenities === 'string') {
            try {
                parsedAmenities = JSON.parse(amenities);
            } catch (e) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid amenities format"
                });
            }
        }

        if (typeof floors === 'string') {
            try {
                parsedFloors = JSON.parse(floors);
            } catch (e) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid floors format"
                });
            }
        }

        if (!parsedFloors || !Array.isArray(parsedFloors) || parsedFloors.length === 0) {
            return res.status(400).json({
                success: false,
                message: "At least one floor is required"
            });
        }

        // Validate floor structure
        for (const floor of parsedFloors) {
            if (!floor.floor_number && floor.floor_number !== 0) {
                return res.status(400).json({
                    success: false,
                    message: "Each floor must have a floor_number"
                });
            }
            if (!floor.rooms || !Array.isArray(floor.rooms) || floor.rooms.length === 0) {
                return res.status(400).json({
                    success: false,
                    message: `Floor ${floor.floor_number} must have at least one room`
                });
            }
            for (const room of floor.rooms) {
                if (!room.room_number) {
                    return res.status(400).json({
                        success: false,
                        message: `Room on floor ${floor.floor_number} is missing a room_number`
                    });
                }
                if (!room.capacity || room.capacity < 1) {
                    return res.status(400).json({
                        success: false,
                        message: `Room ${room.room_number} on floor ${floor.floor_number} must have a capacity of at least 1`
                    });
                }
            }
        }

        const pgData = {
            name,
            location,
            // Left undefined when a client does not send it, so an update keeps the saved city.
            city: city === undefined ? undefined : cleanCity(city),
            number_of_floors: parseInt(number_of_floors),
            rent: parseFloat(rent),
            security_fee: parseFloat(security_fee) || 0,
            payment_bank_name: payment_bank_name.trim(),
            payment_account_holder_name: payment_account_holder_name.trim(),
            payment_account_number: payment_account_number.trim(),
            payment_ifsc_code: payment_ifsc_code.trim().toUpperCase(),
            payment_upi_id: payment_upi_id?.trim() || null,
            tenant_agreement_enabled: tenant_agreement_enabled === undefined || tenant_agreement_enabled === '' ? true : (tenant_agreement_enabled === true || tenant_agreement_enabled === 'true' || tenant_agreement_enabled === '1'),
            tenant_agreement_text: tenant_agreement_text?.trim() || null,
            amenities: parsedAmenities || [],
            floors: parsedFloors,
            remove_qr: remove_qr === true || remove_qr === 'true'
        };

        const files = {
            images: req.files?.images || [],
            paymentQr: req.files?.paymentQr || []
        };

        if (files.images.length > 5) {
            return res.status(400).json({
                success: false,
                message: "Maximum 5 images allowed"
            });
        }

        const pg = await pgService.updatePG(id, pgData, files);

        return res.status(200).json({
            success: true,
            message: "PG updated successfully",
            data: pg
        });

    } catch (error) {
        console.error("Update PG Error:", error);
        
        // Return a user-friendly error message
        const errorMessage = error.message || "Internal server error";
        
        return res.status(400).json({
            success: false,
            message: errorMessage,
            // Include additional data if available
            data: error.details || null
        });
    }
};

// ============================================
// FIXED: deletePG - Check for tenants before deletion
// ============================================
const deletePG = async (req, res) => {
    try {
        const { id } = req.params;

        const pg = await pgService.getPGById(id);
        if (!pg) {
            return res.status(404).json({
                success: false,
                message: "PG not found"
            });
        }

        // Check if PG has active tenants (additional check before service)
        const connection = await require("../config/db").getConnection();
        const [tenants] = await connection.execute(
            `
            SELECT COUNT(*) as count
            FROM tenant_details td
            INNER JOIN rooms r ON td.room_id = r.id
            INNER JOIN floors f ON r.floor_id = f.id
            WHERE f.pg_id = ?
            `,
            [id]
        );
        connection.release();

        if (parseInt(tenants[0]?.count || 0) > 0) {
            return res.status(400).json({
                success: false,
                message: "Cannot delete PG with active tenants. Please relocate or deactivate all tenants first."
            });
        }

        await pgService.deletePG(id);

        return res.status(200).json({
            success: true,
            message: "PG deleted successfully"
        });

    } catch (error) {
        console.error("Delete PG Error:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

const togglePGStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { is_active } = req.body;

        if (is_active === undefined) {
            return res.status(400).json({
                success: false,
                message: "is_active is required"
            });
        }

        const result = await pgService.togglePGStatus(id, parseInt(is_active));

        if (result === 0) {
            return res.status(404).json({
                success: false,
                message: "PG not found"
            });
        }

        return res.status(200).json({
            success: true,
            message: `PG ${is_active ? 'activated' : 'deactivated'} successfully`
        });

    } catch (error) {
        console.error("Toggle PG Status Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const updateRoomCapacity = async (req, res) => {
    try {
        const roomId = parseInt(req.params.roomId, 10);
        if (!roomId) return res.status(400).json({ success: false, message: "Invalid room." });
        const data = await pgService.updateRoomCapacity(roomId, req.body.capacity);
        try {
            await require("../services/activity.log.service").adminAction(req, "room_capacity_updated", "pgs", {
                entityType: "room", entityId: roomId, metadata: { room: data.room_number, from: data.previous_capacity, to: data.capacity }
            });
        } catch (_) {}
        return res.json({ success: true, message: `Room ${data.room_number} now allows ${data.capacity} tenant${data.capacity === 1 ? '' : 's'}.`, data });
    } catch (error) {
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error("Update room capacity error:", error);
        return res.status(500).json({ success: false, message: "Could not update the room." });
    }
};

module.exports = {
    updateRoomCapacity,
    createPG,
    getAllPGs,
    getPGStats,
    getPGById,
    updatePG,
    deletePG,
    togglePGStatus
};