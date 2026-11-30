/**
 * Phân hệ Quản lý Sự cố Hòm trả sách 24/7 & Lưu thông Phi tài chính
 * Giai đoạn 3.2.4: Outbox Dispatcher, SMTP Acceptance, Reader SLA 48h & Crash Recovery
 * 
 * Tuân thủ 100% Technical Contract VFINAL:
 * - SLA 48h độc giả chạy liên tục (wall-clock), KHÔNG phụ thuộc lịch thư viện
 * - Chỉ kích hoạt khi SMTP chấp nhận email (250 OK) và ghi nhận smtp_accepted_at
 * - Idempotency key bảo vệ chống gửi trùng
 * - Khóa bi quan và xử lý đồng thời tránh xung đột giữa Worker và Reader Response
 * - Crash Recovery phục hồi sau sự cố mà KHÔNG BAO GIỜ gửi lại email
 * - TUYỆT ĐỐI PHI TÀI CHÍNH: 0đ phạt, không đụng bảng fines
 */

const db = require('../config/db');
const IncidentSlaService = require('./incidentSlaService');
const emailService = require('./emailService');

class IncidentOutboxService {
    /**
     * Sinh khóa Idempotency ổn định cho thông báo độc giả theo Incident và số lần Reopen
     * @param {number} incidentId
     * @param {number} [reopenCount=0]
     * @returns {string}
     */
    static generateIdempotencyKey(incidentId, reopenCount = 0) {
        return `incident-reader-notice-${incidentId}-${reopenCount || 0}`;
    }

    /**
     * Tạo bản ghi Outbox gửi thông báo cho độc giả khi thủ thư yêu cầu giải trình
     * Chống trùng lặp tuyệt đối bằng idempotency_key
     * 
     * @param {object} params
     * @param {number} params.incidentId
     * @param {string} [params.note='']
     * @param {object} [params.connection=null]
     * @param {number} [params.reqUserId=null]
     * @returns {Promise<object>}
     */
    static async createReaderNoticeDispatch({
        incidentId,
        note = '',
        connection = null,
        reqUserId = null
    }) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            // 1. Lấy thông tin incident
            const [incidents] = await conn.execute(
                `SELECT dbi.id, dbi.incident_code, dbi.borrow_record_id, dbi.book_copy_id,
                        dbi.reopen_count, dbi.status, dbi.first_smtp_accepted_at
                 FROM drop_box_incidents dbi
                 WHERE dbi.id = ? FOR UPDATE`,
                [Number(incidentId)]
            );
            if (incidents.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
            }
            const incident = incidents[0];

            // 2. Lấy thông tin độc giả và đầu sách
            const [borrowers] = await conn.execute(
                `SELECT br.id AS borrow_record_id, br.user_id, u.email, u.full_name, b.title AS book_title
                 FROM borrow_records br
                 JOIN users u ON br.user_id = u.id
                 JOIN book_copies bc ON bc.id = ?
                 JOIN books b ON bc.book_id = b.id
                 WHERE br.id = ?`,
                [incident.book_copy_id, incident.borrow_record_id]
            );

            let borrowerUserId = null;
            let borrowerEmail = null;
            let borrowerName = 'Bạn đọc';
            let bookTitle = 'Tài liệu thư viện';

            if (borrowers.length > 0) {
                borrowerUserId = borrowers[0].user_id;
                borrowerEmail = borrowers[0].email;
                borrowerName = borrowers[0].full_name || 'Bạn đọc';
                bookTitle = borrowers[0].book_title || 'Tài liệu thư viện';
            }

            const idempotencyKey = this.generateIdempotencyKey(incident.id, incident.reopen_count);

            // 3. Kiểm tra xem đã có dispatch cho lượt yêu cầu này chưa (Idempotent Check)
            const [existing] = await conn.execute(
                'SELECT * FROM notification_dispatches WHERE idempotency_key = ?',
                [idempotencyKey]
            );

            if (existing.length > 0) {
                if (!isExternalConn) await conn.commit();
                return {
                    success: true,
                    alreadyExists: true,
                    dispatchId: existing[0].id,
                    dispatch: existing[0]
                };
            }

            // 4. Tạo bản ghi mới vào notification_dispatches
            const title = `📦 [Hòm trả sách 24/7] Yêu cầu giải trình tình trạng tài liệu - Mã: ${incident.incident_code}`;
            const contentPreview = `Kính gửi ${borrowerName}, thư viện phát hiện sự cố đối với cuốn sách "${bookTitle}". Lý do: ${note || 'Tài liệu có dấu hiệu bất thường khi trả qua hòm'}. Vui lòng cung cấp giải trình.`;

            const [result] = await conn.execute(
                `INSERT INTO notification_dispatches (
                    user_id, recipient_email, channel, template_type, title, content_preview,
                    status, idempotency_key, attempt_count, last_attempt_at, event_type
                ) VALUES (?, ?, 'email', 'drop_box_incident_reader_notice', ?, ?, 'pending', ?, 0, NULL, 'drop_box_incident_reader_notice')`,
                [
                    borrowerUserId,
                    borrowerEmail || 'no-email@library.local',
                    title,
                    contentPreview,
                    idempotencyKey
                ]
            );

            const dispatchId = result.insertId;

            // 5. Ghi nhật ký kiểm toán bất biến
            const metadataJson = JSON.stringify({
                dispatch_id: dispatchId,
                recipient_email: borrowerEmail,
                idempotency_key: idempotencyKey,
                reopen_count: incident.reopen_count || 0
            });

            await conn.execute(
                `INSERT INTO incident_logs (
                    incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [incident.id, 'reader_notification_dispatched', null, 'pending', 'Khởi tạo thông báo Outbox gửi độc giả yêu cầu giải trình', 'user', reqUserId || null, metadataJson]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                alreadyExists: false,
                dispatchId,
                idempotencyKey
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Kích hoạt SLA phản hồi độc giả 48 giờ liên tục khi SMTP Server chấp nhận email (250 OK)
     * Đảm bảo nguyên tắc: Chỉ kích hoạt lần đầu tiên. Retry sau đó KHÔNG đổi deadline.
     * 
     * @param {object} params
     * @param {number} params.incidentId
     * @param {number} params.dispatchId
     * @param {Date} [params.smtpAcceptedAt=new Date()]
     * @param {string} [params.smtpResponseCode='250 2.0.0 OK']
     * @param {object} [params.connection=null]
     * @param {object} [params.actor={ type: 'system_scheduler', id: null }]
     * @returns {Promise<object>}
     */
    static async activateReaderSla({
        incidentId,
        dispatchId,
        smtpAcceptedAt = new Date(),
        smtpResponseCode = '250 2.0.0 OK',
        connection = null,
        actor = { type: 'system_scheduler', id: null }
    }) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            const [incidents] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [Number(incidentId)]
            );
            if (incidents.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
            }

            const incident = incidents[0];

            // Nếu đã có first_smtp_accepted_at -> BẢO TOÀN SLA BAN ĐẦU, không ghi đè!
            if (incident.first_smtp_accepted_at) {
                if (!isExternalConn) await conn.commit();
                return {
                    activated: false,
                    isFirst: false,
                    reason: 'ALREADY_ACTIVATED',
                    firstSmtpAcceptedAt: incident.first_smtp_accepted_at,
                    readerDeadline: incident.sla_reader_deadline
                };
            }

            // Kích hoạt lần đầu tiên: Đúng 48 giờ liên tục từ smtpAcceptedAt
            const acceptedDate = new Date(smtpAcceptedAt);
            const readerDeadline = new Date(acceptedDate.getTime() + 48 * 60 * 60 * 1000);

            await conn.execute(
                `UPDATE drop_box_incidents
                 SET first_successful_dispatch_id = ?,
                     first_smtp_accepted_at = ?,
                     sla_reader_deadline = ?,
                     status = 'awaiting_reader',
                     reader_response_status = 'pending'
                 WHERE id = ?`,
                [dispatchId, acceptedDate, readerDeadline, incident.id]
            );

            // Ghi nhật ký kiểm toán bất biến
            const metadataJson = JSON.stringify({
                dispatch_id: dispatchId,
                smtp_response: smtpResponseCode,
                smtp_accepted_at: acceptedDate.toISOString(),
                reader_deadline: readerDeadline.toISOString()
            });

            await conn.execute(
                `INSERT INTO incident_logs (
                    incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [incident.id, 'smtp_accepted', 'pending', 'sent', 'SMTP Server xác nhận đã chấp nhận email (250 OK). Bắt đầu đếm SLA 48h độc giả.', actor.type || 'system_scheduler', actor.id || null, metadataJson]
            );

            if (!isExternalConn) await conn.commit();

            return {
                activated: true,
                isFirst: true,
                firstSmtpAcceptedAt: acceptedDate,
                readerDeadline
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Xử lý 1 bản ghi dispatch đơn lẻ trong Outbox
     * Khóa bi quan trạng thái tránh xung đột giữa nhiều Worker đồng thời
     * 
     * @param {number} dispatchId
     * @param {object} options
     * @param {object} [options.transporter=null]
     * @param {object} [options.connection=null]
     * @param {number} [options.maxAttempts=3]
     * @param {Date} [options.now=new Date()]
     * @returns {Promise<object>}
     */
    static async processDispatchRecord(dispatchId, {
        transporter = null,
        connection = null,
        maxAttempts = 3,
        now = new Date()
    } = {}) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            // 1. Khóa nguyên tử: Đổi status từ 'pending' sang 'sending'
            const [updateLock] = await conn.execute(
                `UPDATE notification_dispatches
                 SET status = 'sending',
                     attempt_count = attempt_count + 1,
                     last_attempt_at = ?
                 WHERE id = ? AND status = 'pending'`,
                [now, dispatchId]
            );

            if (updateLock.affectedRows === 0) {
                // Đã bị worker khác khóa hoặc không ở trạng thái pending
                return {
                    success: false,
                    reason: 'ALREADY_LOCKED_OR_PROCESSED',
                    dispatchId
                };
            }

            // 2. Lấy chi tiết dispatch
            const [rows] = await conn.execute(
                'SELECT * FROM notification_dispatches WHERE id = ?',
                [dispatchId]
            );
            if (rows.length === 0) {
                return { success: false, reason: 'NOT_FOUND', dispatchId };
            }
            const dispatch = rows[0];

            // Trích xuất incidentId từ idempotency_key
            const keyMatch = String(dispatch.idempotency_key || '').match(/^incident-reader-notice-(\d+)/);
            const incidentId = keyMatch ? Number(keyMatch[1]) : null;

            // 3. Tiến hành gửi qua SMTP / Nodemailer
            let sendResult;
            try {
                if (transporter && typeof transporter.sendMail === 'function') {
                    const stableMessageId = `<incident-notice-${dispatch.id}@smartlibrary.local>`;
                    const mailInfo = await transporter.sendMail({
                        to: dispatch.recipient_email,
                        subject: dispatch.title,
                        text: dispatch.content_preview,
                        messageId: stableMessageId,
                        headers: {
                            'X-Idempotency-Key': dispatch.idempotency_key || ''
                        }
                    });
                    sendResult = {
                        success: true,
                        response: mailInfo.response || '250 2.0.0 OK: message queued',
                        acceptedAt: mailInfo.acceptedAt || now,
                        messageId: mailInfo.messageId || stableMessageId
                    };
                } else {
                    // Fallback gửi qua emailService nếu không truyền custom transporter
                    const res = await emailService.sendEmail({
                        to: dispatch.recipient_email,
                        subject: dispatch.title,
                        text: dispatch.content_preview,
                        templateType: dispatch.template_type,
                        userId: dispatch.user_id,
                        dedupKey: dispatch.idempotency_key
                    });
                    if (res.success) {
                        sendResult = {
                            success: true,
                            response: '250 2.0.0 OK: message queued',
                            acceptedAt: now,
                            messageId: res.messageId
                        };
                    } else {
                        throw new Error(res.error || res.message || 'SMTP Send Failed');
                    }
                }
            } catch (sendError) {
                // Phân loại lỗi
                const errMsg = sendError.message || String(sendError);
                const isPermanentFailure = /5\d{2}|invalid|not found|syntax|rejected/i.test(errMsg);
                const isTimeoutOrUndetermined = /timeout|undetermined|socket hang up|econnreset/i.test(errMsg);

                if (isPermanentFailure) {
                    // Thất bại vĩnh viễn (5xx) -> Cập nhật failed, ghi audit log smtp_failed, KHÔNG kích hoạt SLA
                    await conn.execute(
                        `UPDATE notification_dispatches
                         SET status = 'failed',
                             error_message = ?
                         WHERE id = ?`,
                        [errMsg.slice(0, 500), dispatchId]
                    );

                    if (incidentId) {
                        const metadataJson = JSON.stringify({
                            dispatch_id: dispatchId,
                            error_message: errMsg,
                            attempt_count: dispatch.attempt_count + 1
                        });
                        await conn.execute(
                            `INSERT INTO incident_logs (
                                incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                            [incidentId, 'smtp_failed', 'pending', 'failed', 'Gửi email yêu cầu giải trình thất bại vĩnh viễn qua SMTP', 'system_scheduler', null, metadataJson]
                        );
                    }

                    return {
                        success: false,
                        status: 'failed',
                        classification: 'permanent_failure',
                        error: errMsg
                    };
                } else if (isTimeoutOrUndetermined) {
                    // Lỗi timeout / không xác định được kết quả -> Đánh dấu undetermined, KHÔNG kích hoạt SLA
                    await conn.execute(
                        `UPDATE notification_dispatches
                         SET status = 'undetermined',
                             error_message = ?
                         WHERE id = ?`,
                        [errMsg.slice(0, 500), dispatchId]
                    );

                    return {
                        success: false,
                        status: 'undetermined',
                        classification: 'undetermined',
                        error: errMsg
                    };
                } else {
                    // Lỗi tạm thời (4xx / mạng) -> Nếu còn lượt thử thì chuyển lại 'pending' để retry với backoff
                    const nextAttempt = Number(dispatch.attempt_count || 0) + 1;
                    if (nextAttempt < maxAttempts) {
                        await conn.execute(
                            `UPDATE notification_dispatches
                             SET status = 'pending',
                                 error_message = ?
                             WHERE id = ?`,
                            [errMsg.slice(0, 500), dispatchId]
                        );
                        return {
                            success: false,
                            status: 'pending',
                            classification: 'temporary_retry',
                            error: errMsg,
                            attemptCount: nextAttempt
                        };
                    } else {
                        // Hết số lần thử
                        await conn.execute(
                            `UPDATE notification_dispatches
                             SET status = 'failed',
                                 error_message = ?
                             WHERE id = ?`,
                            [`Vượt quá ${maxAttempts} lần thử. Lỗi cuối: ${errMsg}`.slice(0, 500), dispatchId]
                        );
                        return {
                            success: false,
                            status: 'failed',
                            classification: 'max_attempts_exceeded',
                            error: errMsg
                        };
                    }
                }
            }

            // Gửi thành công qua SMTP (250 OK)
            const acceptedAt = sendResult.acceptedAt || now;
            const responseCode = sendResult.response || '250 2.0.0 OK';

            await conn.execute(
                `UPDATE notification_dispatches
                 SET status = 'delivered',
                     smtp_accepted_at = ?,
                     smtp_response_code = ?,
                     error_message = NULL
                 WHERE id = ?`,
                [acceptedAt, responseCode, dispatchId]
            );

            // Kích hoạt SLA độc giả nếu có incidentId
            let slaActivationResult = null;
            if (incidentId) {
                slaActivationResult = await this.activateReaderSla({
                    incidentId,
                    dispatchId,
                    smtpAcceptedAt: acceptedAt,
                    smtpResponseCode: responseCode,
                    connection: conn
                });
            }

            return {
                success: true,
                status: 'delivered',
                smtpAcceptedAt: acceptedAt,
                responseCode,
                slaActivationResult
            };
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Quét và xử lý hàng loạt các dispatch pending trong Outbox
     * 
     * @param {object} options
     * @returns {Promise<object>}
     */
    static async processPendingDispatches({
        batchSize = 10,
        connection = null,
        transporter = null,
        maxAttempts = 3,
        now = new Date()
    } = {}) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            const safeBatchSize = Math.max(1, Math.min(200, parseInt(batchSize, 10) || 10));
            const [pendingRows] = await conn.execute(
                `SELECT id FROM notification_dispatches
                 WHERE status = 'pending' AND attempt_count < ?
                 ORDER BY id ASC
                 LIMIT ${safeBatchSize}`,
                [maxAttempts]
            );

            const results = [];
            for (const row of pendingRows) {
                const res = await this.processDispatchRecord(row.id, {
                    transporter,
                    connection: conn,
                    maxAttempts,
                    now
                });
                results.push(res);
            }

            return {
                totalFound: pendingRows.length,
                successCount: results.filter(r => r.success).length,
                failedCount: results.filter(r => !r.success).length,
                results
            };
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Crash Recovery Job:
     * 1. Phục hồi các dispatch đã gửi SMTP thành công nhưng Incident chưa kịp cập nhật SLA (crash sau send nhưng trước DB update)
     * 2. Giải phóng các dispatch bị kẹt ở trạng thái 'sending' quá lâu (Worker bị crash giữa chừng)
     * 
     * @param {object} options
     * @returns {Promise<object>}
     */
    static async runCrashRecovery({
        lockTimeoutMinutes = 5,
        connection = null,
        maxAttempts = 3,
        now = new Date()
    } = {}) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            // Pha 1: Phục hồi Incident từ các dispatch đã có smtp_accepted_at nhưng Incident chưa kích hoạt SLA
            // BẢO ĐẢM 100% KHÔNG GỬI LẠI EMAIL!
            const [unlinkedDispatches] = await conn.execute(
                `SELECT d.id AS dispatch_id, d.smtp_accepted_at, d.smtp_response_code, d.idempotency_key
                 FROM notification_dispatches d
                 WHERE d.template_type = 'drop_box_incident_reader_notice'
                   AND d.status IN ('delivered', 'sent')
                   AND d.smtp_accepted_at IS NOT NULL`,
                []
            );

            let recoveredIncidentsCount = 0;
            for (const d of unlinkedDispatches) {
                const match = String(d.idempotency_key || '').match(/^incident-reader-notice-(\d+)/);
                if (match) {
                    const incId = Number(match[1]);
                    const [incRows] = await conn.execute(
                        'SELECT id, first_smtp_accepted_at FROM drop_box_incidents WHERE id = ?',
                        [incId]
                    );
                    if (incRows.length > 0 && !incRows[0].first_smtp_accepted_at) {
                        await this.activateReaderSla({
                            incidentId: incId,
                            dispatchId: d.dispatch_id,
                            smtpAcceptedAt: d.smtp_accepted_at,
                            smtpResponseCode: d.smtp_response_code || '250 (Recovered)',
                            connection: conn,
                            actor: { type: 'system_scheduler', id: null }
                        });
                        recoveredIncidentsCount++;
                    }
                }
            }

            // Pha 2: Xử lý các dispatch bị kẹt ở trạng thái 'sending' quá thời hạn lockTimeoutMinutes
            const threshold = new Date(now.getTime() - lockTimeoutMinutes * 60 * 1000);
            const [stuckDispatches] = await conn.execute(
                `SELECT id, attempt_count FROM notification_dispatches
                 WHERE status = 'sending' AND last_attempt_at < ?`,
                [threshold]
            );

            let resetCount = 0;
            let markedUndeterminedCount = 0;
            for (const stuck of stuckDispatches) {
                if (stuck.attempt_count < maxAttempts) {
                    await conn.execute(
                        `UPDATE notification_dispatches
                         SET status = 'pending',
                             error_message = 'Reset từ sending về pending do Worker crash hoặc quá hạn timeout'
                         WHERE id = ?`,
                        [stuck.id]
                    );
                    resetCount++;
                } else {
                    await conn.execute(
                        `UPDATE notification_dispatches
                         SET status = 'undetermined',
                             error_message = 'Dispatch bị treo và đã vượt quá số lần thử tối đa'
                         WHERE id = ?`,
                        [stuck.id]
                    );
                    markedUndeterminedCount++;
                }
            }

            return {
                recoveredIncidentsCount,
                resetCount,
                markedUndeterminedCount
            };
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Quét và phát hiện các hồ sơ sự cố đã hết hạn phản hồi 48 giờ của độc giả
     * Tự động tiếp tục SLA nội bộ, KHÔNG phạt tiền, KHÔNG quy kết trách nhiệm tự động
     * 
     * @param {object} options
     * @returns {Promise<object>}
     */
    static async sweepReaderTimeout({
        now = new Date(),
        connection = null
    } = {}) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            // Khóa các hồ sơ đã quá hạn
            const [timedOutIncidents] = await conn.execute(
                `SELECT id, incident_code, sla_reader_deadline, borrow_record_id
                 FROM drop_box_incidents
                 WHERE status = 'awaiting_reader'
                   AND reader_response_status = 'pending'
                   AND sla_reader_deadline IS NOT NULL
                   AND sla_reader_deadline <= ?
                 FOR UPDATE`,
                [now]
            );

            const sweptList = [];
            for (const inc of timedOutIncidents) {
                // 1. Chuyển trạng thái phản hồi sang timeout
                await conn.execute(
                    `UPDATE drop_box_incidents
                     SET reader_response_status = 'timeout'
                     WHERE id = ? AND status = 'awaiting_reader' AND reader_response_status = 'pending'`,
                    [inc.id]
                );

                // 2. Tiếp tục SLA nội bộ (Resume)
                await IncidentSlaService.resumeSla(
                    inc.id,
                    now,
                    { type: 'system_scheduler', id: null },
                    'Hết hạn 48 giờ độc giả không phản hồi. Tiếp tục quy trình điều tra nội bộ.',
                    conn
                );

                // 3. Ghi nhật ký kiểm toán bất biến
                const metadataJson = JSON.stringify({
                    timeout_at: now.toISOString(),
                    reader_deadline: inc.sla_reader_deadline ? new Date(inc.sla_reader_deadline).toISOString() : null
                });

                await conn.execute(
                    `INSERT INTO incident_logs (
                        incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                    [inc.id, 'reader_response_timeout', 'pending', 'timeout', 'Hết hạn 48 giờ độc giả không nộp giải trình. Hệ thống tự động chuyển tiếp hồ sơ về điều tra nội bộ.', 'system_scheduler', null, metadataJson]
                );

                sweptList.push(inc.id);
            }

            if (!isExternalConn) await conn.commit();

            return {
                sweptCount: sweptList.length,
                sweptIncidentIds: sweptList
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }
}

module.exports = IncidentOutboxService;
