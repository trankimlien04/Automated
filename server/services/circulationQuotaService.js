const db = require('../config/db');

/**
 * Service quản lý Hạn ngạch Mượn sách và Bảo vệ Phiếu mượn Sự cố (Circulation Quota Service)
 * Hoàn toàn tách biệt khỏi bảng fines và fineSyncService.
 * Phục vụ lưu thông sách 100% phi tài chính.
 */
class CirculationQuotaService {
    /**
     * Đếm số lượng sách thực tế đang chiếm dụng hạn ngạch mượn của độc giả.
     * 
     * Quy tắc nghiệp vụ bắt buộc:
     * - 'borrowing': Đang mượn hợp lệ -> TÍNH.
     * - 'overdue': Quá hạn nhưng độc giả vẫn đang giữ sách vật lý -> TÍNH.
     * - 'returned_drop_box' & drop_box_status = 'pending_audit': Đã thả vào hòm nhưng chưa kiểm kê -> TÍNH.
     * - 'returned': Đã trả tại quầy thành công -> KHÔNG TÍNH.
     * - 'returned_drop_box' & drop_box_status = 'verified_intact': Đã kiểm kê nguyên vẹn -> KHÔNG TÍNH.
     * - 'closed_unreturned': Phiếu mượn đã đóng sau khi đền sách hoặc thư viện chịu tổn thất -> KHÔNG TÍNH.
     * 
     * @param {number} userId - ID của độc giả
     * @param {object} [connection=null] - MySQL Connection nếu chạy trong Transaction
     * @returns {Promise<number>} Số lượng sách đang chiếm hạn ngạch
     */
    static async getActiveBorrowCount(userId, connection = null) {
        if (!userId) return 0;
        const executor = connection || db;
        const sql = `
            SELECT COUNT(*) AS active_count
            FROM borrow_records
            WHERE user_id = ?
              AND (
                status IN ('borrowing', 'overdue')
                OR (status = 'returned_drop_box' AND drop_box_status = 'pending_audit')
              )
              AND status <> 'closed_unreturned'
        `;
        const [rows] = await executor.execute(sql, [userId]);
        return Number(rows[0]?.active_count || 0);
    }

    /**
     * Kiểm tra độc giả có đủ điều kiện mượn thêm sách dựa trên hạn ngạch hay không.
     * 
     * @param {number} userId - ID của độc giả
     * @param {number} [requestedCount=1] - Số lượng sách muốn mượn thêm
     * @param {number} [maxQuota=5] - Hạn ngạch tối đa được cấu hình
     * @param {object} [connection=null] - MySQL Connection nếu chạy trong Transaction
     * @returns {Promise<{eligible: boolean, currentActive: number, maxQuota: number, availableQuota: number, reason?: string}>}
     */
    static async validateBorrowEligibility(userId, requestedCount = 1, maxQuota = 5, connection = null) {
        const currentActive = await this.getActiveBorrowCount(userId, connection);
        const availableQuota = Math.max(0, maxQuota - currentActive);

        if (currentActive + requestedCount > maxQuota) {
            return {
                eligible: false,
                currentActive,
                maxQuota,
                availableQuota,
                reason: `Vượt quá hạn ngạch mượn sách. Hiện đang giữ ${currentActive}/${maxQuota} cuốn (bao gồm sách đang mượn, sách quá hạn và sách đang chờ kiểm kê hòm trả sách).`
            };
        }

        return {
            eligible: true,
            currentActive,
            maxQuota,
            availableQuota
        };
    }

    /**
     * Kiểm tra xem phiếu mượn có liên kết với bất kỳ hồ sơ sự cố nào trong lịch sử hay không
     * hoặc đang ở trạng thái bảo vệ ('closed_unreturned').
     * 
     * Nguyên tắc: Một phiếu mượn đã từng phát sinh sự cố phải được bảo vệ để không bị luồng lưu thông cũ ghi đè.
     * 
     * @param {number} borrowRecordId
     * @param {object} [connection=null]
     * @returns {Promise<{isProtected: boolean, reason?: string, incidentCount: number, incidents: Array<object>, record?: object}>}
     */
    static async isBorrowRecordIncidentProtected(borrowRecordId, connection = null) {
        if (!borrowRecordId) return { isProtected: false, incidentCount: 0, incidents: [] };
        const executor = connection || db;

        // 1. Kiểm tra sự tồn tại và trạng thái của phiếu mượn
        const [records] = await executor.execute(
            'SELECT id, status, user_id, book_copy_id, return_date FROM borrow_records WHERE id = ?',
            [Number(borrowRecordId)]
        );
        if (records.length === 0) {
            return { isProtected: false, incidentCount: 0, incidents: [] };
        }
        const record = records[0];

        // 2. Kiểm tra tất cả hồ sơ sự cố từng liên kết trong lịch sử (quan hệ 1:N)
        let incidents = [];
        try {
            const [incidentRows] = await executor.execute(
                `SELECT id, incident_code, status, incident_type, resolution_type, created_at
                 FROM drop_box_incidents
                 WHERE borrow_record_id = ?
                 ORDER BY id DESC`,
                [Number(borrowRecordId)]
            );
            incidents = incidentRows || [];
        } catch (err) {
            if (err && err.code && err.code !== 'ER_NO_SUCH_TABLE') {
                throw err;
            }
        }

        if (incidents.length > 0) {
            const activeIncident = incidents.find(i => i.status !== 'resolved');
            if (activeIncident) {
                return {
                    isProtected: true,
                    reason: `Phiếu mượn ID ${borrowRecordId} đang có hồ sơ sự cố đang thụ lý (${activeIncident.incident_code} - Trạng thái: ${activeIncident.status}). Mọi thao tác trả/gia hạn phải thông qua phân hệ Sự cố!`,
                    incidentCount: incidents.length,
                    incidents,
                    record
                };
            }

            return {
                isProtected: true,
                reason: `Phiếu mượn ID ${borrowRecordId} đã liên kết với ${incidents.length} hồ sơ sự cố trong lịch sử (${incidents.map(i => i.incident_code).join(', ')}). Được bảo vệ toàn vẹn lịch sử kiểm toán!`,
                incidentCount: incidents.length,
                incidents,
                record
            };
        }

        // 3. Nếu trạng thái là closed_unreturned nhưng chưa có bản ghi sự cố trực tiếp (ví dụ dữ liệu chuyển đổi)
        if (record.status === 'closed_unreturned') {
            return {
                isProtected: true,
                reason: `Phiếu mượn ID ${borrowRecordId} đã đóng ở trạng thái 'closed_unreturned' (phi tài chính). Không thể hoàn trả hoặc sửa đổi trực tiếp!`,
                incidentCount: 0,
                incidents: [],
                record
            };
        }

        return {
            isProtected: false,
            incidentCount: 0,
            incidents: [],
            record
        };
    }

    /**
     * Bắt buộc kiểm tra bảo vệ: Ném ngoại lệ lỗi (409 Conflict) nếu phiếu mượn bị bảo vệ bởi phân hệ sự cố.
     * Sử dụng làm chốt chặn an toàn tại tất cả các endpoint lưu thông thông thường.
     * 
     * @param {number} borrowRecordId
     * @param {object} [connection=null]
     * @returns {Promise<object>}
     */
    static async assertBorrowRecordNotIncidentProtected(borrowRecordId, connection = null) {
        const check = await this.isBorrowRecordIncidentProtected(borrowRecordId, connection);
        if (check.isProtected) {
            const err = new Error(check.reason);
            err.statusCode = 409;
            err.code = 'BORROW_RECORD_INCIDENT_PROTECTED';
            err.incidentCount = check.incidentCount;
            throw err;
        }
        return check;
    }

    /**
     * Kiểm tra toàn diện điều kiện mượn sách phi tài chính của độc giả (F-05-GAP1 + P0 Sync).
     * An toàn khi chạy trong Transaction khóa bi quan.
     * 
     * Tiêu chí kiểm soát:
     * 1. Tài khoản độc giả có tồn tại và đang hoạt động (status === 'active') hay không.
     * 2. Độc giả có đang trong thời gian bị đình chỉ (suspended_until > NOW()) hay không.
     * 3. Độc giả có sách mượn quá hạn chưa trả hay không (bao gồm sách quá hạn đang chờ kiểm kê hòm trả 24/7).
     * 4. Độc giả có hồ sơ sự cố hòm trả đang mở (drop_box_incidents) hoặc biên bản hư hỏng/mất đang chờ khắc phục (PENDING_REMEDIATION) hay không.
     * 5. Số lượng sách đang mượn + số lượng yêu cầu có vượt hạn ngạch tối đa (max_books_per_user) hay không.
     * 
     * @param {number} userId - ID của độc giả
     * @param {number} [additionalCount=1] - Số lượng sách muốn mượn thêm
     * @param {object} [connection=null] - MySQL Connection nếu chạy trong Transaction
     * @returns {Promise<{allowed: boolean, reason?: string, message?: string, user?: object, maxBooks?: number, maxBorrowDays?: number, activeCount?: number, remainingSlots?: number}>}
     */
    static async checkBorrowEligibility(userId, additionalCount = 1, connection = null) {
        if (!userId) {
            return {
                allowed: false,
                reason: 'INVALID_USER',
                message: 'Không tìm thấy thông tin tài khoản độc giả'
            };
        }

        const executor = connection || db;

        // 1. Kiểm tra trạng thái tài khoản, hạn thẻ thư viện và đình chỉ
        const [users] = await executor.execute(
            'SELECT id, full_name, email, role, card_number, card_expiry, status, suspended_until FROM users WHERE id = ?',
            [userId]
        );
        if (users.length === 0) {
            return {
                allowed: false,
                reason: 'USER_NOT_FOUND',
                message: 'Không tìm thấy thông tin tài khoản độc giả'
            };
        }
        const user = users[0];

        if (user.status !== 'active') {
            return {
                allowed: false,
                reason: 'ACCOUNT_LOCKED',
                message: `Không đủ điều kiện mượn sách: Thẻ độc giả đang bị khóa quản trị hoặc chưa kích hoạt`,
                user
            };
        }

        if (user.card_expiry) {
            const expDate = new Date(user.card_expiry);
            if (!Number.isNaN(expDate.getTime())) {
                expDate.setHours(23, 59, 59, 999);
                if (expDate.getTime() < Date.now()) {
                    const expFormatted = expDate.toLocaleDateString('vi-VN');
                    return {
                        allowed: false,
                        reason: 'CARD_EXPIRED',
                        message: `Không đủ điều kiện mượn sách: Thẻ thư viện đã hết hạn ngày ${expFormatted}. Vui lòng liên hệ Quầy Thủ thư để gia hạn thẻ!`,
                        user,
                        cardExpiry: user.card_expiry
                    };
                }
            }
        }

        const suspendedUntilDate = user.suspended_until ? new Date(user.suspended_until) : null;
        if (suspendedUntilDate && suspendedUntilDate.getTime() > Date.now()) {
            const suspensionRemainingDays = Math.max(1, Math.ceil((suspendedUntilDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24)));
            const suspendedUntilFormatted = suspendedUntilDate.toLocaleDateString('vi-VN');
            return {
                allowed: false,
                reason: 'SUSPENDED',
                message: `Không đủ điều kiện mượn sách: Đang bị tạm ngưng quyền mượn đến hết ${suspendedUntilFormatted} (còn ${suspensionRemainingDays} ngày)`,
                user,
                suspendedUntil: user.suspended_until,
                suspensionRemainingDays
            };
        }

        // 2. Kiểm tra sách quá hạn chưa trả (bao gồm sách quá hạn mới khai báo thả hòm 24/7 đang chờ thủ thư kiểm kê)
        const [overdueRows] = await executor.execute(
            `SELECT br.id as borrow_record_id, br.due_date, br.status, br.drop_box_status, b.title, bc.qr_code
             FROM borrow_records br
             JOIN book_copies bc ON br.book_copy_id = bc.id
             JOIN books b ON bc.book_id = b.id
             WHERE br.user_id = ?
               AND (
                 br.status IN ('borrowing', 'overdue')
                 OR (br.status = 'returned_drop_box' AND br.drop_box_status = 'pending_audit')
               )
               AND DATE(br.due_date) < CURDATE()
             ORDER BY br.due_date ASC`,
            [userId]
        );
        if (overdueRows.length > 0) {
            return {
                allowed: false,
                reason: 'OVERDUE',
                message: `Không đủ điều kiện mượn sách: Đang giữ ${overdueRows.length} cuốn sách quá hạn chưa hoàn tất đối soát trả sách`,
                user,
                overdueCount: overdueRows.length,
                overdueBooks: overdueRows
            };
        }

        // 3. Kiểm tra hồ sơ sự cố hòm trả đang mở (drop_box_incidents) và biên bản hư hỏng/mất chờ khắc phục (PENDING_REMEDIATION)
        let openIncidents = [];
        try {
            const [incidentRows] = await executor.execute(
                `SELECT dbi.id, dbi.incident_code, dbi.borrow_record_id, dbi.incident_type, dbi.status, b.title, bc.qr_code
                 FROM drop_box_incidents dbi
                 JOIN borrow_records br ON dbi.borrow_record_id = br.id
                 LEFT JOIN book_copies bc ON dbi.book_copy_id = bc.id
                 LEFT JOIN books b ON bc.book_id = b.id
                 WHERE br.user_id = ?
                   AND dbi.status <> 'resolved'
                 ORDER BY dbi.created_at DESC`,
                [userId]
            );
            openIncidents = incidentRows || [];
        } catch (e) {
            // Bỏ qua nếu bảng drop_box_incidents chưa tồn tại trong môi trường test tối giản
            if (e && e.code && e.code !== 'ER_NO_SUCH_TABLE') {
                throw e;
            }
        }

        let pendingRemediations = [];
        try {
            const [remediationRows] = await executor.execute(
                `SELECT f.id, f.borrow_record_id, f.violation_type, f.severity, f.remediation_status, f.reason, b.title, bc.qr_code
                 FROM fines f
                 LEFT JOIN borrow_records br ON f.borrow_record_id = br.id
                 LEFT JOIN book_copies bc ON br.book_copy_id = bc.id
                 LEFT JOIN books b ON bc.book_id = b.id
                 WHERE f.user_id = ?
                   AND (
                     f.remediation_status = 'pending_remediation'
                     OR (f.violation_type IN ('damaged', 'lost') AND f.status = 'unpaid')
                   )
                 ORDER BY f.created_at DESC`,
                [userId]
            );
            pendingRemediations = remediationRows || [];
        } catch (e) {
            if (e && e.code && e.code !== 'ER_NO_SUCH_TABLE') {
                throw e;
            }
        }

        if (openIncidents.length > 0 || pendingRemediations.length > 0) {
            const totalPending = openIncidents.length + pendingRemediations.length;
            return {
                allowed: false,
                reason: 'PENDING_REMEDIATION',
                message: `Không đủ điều kiện mượn sách: Độc giả đang có ${totalPending} hồ sơ sự cố / biên bản sách hư hỏng hoặc mất chưa hoàn tất khắc phục và xác nhận tại thư viện`,
                user,
                openIncidents,
                pendingRemediations,
                pendingRemediationCount: totalPending
            };
        }

        // 4. Kiểm tra hạn ngạch mượn tối đa và số ngày mượn tối đa
        let maxBooks = 5;
        let maxBorrowDays = 14;
        try {
            const [configs] = await executor.execute(
                "SELECT key_name, value FROM system_configs WHERE key_name IN ('max_books_per_user', 'max_borrow_days')"
            );
            for (const row of configs) {
                const parsed = parseInt(row.value, 10);
                if (!Number.isNaN(parsed) && parsed > 0) {
                    if (row.key_name === 'max_books_per_user') maxBooks = parsed;
                    if (row.key_name === 'max_borrow_days') maxBorrowDays = parsed;
                }
            }
        } catch (e) {
            // Sử dụng mặc định maxBooks = 5, maxBorrowDays = 14 nếu không đọc được config
        }

        const activeCount = await this.getActiveBorrowCount(userId, connection);
        const needed = Math.max(1, parseInt(additionalCount || 1, 10));
        const remainingSlots = Math.max(0, maxBooks - activeCount);

        if (activeCount >= maxBooks) {
            return {
                allowed: false,
                reason: 'QUOTA_EXCEEDED',
                message: `Giới hạn sách đang mượn: tối đa ${maxBooks} cuốn/độc giả. Độc giả "${user.full_name}" đang giữ ${activeCount}/${maxBooks} cuốn (bao gồm sách đang mượn và sách đang chờ kiểm kê hòm trả 24/7). Cần hoàn tất đối soát hoặc hoàn trả bớt sách trước khi mượn tiếp!`,
                user,
                maxBooks,
                maxBorrowDays,
                activeCount,
                remainingSlots: 0
            };
        }

        if (activeCount + needed > maxBooks) {
            return {
                allowed: false,
                reason: 'QUOTA_EXCEEDED',
                message: `Vượt quá giới hạn mượn sách! Độc giả "${user.full_name}" hiện đang giữ ${activeCount}/${maxBooks} cuốn (bao gồm sách đang chờ kiểm kê hòm trả, chỉ còn được mượn thêm tối đa ${remainingSlots} cuốn). Giao dịch mượn ${needed} cuốn sẽ vượt hạn mức tối đa (${maxBooks} cuốn/độc giả). Cần hoàn trả bớt sách trước khi duyệt mượn thêm!`,
                user,
                maxBooks,
                maxBorrowDays,
                activeCount,
                remainingSlots
            };
        }

        return {
            allowed: true,
            user,
            maxBooks,
            maxBorrowDays,
            activeCount,
            remainingSlots,
            primaryStatus: 'ELIGIBLE',
            restrictions: []
        };
    }
}

module.exports = CirculationQuotaService;
