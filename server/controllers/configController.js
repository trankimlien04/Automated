const db = require('../config/db');

const PUBLIC_READER_RULE_DEFAULTS = {
    max_books_per_user: '5',
    max_borrow_days: '14',
    grace_days: '0',
    suspension_days_per_late_day: '1',
    max_suspension_days: '14',
    block_reserve_when_suspended: '1',
};

// 0. Lấy nội quy lưu thông công khai cho độc giả (chỉ trả các tham số an toàn, không cần đăng nhập)
exports.getPublicReaderRules = async (req, res) => {
    try {
        const keys = Object.keys(PUBLIC_READER_RULE_DEFAULTS);
        const placeholders = keys.map(() => '?').join(',');
        const [rows] = await db.execute(
            `SELECT key_name, value FROM system_configs WHERE key_name IN (${placeholders})`,
            keys
        );
        const rules = { ...PUBLIC_READER_RULE_DEFAULTS };
        for (const row of rows || []) {
            if (row?.key_name && Object.prototype.hasOwnProperty.call(rules, row.key_name) && row.value !== null && row.value !== undefined) {
                rules[row.key_name] = String(row.value);
            }
        }
        res.status(200).json(rules);
    } catch (error) {
        console.error('Lỗi khi lấy nội quy công khai cho độc giả:', error);
        res.status(200).json({ ...PUBLIC_READER_RULE_DEFAULTS });
    }
};

// 1. Lấy toàn bộ cấu hình quy chế hiện hành của hệ thống
exports.getConfigs = async (req, res) => {
    try {
        const [configs] = await db.execute('SELECT * FROM system_configs');
        const configMap = Object.fromEntries(configs.map(c => [c.key_name, { value: c.value, description: c.description }]));
        res.status(200).json(configMap);
    } catch (error) {
        console.error('Lỗi khi lấy cấu hình hệ thống:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// 2. Lấy danh sách hàng đợi & lịch sử đề xuất thay đổi quy chế (Phê duyệt 2 cấp)
exports.getConfigRequests = async (req, res) => {
    try {
        const query = `
            SELECT 
                ccr.*,
                u1.full_name AS requested_by_name,
                u1.email AS requested_by_email,
                u2.full_name AS reviewed_by_name,
                sc.description AS config_description
            FROM config_change_requests ccr
            LEFT JOIN users u1 ON ccr.requested_by = u1.id
            LEFT JOIN users u2 ON ccr.reviewed_by = u2.id
            LEFT JOIN system_configs sc ON ccr.key_name = sc.key_name
            ORDER BY ccr.created_at DESC
        `;
        const [requests] = await db.execute(query);
        res.status(200).json(requests);
    } catch (error) {
        console.error('Lỗi khi lấy danh sách đề xuất cấu hình:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// 3. Quản trị viên lập đề xuất thay đổi quy chế (Người lập)
exports.proposeConfigChange = async (req, res) => {
    const { key_name, proposed_value, reason } = req.body;
    const requestedBy = req.user.id;

    if (!key_name || proposed_value === undefined || proposed_value === null || proposed_value === '') {
        return res.status(400).json({ message: 'Vui lòng cung cấp đầy đủ thông tin tham số và giá trị đề xuất' });
    }

    try {
        // Kiểm tra xem tham số này đã có đề xuất đang chờ duyệt chưa (BR-08)
        const [pending] = await db.execute(
            'SELECT id FROM config_change_requests WHERE key_name = ? AND status = "pending"',
            [key_name]
        );

        if (pending.length > 0) {
            return res.status(409).json({ 
                message: `Tham số "${key_name}" hiện đã có một đề xuất đang chờ Giám đốc duyệt. Không thể tạo thêm!` 
            });
        }

        // Lấy giá trị đang áp dụng hiện tại
        const [current] = await db.execute('SELECT value FROM system_configs WHERE key_name = ?', [key_name]);
        const currentValue = current.length > 0 ? current[0].value : null;

        // Lưu đề xuất thay đổi mới vào hàng đợi
        const [result] = await db.execute(
            `INSERT INTO config_change_requests (key_name, current_value, proposed_value, reason, requested_by, status)
             VALUES (?, ?, ?, ?, ?, 'pending')`,
            [key_name, currentValue, String(proposed_value), reason || 'Đề xuất cập nhật tham số', requestedBy]
        );

        // Ghi nhật ký hoạt động
        await db.execute(
            'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
            [requestedBy, 'PROPOSE_CONFIG', 'config_change_requests', result.insertId, `Đề xuất đổi ${key_name} từ "${currentValue}" sang "${proposed_value}". Lý do: ${reason || 'N/A'}`]
        );

        // Gửi thông báo tới toàn bộ Chủ thư viện
        const [owners] = await db.execute('SELECT id FROM users WHERE role = "owner" AND status = "active"');
        for (const owner of owners) {
            await db.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                [
                    owner.id,
                    'Đề xuất thay đổi cấu hình mới',
                    `Admin đã gửi đề xuất thay đổi tham số "${key_name}" sang giá trị "${proposed_value}". Vui lòng xem xét phê duyệt.`
                ]
            );
        }

        res.status(201).json({ 
            message: 'Đã gửi đề xuất thay đổi cấu hình tới Giám đốc / Chủ thư viện thành công!',
            requestId: result.insertId
        });
    } catch (error) {
        console.error('Lỗi khi gửi đề xuất cấu hình:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// 4. Chủ thư viện xem xét (Duyệt / Từ chối) đề xuất quy chế (Người duyệt)
exports.reviewConfigRequest = async (req, res) => {
    const { id } = req.params;
    const { action, review_note } = req.body; // action: 'approved' | 'rejected'
    const reviewedBy = req.user.id;

    if (!['approved', 'rejected'].includes(action)) {
        return res.status(400).json({ message: 'Hành động không hợp lệ. Chỉ chấp nhận "approved" hoặc "rejected"' });
    }

    const connection = await db.getConnection();
    await connection.beginTransaction();

    try {
        // Tìm phiếu đề xuất và khóa dòng (FOR UPDATE) chống duyệt trùng
        const [requests] = await connection.execute(
            'SELECT * FROM config_change_requests WHERE id = ? FOR UPDATE',
            [id]
        );

        if (requests.length === 0) {
            await connection.rollback();
            return res.status(404).json({ message: 'Không tìm thấy đề xuất cấu hình' });
        }

        const request = requests[0];

        if (request.status !== 'pending') {
            await connection.rollback();
            return res.status(409).json({ message: `Đề xuất này đã được xử lý trước đó với trạng thái: ${request.status}` });
        }

        const now = new Date();

        if (action === 'approved') {
            // 1. Cập nhật quy chế mới vào bảng system_configs (BR-09)
            await connection.execute(
                'UPDATE system_configs SET value = ? WHERE key_name = ?',
                [request.proposed_value, request.key_name]
            );

            // 2. Cập nhật trạng thái phiếu đề xuất
            await connection.execute(
                'UPDATE config_change_requests SET status = "approved", reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?',
                [reviewedBy, now, review_note || 'Đã phê duyệt', id]
            );

            // 3. Ghi nhật ký hoạt động
            await connection.execute(
                'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
                [reviewedBy, 'APPROVE_CONFIG', 'config_change_requests', id, `Chủ thư viện phê duyệt thay đổi "${request.key_name}" thành "${request.proposed_value}". Ghi chú: ${review_note || 'Không'}`]
            );

            // 4. Gửi thông báo kết quả cho người đề xuất
            await connection.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                [
                    request.requested_by,
                    'Đề xuất cấu hình đã được Phê duyệt',
                    `Chủ thư viện đã phê duyệt đề xuất đổi tham số "${request.key_name}" sang "${request.proposed_value}". Giá trị mới đã có hiệu lực.`
                ]
            );

            // 5. Thông báo cho toàn bộ Thủ thư và Quản trị viên
            const [staff] = await connection.execute(
                'SELECT id FROM users WHERE role IN ("admin", "librarian") AND id != ? AND id != ? AND status = "active"',
                [request.requested_by, reviewedBy]
            );
            for (const s of staff) {
                await connection.execute(
                    'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                    [
                        s.id,
                        'Cập nhật tham số hệ thống',
                        `Chủ thư viện vừa phê duyệt thay đổi tham số "${request.key_name}" sang giá trị mới "${request.proposed_value}".`
                    ]
                );
            }
        } else {
            // Nhánh từ chối đề xuất
            await connection.execute(
                'UPDATE config_change_requests SET status = "rejected", reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?',
                [reviewedBy, now, review_note || 'Bị từ chối', id]
            );

            await connection.execute(
                'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
                [reviewedBy, 'REJECT_CONFIG', 'config_change_requests', id, `Chủ thư viện từ chối thay đổi "${request.key_name}". Lý do: ${review_note || 'Không nêu'}`]
            );

            await connection.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "warning")',
                [
                    request.requested_by,
                    'Đề xuất cấu hình bị Từ chối',
                    `Chủ thư viện đã từ chối đề xuất đổi tham số "${request.key_name}". Lý do: ${review_note || 'Không có ghi chú'}.`
                ]
            );
        }

        await connection.commit();
        res.status(200).json({ 
            message: action === 'approved' ? 'Phê duyệt cấu hình thành công!' : 'Đã từ chối đề xuất cấu hình!',
            status: action
        });
    } catch (error) {
        await connection.rollback();
        console.error('Lỗi khi duyệt đề xuất cấu hình:', error);
        res.status(500).json({ message: 'Lỗi server' });
    } finally {
        connection.release();
    }
};

// Tắt sửa trực tiếp: bắt buộc đi qua quy trình phê duyệt 2 cấp (Admin đề xuất -> Chủ thư viện duyệt)
exports.updateConfigs = async (_req, res) => {
    return res.status(403).json({
        message: 'Không được phép cập nhật trực tiếp cấu hình quy chế! Mọi thay đổi phải đi qua quy trình Maker - Checker (Admin đề xuất qua /configs/propose và Chủ thư viện phê duyệt).'
    });
};
