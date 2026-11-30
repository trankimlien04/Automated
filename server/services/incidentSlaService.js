const db = require('../config/db');
const slaCalculator = require('../utils/slaCalculator');

/**
 * Service Quản lý SLA Sự cố Hòm trả sách (Incident SLA Service)
 * Quản lý vòng đời SLA:
 * - Khởi tạo SLA 1.440 phút làm việc hiệu dụng & Snapshot độc lập.
 * - Pause SLA khi chuyển sang awaiting_reader (Khóa bi quan FOR UPDATE).
 * - Resume SLA khi độc giả phản hồi hoặc hết 48h (Tịnh tiến hạn chót mới theo phút còn lại).
 * - Cron Sweep quét tự động phát hiện cảnh báo 12h và quá hạn, có sentinel chống spam.
 */
class IncidentSlaService {
    /**
     * Khởi tạo cấu hình và các mốc SLA cho hồ sơ sự cố mới
     * @param {Date} [startTime=new Date()]
     * @param {object} [customConfig=null]
     * @returns {{snapshot: object, deadline: Date, warningAt: Date, totalMinutes: number}}
     */
    static computeInitialSlaState(startTime = new Date(), customConfig = null) {
        const snapshot = slaCalculator.createDefaultSlaSnapshot(customConfig || {});
        const totalMinutes = snapshot.totalWorkMinutes || 1440;
        const warningMinutes = snapshot.warningWorkMinutes || 720;

        const deadline = slaCalculator.calculateDeadlineFromWorkingMinutes(startTime, totalMinutes, snapshot);
        const warningAt = slaCalculator.calculateDeadlineFromWorkingMinutes(startTime, warningMinutes, snapshot);

        return {
            snapshot,
            deadline,
            warningAt,
            totalMinutes,
            warningMinutes
        };
    }

    /**
     * Tạm dừng SLA nội bộ (Pause) khi chuyển sang awaiting_reader
     * Bắt buộc sử dụng khóa bi quan SELECT ... FOR UPDATE
     * 
     * @param {number} incidentId
     * @param {Date} [pauseTime=new Date()]
     * @param {object} [actor={ type: 'user', id: 1 }]
     * @param {string} [reason='Tạm dừng SLA nội bộ để chờ độc giả phản hồi']
     * @param {object} [connection=null] - Bắt buộc trong transaction
     * @returns {Promise<object>}
     */
    static async pauseSla(incidentId, pauseTime = new Date(), actor = { type: 'user', id: 1 }, reason = 'Tạm dừng SLA nội bộ để chờ độc giả phản hồi', connection = null) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            // 1. Khóa bi quan bản ghi sự cố
            const [rows] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [incidentId]
            );

            if (rows.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID: ${incidentId}`);
            }

            const incident = rows[0];

            // 2. Kiểm tra điều kiện Pause hợp lệ (Idempotency Guard)
            if (incident.status !== 'investigating' || incident.sla_paused_at !== null) {
                if (!isExternalConn) await conn.rollback();
                return {
                    success: false,
                    reason: 'ALREADY_PAUSED_OR_NOT_INVESTIGATING',
                    currentStatus: incident.status,
                    slaPausedAt: incident.sla_paused_at,
                    incident
                };
            }

            // 3. Phân tích snapshot cấu hình SLA
            const snapshot = typeof incident.sla_config_snapshot === 'string'
                ? JSON.parse(incident.sla_config_snapshot)
                : incident.sla_config_snapshot;

            // 4. Tính toán số phút làm việc hiệu dụng đã tiêu hao trong đợt hoạt động này
            const lastActive = new Date(incident.last_active_at || incident.created_at);
            const elapsedMinutes = slaCalculator.getEffectiveWorkingMinutes(lastActive, pauseTime, snapshot);

            const consumedMinutes = Number(incident.sla_consumed_work_minutes || 0) + elapsedMinutes;
            const remainingMinutes = Math.max(0, Number(incident.sla_remaining_work_minutes || 1440) - elapsedMinutes);
            const pauseCount = Number(incident.sla_pause_count || 0) + 1;

            // 5. Cập nhật hồ sơ sự cố
            await conn.execute(
                `UPDATE drop_box_incidents
                 SET status = 'awaiting_reader',
                     sla_consumed_work_minutes = ?,
                     sla_remaining_work_minutes = ?,
                     sla_paused_at = ?,
                     sla_pause_count = ?
                 WHERE id = ?`,
                [consumedMinutes, remainingMinutes, pauseTime, pauseCount, incidentId]
            );

            // 6. Ghi nhật ký kiểm toán bất biến
            const metadataJson = JSON.stringify({
                elapsedMinutes,
                consumedMinutes,
                remainingMinutes,
                pauseCount,
                pauseTime: pauseTime.toISOString()
            });

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, 'sla_paused', 'investigating', 'awaiting_reader', ?, ?, ?, ?)`,
                [incidentId, reason, actor.type, actor.id || null, metadataJson]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                incidentId,
                elapsedMinutes,
                consumedMinutes,
                remainingMinutes,
                pauseCount,
                status: 'awaiting_reader'
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Kích hoạt lại SLA nội bộ (Resume) khi độc giả phản hồi hoặc hết 48h
     * Bắt buộc sử dụng khóa bi quan SELECT ... FOR UPDATE
     * 
     * @param {number} incidentId
     * @param {Date} [resumeTime=new Date()]
     * @param {object} [actor={ type: 'user', id: null }]
     * @param {string} [reason='Tiếp tục SLA nội bộ sau khi kết thúc chờ độc giả']
     * @param {object} [connection=null]
     * @returns {Promise<object>}
     */
    static async resumeSla(incidentId, resumeTime = new Date(), actor = { type: 'user', id: null }, reason = 'Tiếp tục SLA nội bộ sau khi kết thúc chờ độc giả', connection = null) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            // 1. Khóa bi quan bản ghi sự cố
            const [rows] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [incidentId]
            );

            if (rows.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID: ${incidentId}`);
            }

            const incident = rows[0];

            // 2. Kiểm tra điều kiện Resume hợp lệ (Idempotency Guard)
            if (incident.status !== 'awaiting_reader' || incident.sla_paused_at === null) {
                if (!isExternalConn) await conn.rollback();
                return {
                    success: false,
                    reason: 'NOT_PAUSED',
                    currentStatus: incident.status,
                    slaPausedAt: incident.sla_paused_at,
                    incident
                };
            }

            // 3. Phân tích snapshot cấu hình SLA gốc
            const snapshot = typeof incident.sla_config_snapshot === 'string'
                ? JSON.parse(incident.sla_config_snapshot)
                : incident.sla_config_snapshot;

            const remainingMinutes = Number(incident.sla_remaining_work_minutes || 0);
            const consumedMinutes = Number(incident.sla_consumed_work_minutes || 0);

            // 4. Tính toán deadline mới tịnh tiến từ mốc resumeTime theo số phút còn lại
            const newDeadline = slaCalculator.calculateDeadlineFromWorkingMinutes(resumeTime, remainingMinutes, snapshot);

            // Tính mốc cảnh báo mới
            let newWarningAt;
            if (consumedMinutes < 720) {
                const warningRemainingMinutes = 720 - consumedMinutes;
                newWarningAt = slaCalculator.calculateDeadlineFromWorkingMinutes(resumeTime, warningRemainingMinutes, snapshot);
            } else {
                // Đã tiêu hao vượt 720 phút trước khi Pause -> Cảnh báo sẵn sàng kích hoạt ngay
                newWarningAt = resumeTime;
            }

            // 5. Cập nhật hồ sơ sự cố
            await conn.execute(
                `UPDATE drop_box_incidents
                 SET status = 'investigating',
                     last_active_at = ?,
                     sla_paused_at = NULL,
                     sla_internal_deadline = ?,
                     sla_internal_warning_at = ?
                 WHERE id = ?`,
                [resumeTime, newDeadline, newWarningAt, incidentId]
            );

            // 6. Ghi nhật ký kiểm toán bất biến
            const metadataJson = JSON.stringify({
                resumeTime: resumeTime.toISOString(),
                remainingMinutes,
                consumedMinutes,
                newDeadline: newDeadline.toISOString(),
                newWarningAt: newWarningAt.toISOString()
            });

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, 'sla_resumed', 'awaiting_reader', 'investigating', ?, ?, ?, ?)`,
                [incidentId, reason, actor.type, actor.id || null, metadataJson]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                incidentId,
                status: 'investigating',
                newDeadline,
                newWarningAt,
                remainingMinutes
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Cron Sweep Quét Tiến độ SLA và Phát hiện Cảnh báo / Quá hạn
     * Thực hiện kiểm tra nguyên tử:
     * - Phát hiện mốc cảnh báo 12h: Dùng sentinel warning_sent_at chống gửi trùng.
     * - Phát hiện quá hạn 24h: Đánh dấu leo thang is_escalated mà không đóng hồ sơ.
     * 
     * @param {Date} [currentTime=new Date()]
     * @param {object} [connection=null]
     * @returns {Promise<{scannedCount: number, warningsSent: number, escalatedCount: number}>}
     */
    static async runSlaSweep(currentTime = new Date(), connection = null) {
        const conn = connection || db;
        let warningsSent = 0;
        let escalatedCount = 0;

        // Quét các hồ sơ đang điều tra (investigating)
        const [incidents] = await conn.execute(
            `SELECT id, incident_code, sla_remaining_work_minutes, sla_internal_warning_at, 
                    sla_internal_deadline, warning_sent_at, is_escalated, assigned_to
             FROM drop_box_incidents
             WHERE status = 'investigating'`
        );

        for (const inc of incidents) {
            const warningAt = new Date(inc.sla_internal_warning_at);
            const deadlineAt = new Date(inc.sla_internal_deadline);

            // 1. Kiểm tra Mốc Cảnh báo 12h (720 phút)
            if (inc.warning_sent_at === null && currentTime.getTime() >= warningAt.getTime()) {
                // Cập nhật nguyên tử sentinel warning_sent_at
                const [updateResult] = await conn.execute(
                    `UPDATE drop_box_incidents
                     SET warning_sent_at = ?
                     WHERE id = ? AND warning_sent_at IS NULL AND status = 'investigating'`,
                    [currentTime, inc.id]
                );

                if (updateResult.affectedRows === 1) {
                    warningsSent++;

                    // Ghi nhận lệnh phát thông báo vào notification_dispatches
                    const dedupKey = `incident-sla-warn-${inc.id}`;
                    await conn.execute(
                        `INSERT INTO notification_dispatches 
                         (user_id, recipient_email, channel, template_type, title, content_preview, status, idempotency_key)
                         VALUES (?, 'librarian@library.com', 'in_app', 'drop_box_sla_warning_12h', ?, ?, 'sent', ?)
                         ON DUPLICATE KEY UPDATE last_attempt_at = NOW()`,
                        [
                            inc.assigned_to || 1,
                            `⚠️ Cảnh báo SLA 12h sự cố: ${inc.incident_code}`,
                            `Hồ sơ sự cố ${inc.incident_code} đã tiêu hao quá 720 phút làm việc. Hạn chót còn lại dưới 12 giờ làm việc.`,
                            dedupKey
                        ]
                    );

                    // Ghi nhật ký kiểm toán bất biến
                    await conn.execute(
                        `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                         VALUES (?, 'sla_warning_sent', NULL, 'warning_sent', 'Cron Sweep phát hiện hồ sơ vượt mốc cảnh báo 720 phút làm việc', 'system_scheduler', NULL, ?)`,
                        [inc.id, JSON.stringify({ warningAt: warningAt.toISOString(), triggerTime: currentTime.toISOString() })]
                    );
                }
            }

            // 2. Kiểm tra Mốc Quá hạn SLA 24h (1.440 phút)
            if (!inc.is_escalated && currentTime.getTime() >= deadlineAt.getTime()) {
                const [escResult] = await conn.execute(
                    `UPDATE drop_box_incidents
                     SET is_escalated = 1,
                         escalation_level = 1,
                         escalated_at = ?
                     WHERE id = ? AND is_escalated = 0 AND status = 'investigating'`,
                    [currentTime, inc.id]
                );

                if (escResult.affectedRows === 1) {
                    escalatedCount++;

                    // Tuyệt đối không tự ý đóng hồ sơ hay phạt độc giả, chỉ ghi nhận leo thang
                    await conn.execute(
                        `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                         VALUES (?, 'status_changed', 'investigating', 'investigating', 'Cron Sweep phát hiện hồ sơ đã vượt quá 1.440 phút SLA. Tự động leo thang cấp 1.', 'system_scheduler', NULL, ?)`,
                        [inc.id, JSON.stringify({ deadlineAt: deadlineAt.toISOString(), escalatedAt: currentTime.toISOString() })]
                    );
                }
            }
        }

        return {
            scannedCount: incidents.length,
            warningsSent,
            escalatedCount
        };
    }
}

module.exports = IncidentSlaService;

