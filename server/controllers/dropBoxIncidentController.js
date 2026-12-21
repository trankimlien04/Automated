const db = require('../config/db');
const IncidentSequenceService = require('../services/incidentSequenceService');
const IncidentSlaService = require('../services/incidentSlaService');
const IncidentOutboxService = require('../services/incidentOutboxService');
const PhysicalRemediationService = require('../services/physicalRemediationService');
const { computeBusinessPayloadHash } = require('../utils/payloadHasher');

/**
 * Controller Quản lý Vòng đời Hồ sơ Sự cố Hòm trả sách 24/7 (Giai đoạn 3.2.3)
 * Tuân thủ 100% Technical Contract vFinal & Phi tài chính
 */
class DropBoxIncidentController {
    /**
     * 2.1. Tạo hồ sơ sự cố mới (POST /api/incidents)
     * Quyền: librarian, admin, owner
     */
    static async createIncident(req, res) {
        const {
            event_id,
            borrow_record_id,
            book_copy_id,
            audit_session_id,
            incident_type,
            initial_notes,
            reported_condition,
            assigned_to
        } = req.body;

        // 1. Kiểm tra tham số đầu vào bắt buộc
        if (!event_id || typeof event_id !== 'string' || event_id.trim() === '') {
            return res.status(400).json({ success: false, message: 'event_id (UUID) là bắt buộc' });
        }
        if (!borrow_record_id || isNaN(Number(borrow_record_id))) {
            return res.status(400).json({ success: false, message: 'borrow_record_id hợp lệ là bắt buộc' });
        }
        if (!book_copy_id || isNaN(Number(book_copy_id))) {
            return res.status(400).json({ success: false, message: 'book_copy_id hợp lệ là bắt buộc' });
        }
        if (!incident_type || !['damaged', 'missing'].includes(incident_type)) {
            return res.status(400).json({ success: false, message: "incident_type phải là 'damaged' hoặc 'missing'" });
        }

        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();

            // 2. Xác thực tính hợp lệ của phiếu mượn và bản sao sách
            const [borrowRecords] = await conn.execute(
                'SELECT id, user_id, book_copy_id, status FROM borrow_records WHERE id = ?',
                [Number(borrow_record_id)]
            );
            if (borrowRecords.length === 0) {
                await conn.rollback();
                return res.status(404).json({ success: false, message: `Không tìm thấy phiếu mượn ID: ${borrow_record_id}` });
            }

            const [bookCopies] = await conn.execute(
                'SELECT id, book_id, status, qr_code FROM book_copies WHERE id = ?',
                [Number(book_copy_id)]
            );
            if (bookCopies.length === 0) {
                await conn.rollback();
                return res.status(404).json({ success: false, message: `Không tìm thấy bản sao sách ID: ${book_copy_id}` });
            }

            // 3. Tính mã băm chuẩn hóa của business payload
            const currentHash = computeBusinessPayloadHash(req.body);

            // 4. Kiểm tra Idempotency dựa trên event_id
            const [existing] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE event_id = ?',
                [event_id]
            );

            if (existing.length > 0) {
                const record = existing[0];
                if (record.event_payload_hash === currentHash) {
                    await conn.commit();
                    return res.status(200).json({
                        success: true,
                        message: 'Idempotent Replay: Hồ sơ sự cố đã được tạo trước đó với payload trùng khớp',
                        data: record
                    });
                } else {
                    await conn.rollback();
                    return res.status(409).json({
                        success: false,
                        errorCode: 'EVENT_ID_PAYLOAD_MISMATCH',
                        message: 'Mã event_id đã tồn tại nhưng dữ liệu sự kiện gửi lên không trùng khớp.'
                    });
                }
            }

            // 5. Cấp mã sự cố nguyên tử INC-YYYY-XXXX theo múi giờ Thư viện
            const { incidentCode } = await IncidentSequenceService.generateNextIncidentCode(conn);

            // 6. Tính toán snapshot SLA độc lập và các mốc deadline ban đầu
            const startTime = new Date();
            const slaState = IncidentSlaService.computeInitialSlaState(startTime);

            const creatorId = req.user ? req.user.id : null;
            const assigneeId = assigned_to ? Number(assigned_to) : creatorId;

            // 7. Tạo bản ghi hồ sơ sự cố (drop_box_incidents)
            const [insertResult] = await conn.execute(
                `INSERT INTO drop_box_incidents (
                    incident_code, event_id, event_payload_hash, borrow_record_id, book_copy_id,
                    audit_session_id, incident_type, status, assigned_to,
                    sla_config_snapshot, sla_consumed_work_minutes, sla_remaining_work_minutes,
                    last_active_at, sla_internal_deadline, sla_internal_warning_at,
                    initial_notes, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'investigating', ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
                [
                    incidentCode,
                    event_id,
                    currentHash,
                    Number(borrow_record_id),
                    Number(book_copy_id),
                    audit_session_id ? Number(audit_session_id) : null,
                    incident_type,
                    assigneeId,
                    JSON.stringify(slaState.snapshot),
                    slaState.totalMinutes,
                    startTime,
                    slaState.deadline,
                    slaState.warningAt,
                    initial_notes || null,
                    startTime
                ]
            );

            const newIncidentId = insertResult.insertId;

            // 8. Ghi nhật ký kiểm toán bất biến (incident_logs)
            const logMetadata = JSON.stringify({
                event_id,
                payload_hash: currentHash,
                borrow_record_id: Number(borrow_record_id),
                book_copy_id: Number(book_copy_id),
                reported_condition: reported_condition || null
            });

            await conn.execute(
                `INSERT INTO incident_logs (
                    incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [newIncidentId, 'created', null, 'investigating', 'Khởi tạo hồ sơ sự cố mới qua hòm trả sách', 'user', creatorId, logMetadata]
            );

            await conn.commit();

            // 9. Lấy dữ liệu hồ sơ vừa tạo để phản hồi
            const [createdRows] = await db.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ?',
                [newIncidentId]
            );

            return res.status(201).json({
                success: true,
                message: 'Tạo hồ sơ sự cố thành công',
                data: createdRows[0]
            });
        } catch (error) {
            await conn.rollback();
            console.error('Lỗi tạo hồ sơ sự cố:', error);
            return res.status(500).json({ success: false, message: `Lỗi hệ thống: ${error.message}` });
        } finally {
            conn.release();
        }
    }

    /**
     * 2.2. Danh sách hồ sơ sự cố (GET /api/incidents)
     * Quyền:
     * - Staff (librarian, admin, owner): xem toàn bộ
     * - Reader: chỉ xem sự cố liên quan đến phiếu mượn của chính mình
     */
    static async getIncidents(req, res) {
        try {
            const page = Math.max(1, parseInt(req.query.page, 10) || 1);
            const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
            const offset = (page - 1) * limit;

            const {
                search,
                status,
                incident_type,
                assigned_to,
                borrow_record_id,
                from_date,
                to_date
            } = req.query;

            const conditions = [];
            const params = [];

            // Phân quyền: Độc giả chỉ xem sự cố thuộc các phiếu mượn của chính mình
            if (req.user && req.user.role === 'reader') {
                conditions.push('br.user_id = ?');
                params.push(req.user.id);
            }

            if (status) {
                conditions.push('dbi.status = ?');
                params.push(status);
            }
            if (incident_type) {
                conditions.push('dbi.incident_type = ?');
                params.push(incident_type);
            }
            if (assigned_to) {
                conditions.push('dbi.assigned_to = ?');
                params.push(Number(assigned_to));
            }
            if (borrow_record_id) {
                conditions.push('dbi.borrow_record_id = ?');
                params.push(Number(borrow_record_id));
            }
            if (from_date) {
                conditions.push('dbi.created_at >= ?');
                params.push(from_date);
            }
            if (to_date) {
                conditions.push('dbi.created_at <= ?');
                params.push(to_date);
            }
            if (search) {
                conditions.push('(dbi.incident_code LIKE ? OR b.title LIKE ? OR u.card_number LIKE ? OR u.full_name LIKE ?)');
                const term = `%${search.trim()}%`;
                params.push(term, term, term, term);
            }

            const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

            // Đếm tổng số bản ghi
            const countSql = `
                SELECT COUNT(*) AS total
                FROM drop_box_incidents dbi
                JOIN borrow_records br ON dbi.borrow_record_id = br.id
                JOIN users u ON br.user_id = u.id
                JOIN book_copies bc ON dbi.book_copy_id = bc.id
                JOIN books b ON bc.book_id = b.id
                ${whereClause}
            `;
            const [countRows] = await db.execute(countSql, params);
            const total = Number(countRows[0]?.total || 0);

            // Lấy danh sách phân trang
            const dataSql = `
                SELECT 
                    dbi.id, dbi.incident_code, dbi.event_id, dbi.incident_type, dbi.status,
                    dbi.resolution_type, dbi.assigned_to, dbi.sla_consumed_work_minutes,
                    dbi.sla_remaining_work_minutes, dbi.sla_paused_at, dbi.sla_internal_deadline,
                    dbi.sla_reader_deadline, dbi.reader_response_status, dbi.reopen_count,
                    dbi.created_at, dbi.updated_at,
                    br.id AS borrow_record_id, br.borrow_date, br.due_date,
                    u.id AS borrower_id, u.full_name AS borrower_name, u.card_number AS borrower_card,
                    bc.id AS book_copy_id, bc.qr_code AS copy_code,
                    b.id AS book_id, b.title AS book_title,
                    assignee.full_name AS assignee_name
                FROM drop_box_incidents dbi
                JOIN borrow_records br ON dbi.borrow_record_id = br.id
                JOIN users u ON br.user_id = u.id
                JOIN book_copies bc ON dbi.book_copy_id = bc.id
                JOIN books b ON bc.book_id = b.id
                LEFT JOIN users assignee ON dbi.assigned_to = assignee.id
                ${whereClause}
                ORDER BY dbi.created_at DESC
                LIMIT ${limit} OFFSET ${offset}
            `;

            const [rows] = await db.execute(dataSql, params);

            return res.status(200).json({
                success: true,
                data: rows,
                pagination: {
                    total,
                    page,
                    limit,
                    totalPages: Math.ceil(total / limit)
                }
            });
        } catch (error) {
            console.error('Lỗi lấy danh sách hồ sơ sự cố:', error);
            return res.status(500).json({ success: false, message: `Lỗi hệ thống: ${error.message}` });
        }
    }

    /**
     * 2.3. Chi tiết hồ sơ sự cố (GET /api/incidents/:id)
     */
    static async getIncidentById(req, res) {
        try {
            const incidentId = Number(req.params.id);
            if (!incidentId || isNaN(incidentId)) {
                return res.status(400).json({ success: false, message: 'ID hồ sơ không hợp lệ' });
            }

            const sql = `
                SELECT 
                    dbi.*,
                    br.user_id AS borrower_user_id, br.borrow_date, br.due_date, br.status AS borrow_status,
                    u.full_name AS borrower_name, u.email AS borrower_email, u.card_number AS borrower_card, u.phone AS borrower_phone,
                    bc.qr_code AS copy_code, bc.status AS copy_status,
                    b.id AS book_id, b.title AS book_title, b.author_name,
                    assignee.full_name AS assignee_name, assignee.role AS assignee_role,
                    resolver.full_name AS resolver_name,
                    reopener.full_name AS reopener_name
                FROM drop_box_incidents dbi
                JOIN borrow_records br ON dbi.borrow_record_id = br.id
                JOIN users u ON br.user_id = u.id
                JOIN book_copies bc ON dbi.book_copy_id = bc.id
                JOIN books b ON bc.book_id = b.id
                LEFT JOIN users assignee ON dbi.assigned_to = assignee.id
                LEFT JOIN users resolver ON dbi.resolved_by = resolver.id
                LEFT JOIN users reopener ON dbi.reopened_by = reopener.id
                WHERE dbi.id = ?
            `;

            const [rows] = await db.execute(sql, [incidentId]);
            if (rows.length === 0) {
                return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ sự cố' });
            }

            const incident = rows[0];

            // Phân quyền: Độc giả chỉ được xem sự cố của chính mình
            if (req.user && req.user.role === 'reader' && incident.borrower_user_id !== req.user.id) {
                return res.status(403).json({ success: false, message: 'Bạn không có quyền truy cập hồ sơ sự cố này!' });
            }

            // Lấy nhật ký kiểm toán (incident_logs)
            const [logs] = await db.execute(
                `SELECT il.*, u.full_name AS actor_name, u.role AS actor_role
                 FROM incident_logs il
                 LEFT JOIN users u ON il.actor_id = u.id
                 WHERE il.incident_id = ?
                 ORDER BY il.created_at ASC`,
                [incidentId]
            );

            // Lấy danh sách bằng chứng đính kèm (incident_attachments)
            let attachments = [];
            try {
                const [attRows] = await db.execute(
                    `SELECT ia.*, u.full_name AS uploader_name
                     FROM incident_attachments ia
                     JOIN users u ON ia.uploaded_by = u.id
                     WHERE ia.incident_id = ?
                     ORDER BY ia.created_at ASC`,
                    [incidentId]
                );
                attachments = attRows;
            } catch (e) {
                // Bảng có thể chưa được khởi tạo migration
            }

            // Lấy biên bản bàn giao sách nếu có (handover_protocols)
            let handoverProtocol = null;
            try {
                const [hpRows] = await db.execute(
                    `SELECT hp.*, g.full_name AS giver_name, r.full_name AS receiver_name
                     FROM handover_protocols hp
                     JOIN users g ON hp.giver_user_id = g.id
                     JOIN users r ON hp.receiver_user_id = r.id
                     WHERE hp.incident_id = ?`,
                    [incidentId]
                );
                if (hpRows.length > 0) handoverProtocol = hpRows[0];
            } catch (e) { }

            return res.status(200).json({
                success: true,
                data: {
                    ...incident,
                    logs,
                    attachments,
                    handoverProtocol
                }
            });
        } catch (error) {
            console.error('Lỗi lấy chi tiết hồ sơ sự cố:', error);
            return res.status(500).json({ success: false, message: `Lỗi hệ thống: ${error.message}` });
        }
    }

    /**
     * 2.4. Phân công người điều tra (PATCH /api/incidents/:id/assign)
     * Quyền: librarian, admin, owner
     */
    static async assignIncident(req, res) {
        const incidentId = Number(req.params.id);
        const { assigned_to, reason } = req.body;

        if (!assigned_to || isNaN(Number(assigned_to))) {
            return res.status(400).json({ success: false, message: 'assigned_to (ID thủ thư) là bắt buộc' });
        }

        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();

            const [incidents] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [incidentId]
            );
            if (incidents.length === 0) {
                await conn.rollback();
                return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ sự cố' });
            }

            const incident = incidents[0];
            if (incident.status === 'resolved') {
                await conn.rollback();
                return res.status(400).json({
                    success: false,
                    message: 'Không thể phân công hồ sơ đã đóng. Cần mở lại (Reopen) trước khi thao tác!'
                });
            }

            // Kiểm tra người được phân công
            const [users] = await conn.execute(
                'SELECT id, full_name, role, status FROM users WHERE id = ?',
                [Number(assigned_to)]
            );
            if (users.length === 0 || users[0].status !== 'active' || !['librarian', 'admin', 'owner'].includes(users[0].role)) {
                await conn.rollback();
                return res.status(400).json({
                    success: false,
                    message: 'Người được phân công không hợp lệ hoặc không có quyền điều tra sự cố!'
                });
            }

            const oldAssigneeId = incident.assigned_to;
            await conn.execute(
                'UPDATE drop_box_incidents SET assigned_to = ? WHERE id = ?',
                [Number(assigned_to), incidentId]
            );

            // Ghi nhật ký kiểm toán
            const actionType = oldAssigneeId ? 'reassigned' : 'assigned';
            const logReason = reason || (oldAssigneeId ? `Chuyển người phụ trách từ ID ${oldAssigneeId} sang ${assigned_to}` : `Phân công thụ lý cho ${users[0].full_name}`);
            const metadataJson = JSON.stringify({ oldAssigneeId, newAssigneeId: Number(assigned_to) });

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, 'user', ?, ?)`,
                [incidentId, actionType, String(oldAssigneeId || 'null'), String(assigned_to), logReason, req.user.id, metadataJson]
            );

            await conn.commit();

            return res.status(200).json({
                success: true,
                message: 'Phân công người điều tra thành công',
                data: {
                    incidentId,
                    assigned_to: Number(assigned_to),
                    assigned_name: users[0].full_name
                }
            });
        } catch (error) {
            await conn.rollback();
            console.error('Lỗi phân công hồ sơ sự cố:', error);
            return res.status(500).json({ success: false, message: `Lỗi hệ thống: ${error.message}` });
        } finally {
            conn.release();
        }
    }

    /**
     * 2.5. Yêu cầu độc giả giải trình (POST /api/incidents/:id/request-reader-response)
     * Quyền: librarian, admin, owner
     * Chuyển trạng thái sang awaiting_reader và gọi Pause SLA
     */
    static async requestReaderResponse(req, res) {
        const incidentId = Number(req.params.id);
        const { note } = req.body;

        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();

            const [incidents] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [incidentId]
            );
            if (incidents.length === 0) {
                await conn.rollback();
                return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ sự cố' });
            }

            const incident = incidents[0];
            if (incident.status !== 'investigating') {
                await conn.rollback();
                return res.status(400).json({
                    success: false,
                    message: `Hồ sơ đang ở trạng thái '${incident.status}', chỉ có thể yêu cầu giải trình khi đang ở 'investigating'!`
                });
            }

            // Tạm dừng SLA nội bộ bằng service
            const pauseReason = note || 'Thủ thư gửi yêu cầu độc giả giải trình về tình trạng tài liệu';
            const pauseResult = await IncidentSlaService.pauseSla(
                incidentId,
                new Date(),
                { type: 'user', id: req.user.id },
                pauseReason,
                conn
            );

            if (!pauseResult.success) {
                await conn.rollback();
                return res.status(400).json({
                    success: false,
                    message: `Không thể tạm dừng SLA: ${pauseResult.reason}`
                });
            }

            // Tạo bản ghi Outbox Dispatch (Idempotency bảo vệ, không kích hoạt SLA 48h tại đây)
            const dispatchResult = await IncidentOutboxService.createReaderNoticeDispatch({
                incidentId,
                note: note || '',
                connection: conn,
                reqUserId: req.user.id
            });

            await conn.commit();

            return res.status(200).json({
                success: true,
                message: 'Đã chuyển hồ sơ sang chờ độc giả giải trình, tạm dừng SLA nội bộ và tạo thông báo Outbox',
                data: {
                    ...pauseResult,
                    dispatchId: dispatchResult.dispatchId,
                    idempotencyKey: dispatchResult.idempotencyKey
                }
            });
        } catch (error) {
            await conn.rollback();
            console.error('Lỗi yêu cầu độc giả giải trình:', error);
            return res.status(500).json({ success: false, message: `Lỗi hệ thống: ${error.message}` });
        } finally {
            conn.release();
        }
    }

    /**
     * 2.6. Tiếp nhận phản hồi giải trình của độc giả (POST /api/incidents/:id/reader-response)
     * Quyền: Độc giả (sở hữu phiếu mượn) hoặc Thủ thư ghi nhận trực tiếp
     */
    static async submitReaderResponse(req, res) {
        const incidentId = Number(req.params.id);
        const { response_note } = req.body;

        if (!response_note || typeof response_note !== 'string' || response_note.trim().length < 5) {
            return res.status(400).json({
                success: false,
                message: 'Nội dung phản hồi giải trình là bắt buộc và phải có ít nhất 5 ký tự!'
            });
        }

        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();

            const [incidents] = await conn.execute(
                `SELECT dbi.*, br.user_id AS borrower_user_id
                 FROM drop_box_incidents dbi
                 JOIN borrow_records br ON dbi.borrow_record_id = br.id
                 WHERE dbi.id = ? FOR UPDATE`,
                [incidentId]
            );
            if (incidents.length === 0) {
                await conn.rollback();
                return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ sự cố' });
            }

            const incident = incidents[0];

            // Phân quyền: Độc giả chỉ được giải trình cho phiếu mượn của chính mình
            if (req.user && req.user.role === 'reader' && incident.borrower_user_id !== req.user.id) {
                await conn.rollback();
                return res.status(403).json({ success: false, message: 'Bạn không có quyền phản hồi cho hồ sơ này!' });
            }

            // Kiểm tra trạng thái: Chấp nhận khi đang awaiting_reader HOẶC đã timeout (nộp muộn)
            const isCurrentlyAwaiting = incident.status === 'awaiting_reader';
            const isTimedOut = incident.reader_response_status === 'timeout';

            if (!isCurrentlyAwaiting && !isTimedOut) {
                if (incident.reader_response_status === 'responded') {
                    await conn.commit();
                    return res.status(200).json({
                        success: true,
                        message: 'Phản hồi của độc giả đã được ghi nhận trước đó',
                        data: { incidentId, status: incident.status }
                    });
                }
                await conn.rollback();
                return res.status(400).json({
                    success: false,
                    message: `Hồ sơ đang ở trạng thái '${incident.status}', không ở trạng thái chờ độc giả giải trình!`
                });
            }

            // Xác định phản hồi đúng hạn hay muộn (Late response)
            const now = new Date();
            const isLate = Boolean(
                isTimedOut ||
                (incident.sla_reader_deadline && now.getTime() > new Date(incident.sla_reader_deadline).getTime())
            );

            // Cập nhật phản hồi
            await conn.execute(
                `UPDATE drop_box_incidents
                 SET reader_response_status = 'responded',
                     reader_responded_at = ?,
                     reader_response_note = ?
                 WHERE id = ?`,
                [now, response_note.trim(), incidentId]
            );

            // Kích hoạt lại SLA nội bộ (Resume) nếu đang ở awaiting_reader
            let resumeResult = null;
            if (isCurrentlyAwaiting) {
                const resumeReason = isLate ? 'Độc giả nộp giải trình muộn (vượt hạn 48h)' : 'Độc giả nộp giải trình đúng hạn';
                resumeResult = await IncidentSlaService.resumeSla(
                    incidentId,
                    now,
                    { type: 'user', id: req.user.id },
                    resumeReason,
                    conn
                );
            }

            // Ghi nhật ký kiểm toán riêng cho hành động phản hồi
            const logMetadata = JSON.stringify({
                isLate,
                wasTimedOut: isTimedOut,
                responseLength: response_note.trim().length,
                submittedAt: now.toISOString()
            });

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incidentId,
                    'reader_responded',
                    isCurrentlyAwaiting ? 'awaiting_reader' : incident.status,
                    isCurrentlyAwaiting ? 'investigating' : incident.status,
                    isLate ? 'Độc giả nộp giải trình muộn' : 'Độc giả nộp giải trình đúng hạn',
                    'user',
                    req.user.id,
                    logMetadata
                ]
            );

            await conn.commit();

            return res.status(200).json({
                success: true,
                message: isLate ? 'Đã ghi nhận giải trình muộn của độc giả và tiếp tục SLA nội bộ' : 'Đã ghi nhận giải trình của độc giả và tiếp tục SLA nội bộ',
                isLate,
                data: resumeResult || { incidentId, status: incident.status }
            });
        } catch (error) {
            await conn.rollback();
            console.error('Lỗi tiếp nhận phản hồi độc giả:', error);
            return res.status(500).json({ success: false, message: `Lỗi hệ thống: ${error.message}` });
        } finally {
            conn.release();
        }
    }

    /**
     * 2.7. Kết luận giải quyết sự cố (POST /api/incidents/:id/resolve)
     * Quyền: librarian, admin, owner
     * 0% Phí phạt, 0% Công nợ, Không giả mạo ngày trả sách vật lý
     */
    static async resolveIncident(req, res) {
        const incidentId = Number(req.params.id);
        const { resolution_type, resolution_notes } = req.body;

        const validTypes = ['internal_library_loss', 'reader_physical_replacement', 'unrepairable_written_off', 'damage_restored'];
        if (!resolution_type || !validTypes.includes(resolution_type)) {
            return res.status(400).json({
                success: false,
                message: `resolution_type không hợp lệ. Phải là một trong: ${validTypes.join(', ')}`
            });
        }

        if (!resolution_notes || typeof resolution_notes !== 'string' || resolution_notes.trim().length < 10) {
            return res.status(400).json({
                success: false,
                message: 'Nội dung kết luận giải quyết (resolution_notes) là bắt buộc và phải có ít nhất 10 ký tự!'
            });
        }

        try {
            // 1. Phương án: Độc giả bồi hoàn hiện vật sách mới
            if (resolution_type === 'reader_physical_replacement') {
                if (!req.body.replacement_isbn || !String(req.body.replacement_isbn).trim()) {
                    return res.status(400).json({
                        success: false,
                        message: 'Phương án bồi hoàn hiện vật (reader_physical_replacement) bắt buộc phải cung cấp mã ISBN sách thay thế (replacement_isbn)!'
                    });
                }
                const result = await PhysicalRemediationService.resolveWithPhysicalReplacement({
                    incidentId,
                    replacementIsbn: String(req.body.replacement_isbn).trim(),
                    conditionStatus: req.body.condition_status || 'brand_new',
                    notes: resolution_notes.trim(),
                    librarianUserId: req.user.id
                });
                return res.status(200).json({
                    success: true,
                    message: 'Đã đóng hồ sơ sự cố thành công theo phương án bồi hoàn hiện vật',
                    data: {
                        incidentId,
                        status: 'resolved',
                        resolution_type,
                        protocolCode: result.protocolCode,
                        newBookCopyId: result.newBookCopyId
                    }
                });
            }

            // 2. Phương án: Thư viện ghi nhận tổn thất nội bộ
            if (resolution_type === 'internal_library_loss') {
                const result = await PhysicalRemediationService.resolveWithInternalLoss({
                    incidentId,
                    reason: resolution_notes.trim(),
                    librarianUserId: req.user.id
                });
                return res.status(200).json({
                    success: true,
                    message: 'Đã đóng hồ sơ sự cố thành công theo phương án tổn thất nội bộ',
                    data: {
                        incidentId,
                        status: 'resolved',
                        resolution_type,
                        resolved_at: new Date()
                    }
                });
            }

            // 3. Phương án: Sách hư hỏng đã được sửa chữa phục hồi
            if (resolution_type === 'damage_restored') {
                const result = await PhysicalRemediationService.resolveWithRepairedBook({
                    incidentId,
                    repairNotes: resolution_notes.trim(),
                    librarianUserId: req.user.id
                });
                return res.status(200).json({
                    success: true,
                    message: 'Đã đóng hồ sơ sự cố thành công theo phương án sửa chữa phục hồi sách',
                    data: {
                        incidentId,
                        status: 'resolved',
                        resolution_type,
                        resolved_at: new Date()
                    }
                });
            }

            // 4. Phương án: Hư hại nặng không thể phục hồi
            if (resolution_type === 'unrepairable_written_off') {
                const result = await PhysicalRemediationService.resolveWithUnrepairable({
                    incidentId,
                    assessmentNotes: resolution_notes.trim(),
                    librarianUserId: req.user.id
                });
                return res.status(200).json({
                    success: true,
                    message: 'Đã đóng hồ sơ sự cố thành công theo phương án hư hại nặng không thể phục hồi',
                    data: {
                        incidentId,
                        status: 'resolved',
                        resolution_type,
                        resolved_at: new Date()
                    }
                });
            }

            // Fallback đóng thông thường nếu không truyền tham số hiện vật riêng
            const conn = await db.getConnection();
            try {
                await conn.beginTransaction();

                const [incidents] = await conn.execute(
                    'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                    [incidentId]
                );
                if (incidents.length === 0) {
                    await conn.rollback();
                    return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ sự cố' });
                }

                const incident = incidents[0];
                if (incident.status === 'resolved') {
                    await conn.rollback();
                    return res.status(400).json({
                        success: false,
                        message: 'Hồ sơ sự cố này đã được đóng (resolved) trước đó!'
                    });
                }

                const now = new Date();

                await conn.execute(
                    `UPDATE drop_box_incidents
                     SET status = 'resolved',
                         resolution_type = ?,
                         resolution_notes = ?,
                         resolved_by = ?,
                         resolved_at = ?
                     WHERE id = ?`,
                    [resolution_type, resolution_notes.trim(), req.user.id, now, incidentId]
                );

                const logMetadata = JSON.stringify({
                    resolution_type,
                    resolution_notes: resolution_notes.trim(),
                    resolved_by: req.user.id,
                    resolved_at: now.toISOString()
                });

                await conn.execute(
                    `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                    [incidentId, 'resolved', incident.status, 'resolved', `Đóng hồ sơ sự cố theo phương án: ${resolution_type}`, 'user', req.user.id, logMetadata]
                );

                await conn.commit();

                return res.status(200).json({
                    success: true,
                    message: 'Đã đóng hồ sơ sự cố thành công',
                    data: {
                        incidentId,
                        status: 'resolved',
                        resolution_type,
                        resolved_at: now
                    }
                });
            } catch (error) {
                await conn.rollback();
                throw error;
            } finally {
                conn.release();
            }
        } catch (error) {
            console.error('Lỗi đóng hồ sơ sự cố:', error);
            return res.status(500).json({ success: false, message: `Lỗi hệ thống: ${error.message}` });
        }
    }

    /**
     * 2.8. Mở lại hồ sơ đã đóng (POST /api/incidents/:id/reopen)
     * BẮT BUỘC CHỈ ADMIN HOẶC OWNER (Librarian/Reader nhận 403 Forbidden)
     * Lý do tối thiểu 10 ký tự
     */
    static async reopenIncident(req, res) {
        const incidentId = Number(req.params.id);
        const { reason } = req.body;

        // 1. Phân quyền: Nghiêm ngặt chỉ admin hoặc owner
        if (!req.user || !['admin', 'owner'].includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                message: 'Chỉ Giám đốc (Owner) hoặc Quản trị viên (Admin) mới có quyền mở lại hồ sơ sự cố đã đóng!'
            });
        }

        // 2. Kiểm tra lý do bắt buộc (tối thiểu 10 ký tự)
        if (!reason || typeof reason !== 'string' || reason.trim().length < 10) {
            return res.status(400).json({
                success: false,
                message: 'Lý do mở lại hồ sơ là bắt buộc và phải có ít nhất 10 ký tự!'
            });
        }

        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();

            const [incidents] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [incidentId]
            );
            if (incidents.length === 0) {
                await conn.rollback();
                return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ sự cố' });
            }

            const incident = incidents[0];

            // 3. Chỉ cho phép mở lại hồ sơ đang ở trạng thái resolved
            if (incident.status !== 'resolved') {
                await conn.rollback();
                return res.status(400).json({
                    success: false,
                    message: `Hồ sơ đang ở trạng thái '${incident.status}'. Chỉ có thể mở lại hồ sơ đã đóng (resolved)!`
                });
            }

            const now = new Date();
            const newReopenCount = Number(incident.reopen_count || 0) + 1;

            // 4. Cập nhật hồ sơ trở lại investigating
            await conn.execute(
                `UPDATE drop_box_incidents
                 SET status = 'investigating',
                     reopen_count = ?,
                     last_reopened_at = ?,
                     last_reopened_reason = ?,
                     reopened_by = ?,
                     last_active_at = ?
                 WHERE id = ?`,
                [newReopenCount, now, reason.trim(), req.user.id, now, incidentId]
            );

            // 5. Ghi nhật ký kiểm toán bất biến
            const logMetadata = JSON.stringify({
                reopen_count: newReopenCount,
                reopen_reason: reason.trim(),
                reopened_by: req.user.id,
                reopened_at: now.toISOString()
            });

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, 'reopened', 'resolved', 'investigating', ?, 'user', ?, ?)`,
                [incidentId, reason.trim(), req.user.id, logMetadata]
            );

            await conn.commit();

            return res.status(200).json({
                success: true,
                message: 'Mở lại hồ sơ sự cố thành công. Hồ sơ đã chuyển về trạng thái điều tra (investigating).',
                data: {
                    incidentId,
                    status: 'investigating',
                    reopen_count: newReopenCount,
                    last_reopened_at: now
                }
            });
        } catch (error) {
            await conn.rollback();
            console.error('Lỗi mở lại hồ sơ sự cố:', error);
            return res.status(500).json({ success: false, message: `Lỗi hệ thống: ${error.message}` });
        } finally {
            conn.release();
        }
    }
}

module.exports = DropBoxIncidentController;

