const PgOfferModel = require("../models/pg.offer.model");
const db = require("../config/db");
const ensurePgCitySchema = require("../config/pg.city.schema");

// ------------------------------------------------------------------
// Room counts shown to visitors / guests.
// Admins can switch on "manual room counts" for a PG (PGs -> rooms button);
// then the numbers they typed are shown instead of the live data.
// ------------------------------------------------------------------
const REAL_VACANT_SQL = `COALESCE((
    SELECT COUNT(*)
    FROM floors f
    JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1
    LEFT JOIN room_occupancy ro ON r.id = ro.room_id
    WHERE f.pg_id = p.id AND COALESCE(ro.occupied_count, 0) = 0
), 0)`;

function applyRoomDisplay(pg) {
    const manual = Number(pg.manual_rooms_enabled) === 1 && pg.manual_total_rooms !== null && pg.manual_total_rooms !== undefined
        && pg.manual_vacant_rooms !== null && pg.manual_vacant_rooms !== undefined;
    const realTotal = parseInt(pg.total_rooms) || 0;
    const realVacant = parseInt(pg.real_vacant_rooms) || 0;
    pg.real_total_rooms = realTotal;
    pg.rooms_manual = manual;
    if (manual) {
        pg.total_rooms = Math.max(0, parseInt(pg.manual_total_rooms) || 0);
        pg.vacant_rooms = Math.min(pg.total_rooms, Math.max(0, parseInt(pg.manual_vacant_rooms) || 0));
    } else {
        pg.total_rooms = realTotal;
        pg.vacant_rooms = realVacant;
    }
    delete pg.manual_rooms_enabled; delete pg.manual_total_rooms; delete pg.manual_vacant_rooms; delete pg.real_vacant_rooms;
    return manual;
}

function statusFor(pg, totalCapacity, totalOccupied, manual) {
    if (manual) {
        if (pg.total_rooms > 0) {
            if (pg.vacant_rooms <= 0) return 'Full Occupied';
            if (pg.vacant_rooms >= pg.total_rooms) return 'Vacant';
            return 'Partially Occupied';
        }
        return 'Vacant';
    }
    if (totalCapacity > 0) {
        if (totalOccupied === 0) return 'Vacant';
        if (totalOccupied >= totalCapacity) return 'Full Occupied';
        return 'Partially Occupied';
    }
    return 'Vacant';
}

// ============================================================
// FIXED: Get all PGs with combined feedbacks (public + tenant)
// ============================================================
exports.getAllPGs = async (req, res) => {
    try {
        const { 
            status, 
            search, 
            min_rent, 
            max_rent, 
            amenities,
            min_rating,
            max_rating 
        } = req.query;

        const connection = db; // pool: acquires + releases per query, can never leak
        await ensurePgCitySchema();

        // ============================================================
        // FIXED: Use COALESCE with CASE statement instead of NULLIF
        // ============================================================
        let query = `
            SELECT 
                p.id,
                p.name,
                p.location,
                p.city,
                p.rent,
                p.security_fee,
                p.number_of_floors,
                p.is_active,
                p.created_at,
                p.manual_rooms_enabled,
                p.manual_total_rooms,
                p.manual_vacant_rooms,
                ${REAL_VACANT_SQL} as real_vacant_rooms,
                COALESCE((
                    SELECT COUNT(DISTINCT r.id) 
                    FROM floors f 
                    JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1 
                    WHERE f.pg_id = p.id
                ), 0) as total_rooms,
                COALESCE((
                    SELECT SUM(r.capacity) 
                    FROM floors f 
                    JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1 
                    WHERE f.pg_id = p.id
                ), 0) as total_capacity,
                COALESCE((
                    SELECT SUM(ro.occupied_count) 
                    FROM floors f 
                    JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1 
                    JOIN room_occupancy ro ON r.id = ro.room_id
                    WHERE f.pg_id = p.id
                ), 0) as total_occupied,
                -- ============================================================
                -- FIXED: Combine ratings using CASE to avoid division by zero
                -- ============================================================
                ROUND(
                    CASE 
                        WHEN 
                            COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) + 
                            COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0) > 0
                        THEN
                            (
                                COALESCE((SELECT AVG(tf.overall_rating) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) * 
                                COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) +
                                COALESCE((SELECT AVG(pf.overall_rating) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0) * 
                                COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0)
                            ) / 
                            (
                                COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) + 
                                COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0)
                            )
                        ELSE 0
                    END,
                    1
                ) as overall_rating,
                COALESCE((
                    SELECT COUNT(*) 
                    FROM tenant_feedbacks tf 
                    WHERE tf.pg_id = p.id
                ), 0) + COALESCE((
                    SELECT COUNT(*) 
                    FROM public_feedbacks pf 
                    WHERE pf.pg_id = p.id
                ), 0) as total_reviews,
                COALESCE((
                    SELECT GROUP_CONCAT(DISTINCT pa.amenity_name) 
                    FROM pg_amenities pa 
                    WHERE pa.pg_id = p.id
                ), '') as amenity_names,
                (
                    SELECT image_url 
                    FROM pg_images 
                    WHERE pg_id = p.id 
                    ORDER BY display_order ASC 
                    LIMIT 1
                ) as cover_image
            FROM pgs p
            WHERE p.is_active = 1
        `;

        const params = [];

        if (search) {
            query += ` AND (p.name LIKE ? OR p.location LIKE ? OR p.city LIKE ?)`;
            const searchPattern = `%${search}%`;
            params.push(searchPattern, searchPattern, searchPattern);
        }

        // ?city=Delhi  (omit, or "all", for every city)
        const city = String(req.query.city || "").trim();
        if (city && city.toLowerCase() !== "all") {
            query += ` AND LOWER(TRIM(p.city)) = LOWER(?)`;
            params.push(city);
        }

        if (min_rent) {
            query += ` AND p.rent >= ?`;
            params.push(parseFloat(min_rent));
        }

        if (max_rent) {
            query += ` AND p.rent <= ?`;
            params.push(parseFloat(max_rent));
        }

        if (amenities) {
            const amenityList = amenities.split(',').map(a => a.trim());
            const placeholders = amenityList.map(() => '?').join(',');
            query += ` AND p.id IN (
                SELECT pg_id FROM pg_amenities 
                WHERE amenity_name IN (${placeholders})
                GROUP BY pg_id 
                HAVING COUNT(DISTINCT amenity_name) = ?
            )`;
            params.push(...amenityList, amenityList.length);
        }

        query += ` GROUP BY p.id, p.name, p.location, p.city, p.rent, p.security_fee, p.number_of_floors, p.is_active, p.created_at, p.manual_rooms_enabled, p.manual_total_rooms, p.manual_vacant_rooms`;

        const havingClauses = [];

        // Status filtering happens after rows are shaped (so manual room counts are respected)

        if (min_rating) {
            havingClauses.push(` 
                ROUND(
                    CASE 
                        WHEN 
                            COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) + 
                            COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0) > 0
                        THEN
                            (
                                COALESCE((SELECT AVG(tf.overall_rating) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) * 
                                COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) +
                                COALESCE((SELECT AVG(pf.overall_rating) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0) * 
                                COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0)
                            ) / 
                            (
                                COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) + 
                                COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0)
                            )
                        ELSE 0
                    END,
                    1
                ) >= ?
            `);
            params.push(parseFloat(min_rating));
        }

        if (max_rating) {
            havingClauses.push(` 
                ROUND(
                    CASE 
                        WHEN 
                            COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) + 
                            COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0) > 0
                        THEN
                            (
                                COALESCE((SELECT AVG(tf.overall_rating) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) * 
                                COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) +
                                COALESCE((SELECT AVG(pf.overall_rating) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0) * 
                                COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0)
                            ) / 
                            (
                                COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) + 
                                COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0)
                            )
                        ELSE 0
                    END,
                    1
                ) <= ?
            `);
            params.push(parseFloat(max_rating));
        }

        if (havingClauses.length > 0) {
            query += ` HAVING ` + havingClauses.join(' AND ');
        }

        query += ` ORDER BY p.is_active DESC, overall_rating DESC, p.name ASC`;

        const [rows] = await connection.execute(query, params);

        let vacantCount = 0;
        // One query for all images (was one query per PG)
        const imagesByPg = {};
        if (rows.length) {
            const [allImages] = await connection.query(
                `SELECT pg_id, image_url, display_order FROM pg_images WHERE pg_id IN (?) ORDER BY display_order ASC`,
                [rows.map(r => r.id)]
            );
            for (const im of allImages) {
                (imagesByPg[im.pg_id] = imagesByPg[im.pg_id] || []).push({ image_url: im.image_url, display_order: im.display_order });
            }
        }
        const offersByPg = await PgOfferModel.liveForPgs(rows.map(r => r.id)).catch(() => ({}));
        for (const pg of rows) {
            pg.offers = offersByPg[pg.id] || [];
            pg.has_offer = pg.offers.length > 0;
            pg.best_offer = pg.offers[0] || null;
            const images = imagesByPg[pg.id] || [];
            
            const totalCapacity = parseInt(pg.total_capacity) || 0;
            const totalOccupied = parseInt(pg.total_occupied) || 0;
            const manualRooms = applyRoomDisplay(pg);
            const statusText = statusFor(pg, totalCapacity, totalOccupied, manualRooms);

            if (statusText === 'Vacant') {
                vacantCount++;
            }
            
            pg.amenity_names = pg.amenity_names ? pg.amenity_names.split(',') : [];
            pg.images = images;
            pg.occupancy_percentage = totalCapacity > 0 ? Math.round((totalOccupied / totalCapacity) * 100) : 0;
            pg.status_text = statusText;
            pg.total_capacity = totalCapacity;
            pg.total_occupied = totalOccupied;
            pg.rent = parseFloat(pg.rent) || 0;
            pg.security_fee = parseFloat(pg.security_fee) || 0;
            pg.overall_rating = parseFloat(pg.overall_rating) || 0;
            pg.total_reviews = parseInt(pg.total_reviews) || 0;
        }


        let outRows = rows;
        if (status) {
            const want = { vacant: 'Vacant', full_occupied: 'Full Occupied', partial_occupied: 'Partially Occupied' }[status];
            if (want) {
                outRows = rows.filter(r => r.status_text === want);
                vacantCount = outRows.filter(r => r.status_text === 'Vacant').length;
            }
        }

        return res.json({
            success: true,
            count: outRows.length,
            vacant_count: vacantCount,
            data: outRows
        });

    } catch (error) {
        console.error("Get All PGs Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

// Cities that have at least one active PG, for the city filter.  GET /api/public/pgs/cities
exports.getPGCities = async (req, res) => {
    try {
        await ensurePgCitySchema();
        const [rows] = await db.query(
            `SELECT MIN(TRIM(city)) AS city, COUNT(*) AS pg_count FROM pgs
              WHERE is_active = 1 AND city IS NOT NULL AND TRIM(city) <> ''
              GROUP BY LOWER(TRIM(city)) ORDER BY pg_count DESC, city ASC`
        );
        res.json({ success: true, data: rows.map(r => ({ city: r.city, pg_count: Number(r.pg_count) })) });
    } catch (error) {
        console.error("Get PG cities error:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
};

// ============================================================
// FIXED: Get PG Details with combined feedbacks (public + tenant)
// ============================================================
exports.getPGDetails = async (req, res) => {
    try {
        const { id } = req.params;

        const connection = db; // pool: acquires + releases per query, can never leak
        await ensurePgCitySchema();

        const [pgRows] = await connection.execute(
            `
            SELECT 
                p.id,
                p.name,
                p.location,
                p.city,
                p.rent,
                p.security_fee,
                p.number_of_floors,
                p.is_active,
                p.created_at,
                p.updated_at,
                p.manual_rooms_enabled,
                p.manual_total_rooms,
                p.manual_vacant_rooms,
                ${REAL_VACANT_SQL} as real_vacant_rooms,
                -- ============================================================
                -- FIXED: Combine ratings using CASE to avoid division by zero
                -- ============================================================
                ROUND(
                    CASE 
                        WHEN 
                            COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) + 
                            COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0) > 0
                        THEN
                            (
                                COALESCE((SELECT AVG(tf.overall_rating) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) * 
                                COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) +
                                COALESCE((SELECT AVG(pf.overall_rating) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0) * 
                                COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0)
                            ) / 
                            (
                                COALESCE((SELECT COUNT(*) FROM tenant_feedbacks tf WHERE tf.pg_id = p.id), 0) + 
                                COALESCE((SELECT COUNT(*) FROM public_feedbacks pf WHERE pf.pg_id = p.id), 0)
                            )
                        ELSE 0
                    END,
                    1
                ) as overall_rating,
                COALESCE((
                    SELECT COUNT(*) 
                    FROM tenant_feedbacks tf 
                    WHERE tf.pg_id = p.id
                ), 0) + COALESCE((
                    SELECT COUNT(*) 
                    FROM public_feedbacks pf 
                    WHERE pf.pg_id = p.id
                ), 0) as total_reviews,
                COALESCE((
                    SELECT COUNT(DISTINCT r.id) 
                    FROM floors f 
                    JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1 
                    WHERE f.pg_id = p.id
                ), 0) as total_rooms,
                COALESCE((
                    SELECT SUM(r.capacity) 
                    FROM floors f 
                    JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1 
                    WHERE f.pg_id = p.id
                ), 0) as total_capacity,
                COALESCE((
                    SELECT SUM(ro.occupied_count) 
                    FROM floors f 
                    JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1 
                    JOIN room_occupancy ro ON r.id = ro.room_id
                    WHERE f.pg_id = p.id
                ), 0) as total_occupied
            FROM pgs p
            WHERE p.id = ?
            `,
            [id]
        );

        if (pgRows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "PG not found"
            });
        }

        const pg = pgRows[0];

        const totalCapacity = parseInt(pg.total_capacity) || 0;
        const totalOccupied = parseInt(pg.total_occupied) || 0;
        const manualRooms = applyRoomDisplay(pg);
        const totalRooms = pg.total_rooms;
        const statusText = statusFor(pg, totalCapacity, totalOccupied, manualRooms);

        pg.status_text = statusText;
        pg.occupancy_percentage = totalCapacity > 0 ? Math.round((totalOccupied / totalCapacity) * 100) : 0;

        const [amenities] = await connection.execute(
            `
            SELECT id, amenity_name, is_custom 
            FROM pg_amenities 
            WHERE pg_id = ? 
            ORDER BY id
            `,
            [id]
        );
        pg.amenities = amenities;

        const [images] = await connection.execute(
            `
            SELECT image_url 
            FROM pg_images 
            WHERE pg_id = ? 
            ORDER BY display_order ASC
            `,
            [id]
        );
        pg.images = images.map(img => img.image_url);
        pg.offers = await PgOfferModel.liveForPg(id).catch(() => []);
        pg.has_offer = pg.offers.length > 0;
        pg.best_offer = pg.offers[0] || null;

        const [floors] = await connection.execute(
            `
            SELECT 
                f.id,
                f.floor_number,
                COUNT(r.id) as total_rooms,
                COALESCE(SUM(r.capacity), 0) as total_capacity,
                COALESCE(SUM(ro.occupied_count), 0) as total_occupied
            FROM floors f
            LEFT JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1
            LEFT JOIN room_occupancy ro ON r.id = ro.room_id
            WHERE f.pg_id = ?
            GROUP BY f.id, f.floor_number
            ORDER BY f.floor_number ASC
            `,
            [id]
        );

        // One query for the rooms of all floors (was one query per floor)
        const roomsByFloor = {};
        if (floors.length) {
            const [allRooms] = await connection.query(
                `
                SELECT
                    r.id,
                    r.floor_id,
                    r.room_number,
                    r.capacity,
                    COALESCE(ro.occupied_count, 0) as occupied_count,
                    r.is_active
                FROM rooms r
                LEFT JOIN room_occupancy ro ON r.id = ro.room_id
                WHERE r.floor_id IN (?) AND r.is_active = 1
                ORDER BY r.room_number ASC
                `,
                [floors.map(f => f.id)]
            );
            for (const r of allRooms) (roomsByFloor[r.floor_id] = roomsByFloor[r.floor_id] || []).push(r);
        }
        for (const floor of floors) {
            floor.rooms = (roomsByFloor[floor.id] || []).map(({ floor_id, ...room }) => ({
                ...room,
                available_spots: room.capacity - room.occupied_count,
                is_full: room.occupied_count >= room.capacity
            }));
            floor.occupancy_percentage = floor.total_capacity > 0 ? Math.round((floor.total_occupied / floor.total_capacity) * 100) : 0;
        }

        pg.floors = floors;

        // ============================================================
        // FIXED: Get reviews from BOTH tenant_feedbacks AND public_feedbacks
        // ============================================================
        
        const [tenantReviews] = await connection.execute(
            `
            SELECT 
                t.full_name as name,
                tf.comment,
                tf.overall_rating as rating,
                tf.created_at as date,
                'tenant' as source
            FROM tenant_feedbacks tf
            INNER JOIN tenants t ON tf.tenant_id = t.id
            WHERE tf.pg_id = ?
            `,
            [id]
        );

        const [publicReviews] = await connection.execute(
            `
            SELECT 
                full_name as name,
                comment,
                overall_rating as rating,
                created_at as date,
                'public' as source
            FROM public_feedbacks
            WHERE pg_id = ?
            `,
            [id]
        );

        const allReviews = [...tenantReviews, ...publicReviews];
        allReviews.sort((a, b) => new Date(b.date) - new Date(a.date));
        
        pg.reviews = allReviews.slice(0, 50);

        pg.stats = {
            total_rooms: totalRooms,
            total_capacity: totalCapacity,
            total_occupied: totalOccupied,
            available_spots: manualRooms ? pg.vacant_rooms : totalCapacity - totalOccupied,
            vacant_rooms: pg.vacant_rooms,
            rooms_manual: manualRooms,
            occupancy_percentage: totalCapacity > 0 ? Math.round((totalOccupied / totalCapacity) * 100) : 0,
            status: statusText
        };

        pg.review_stats = {
            tenant_count: tenantReviews.length,
            public_count: publicReviews.length,
            total: allReviews.length
        };


        return res.json({
            success: true,
            data: pg
        });

    } catch (error) {
        console.error("Get PG Details Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

// ============================================================
// Get PG Stats with combined feedbacks
// ============================================================
exports.getPGStats = async (req, res) => {
    try {
        const connection = db; // pool: acquires + releases per query, can never leak

        const [totalResult] = await connection.execute(
            `SELECT COUNT(*) as total FROM pgs WHERE is_active = 1`
        );
        const total = totalResult[0].total;

        // Live happy tenants count
        let liveTenants = 0;
        try {
            const [tenantResult] = await connection.execute(
                `SELECT COUNT(*) as total FROM tenants
                 WHERE role = 'tenant'
                   AND (is_active IS NULL OR is_active = 1)
                   AND (status IS NULL OR status = 'active')`
            );
            liveTenants = tenantResult[0]?.total || 0;
        } catch (e) {
            try {
                const [occ] = await connection.execute(
                    `SELECT COALESCE(SUM(ro.occupied_count), 0) as total
                     FROM room_occupancy ro
                     INNER JOIN rooms r ON ro.room_id = r.id AND r.is_active = 1
                     INNER JOIN floors f ON r.floor_id = f.id
                     INNER JOIN pgs p ON f.pg_id = p.id AND p.is_active = 1`
                );
                liveTenants = occ[0]?.total || 0;
            } catch (_) {}
        }

        const [statusResult] = await connection.execute(
            `
            SELECT 
                p.id,
                COALESCE(SUM(r.capacity), 0) as total_capacity,
                COALESCE(SUM(ro.occupied_count), 0) as total_occupied
            FROM pgs p
            LEFT JOIN floors f ON p.id = f.pg_id
            LEFT JOIN rooms r ON f.id = r.floor_id AND r.is_active = 1
            LEFT JOIN room_occupancy ro ON r.id = ro.room_id
            WHERE p.is_active = 1
            GROUP BY p.id
            `
        );

        let vacant = 0;
        let full = 0;
        let partial = 0;

        for (const pg of statusResult) {
            const occupied = pg.total_occupied || 0;
            const capacity = pg.total_capacity || 0;
            
            if (capacity === 0) {
                vacant++;
            } else if (occupied === 0) {
                vacant++;
            } else if (occupied >= capacity) {
                full++;
            } else {
                partial++;
            }
        }

        const [reviewCount] = await connection.execute(
            `
            SELECT 
                (SELECT COUNT(*) FROM tenant_feedbacks) + 
                (SELECT COUNT(*) FROM public_feedbacks) as total_reviews
            `
        );


        // Manual boost numbers (starting phase) — additive when enabled
        let manual = {
            manual_stats_enabled: false,
            manual_properties_count: 0,
            manual_happy_tenants_count: 0,
        };
        try {
            const SiteSettingsModel = require("../models/site.settings.model");
            manual = await SiteSettingsModel.getAllSettings();
        } catch (e) {
            // table may not exist yet — ignore
        }

        const displayPgs = manual.manual_stats_enabled
            ? total + (manual.manual_properties_count || 0)
            : total;
        const displayTenants = manual.manual_stats_enabled
            ? liveTenants + (manual.manual_happy_tenants_count || 0)
            : liveTenants;

        return res.json({
            success: true,
            data: {
                total_pgs: total,
                total_tenants: liveTenants,
                vacant_pgs: vacant,
                full_pgs: full,
                partial_pgs: partial,
                has_pgs: total > 0,
                vacancy_percentage: total > 0 ? Math.round((vacant / total) * 100) : 0,
                total_reviews: reviewCount[0]?.total_reviews || 0,
                // Manual overlay
                manual_stats_enabled: !!manual.manual_stats_enabled,
                manual_properties_count: manual.manual_properties_count || 0,
                manual_happy_tenants_count: manual.manual_happy_tenants_count || 0,
                // What the public website should show
                display_properties: displayPgs,
                display_happy_tenants: displayTenants,
            }
        });

    } catch (error) {
        console.error("Get PG Stats Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

// ============================================================
// Get Welcome Message with dynamic stats
// ============================================================
exports.getWelcomeMessage = async (req, res) => {
    try {
        const connection = db; // pool: acquires + releases per query, can never leak
        
        const [pgCount] = await connection.execute(
            `SELECT COUNT(*) as total FROM pgs WHERE is_active = 1`
        );
        const totalPGs = pgCount[0]?.total || 0;
        

        const hours = new Date().getHours();
        let greeting = '';
        if (hours >= 5 && hours < 12) greeting = 'Good Morning';
        else if (hours >= 12 && hours < 17) greeting = 'Good Afternoon';
        else if (hours >= 17 && hours < 21) greeting = 'Good Evening';
        else greeting = 'Good Night';

        return res.json({
            success: true,
            data: {
                greeting: greeting,
                total_pgs: totalPGs,
                message: totalPGs > 0 
                    ? `Find your perfect home among ${totalPGs} PGs` 
                    : 'Find your perfect home',
                description: 'Browse through our verified PGs, check reviews, and find the perfect place to stay.'
            }
        });
    } catch (error) {
        console.error("Get Welcome Message Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};