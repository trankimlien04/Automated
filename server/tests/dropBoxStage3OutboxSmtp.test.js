/**
 * Phân hệ Quản lý Sự cố Hòm trả sách 24/7 & Lưu thông Phi tài chính
 * Giai đoạn 3.2.4: Outbox Dispatcher, SMTP Acceptance, Reader SLA 48h & Crash Recovery
 * 
 * Kiểm thử 15 ca kịch bản theo Hợp đồng Kỹ thuật VFINAL:
 * 1. Tạo Outbox khi thủ thư yêu cầu giải trình
 * 2. Outbox pending không kích hoạt SLA 48 giờ
 * 3. SMTP acceptance lần đầu kích hoạt SLA chính xác (+48h)
 * 4. SMTP retry không thay đổi deadline ban đầu
 * 5. SMTP thất bại không kích hoạt SLA
 * 6. Worker crash trước khi gửi (dispatch pending)
 * 7. Worker crash sau SMTP acceptance nhưng trước DB update (Crash Recovery không gửi lại mail)
 * 8. Nhiều Worker cùng xử lý một dispatch (Khóa đồng thời)
 * 9. SMTP timeout với kết quả không xác định (undetermined)
 * 10. Phục hồi sau restart (Stuck in sending > timeout)
 * 11. Hai request cùng kích hoạt SLA (Idempotent lock)
 * 12. Độc giả phản hồi đúng hạn
 * 13. Độc giả phản hồi muộn (Vẫn tiếp nhận và ghi nhận muộn)
 * 14. Cron timeout và phản hồi xảy ra đồng thời (Race condition)
 * 15. Không gửi trùng dispatch theo cùng idempotency key
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const IncidentOutboxService = require('../services/incidentOutboxService');
const DropBoxIncidentController = require('../controllers/dropBoxIncidentController');
const IncidentSlaService = require('../services/incidentSlaService');

test('Phân hệ Giai đoạn 3.2.4 - Outbox Dispatch, SMTP Acceptance, SLA 48h Độc giả & Crash Recovery', async (t) => {
    // -------------------------------------------------------------
    // Mock Database In-Memory State
    // -------------------------------------------------------------
    let mockIncidents = [];
    let mockDispatches = [];
    let mockIncidentLogs = [];
    let mockBorrowRecords = [];
    let mockBookCopies = [];
    let mockUsers = [];

    function resetMockDb() {
        mockIncidents = [
            {
                id: 1,
                incident_code: 'INC-2026-0001',
                event_id: 'uuid-event-001',
                event_payload_hash: 'hash-001',
                borrow_record_id: 101,
                book_copy_id: 201,
                status: 'investigating',
                reopen_count: 0,
                first_successful_dispatch_id: null,
                first_smtp_accepted_at: null,
                sla_reader_deadline: null,
                reader_response_status: 'pending',
                reader_responded_at: null,
                reader_response_note: null,
                sla_consumed_work_minutes: 0,
                sla_remaining_work_minutes: 1440,
                sla_paused_at: null,
                sla_pause_count: 0,
                last_active_at: new Date('2026-11-23T08:00:00.000Z'),
                sla_internal_deadline: new Date('2026-11-25T17:00:00.000Z'),
                sla_internal_warning_at: new Date('2026-11-24T12:00:00.000Z'),
                sla_config_snapshot: JSON.stringify({
                    standardWorkMinutes: 1440,
                    warningThresholdMinutes: 720,
                    shifts: [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:00' }],
                    workDays: [1, 2, 3, 4, 5],
                    holidays: []
                })
            }
        ];

        mockDispatches = [];
        mockIncidentLogs = [];

        mockBorrowRecords = [
            { id: 101, user_id: 1001, book_copy_id: 201, status: 'borrowing' }
        ];

        mockBookCopies = [
            { id: 201, book_id: 301, status: 'borrowed', qr_code: 'QR-BOOK-201' }
        ];

        mockUsers = [
            { id: 1001, full_name: 'Độc Giả Nguyễn Văn A', email: 'reader.a@test.com', role: 'reader', status: 'active' },
            { id: 10, full_name: 'Thủ Thư Lê Thị B', email: 'librarian@test.com', role: 'librarian', status: 'active' }
        ];
    }

    resetMockDb();

    // Mock Connection và db.execute
    const mockConnection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, params = []) => {
            // 1. SELECT from drop_box_incidents (with or without JOIN)
            if (/FROM\s+drop_box_incidents/i.test(sql) && /WHERE\s+(?:dbi\.)?id\s*=\s*\?/i.test(sql)) {
                const inc = mockIncidents.find(i => i.id === params[0]);
                if (!inc) return [[]];
                const br = mockBorrowRecords.find(b => b.id === inc.borrow_record_id);
                return [[{ ...inc, borrower_user_id: br ? br.user_id : null }]];
            }

            // 1b. SELECT timed out incidents
            if (/FROM\s+drop_box_incidents/i.test(sql) && /sla_reader_deadline\s*<=\s*\?/i.test(sql)) {
                const nowTime = params[0] instanceof Date ? params[0] : new Date(params[0]);
                const found = mockIncidents.filter(i =>
                    i.status === 'awaiting_reader' &&
                    i.reader_response_status === 'pending' &&
                    i.sla_reader_deadline &&
                    new Date(i.sla_reader_deadline) <= nowTime
                );
                return [found];
            }

            // 2. SELECT from borrow_records with JOIN
            if (sql.includes('FROM borrow_records br') && sql.includes('JOIN users u')) {
                const br = mockBorrowRecords.find(r => r.id === params[1]);
                const user = br ? mockUsers.find(u => u.id === br.user_id) : null;
                return [[{
                    borrow_record_id: br ? br.id : null,
                    user_id: user ? user.id : null,
                    email: user ? user.email : 'reader.a@test.com',
                    full_name: user ? user.full_name : 'Bạn đọc',
                    book_title: 'Sách Lập Trình Node.js'
                }]];
            }

            // 3. SELECT from notification_dispatches by idempotency_key
            if (sql.includes('FROM notification_dispatches WHERE idempotency_key = ?')) {
                const found = mockDispatches.filter(d => d.idempotency_key === params[0]);
                return [found];
            }

            // 4. SELECT from notification_dispatches by id
            if (sql.includes('FROM notification_dispatches WHERE id = ?')) {
                const found = mockDispatches.filter(d => d.id === params[0]);
                return [found];
            }

            // 5. SELECT pending notification_dispatches
            if (sql.includes('FROM notification_dispatches') && sql.includes("WHERE status = 'pending'")) {
                const maxAtt = params[0] || 3;
                const limit = params[1] || 10;
                const found = mockDispatches
                    .filter(d => d.status === 'pending' && d.attempt_count < maxAtt)
                    .slice(0, limit);
                return [found.map(d => ({ id: d.id }))];
            }

            // 6. SELECT unlinked delivered dispatches for crash recovery
            if (sql.includes('FROM notification_dispatches d') && sql.includes("template_type = 'drop_box_incident_reader_notice'")) {
                const found = mockDispatches.filter(d =>
                    d.template_type === 'drop_box_incident_reader_notice' &&
                    ['delivered', 'sent'].includes(d.status) &&
                    d.smtp_accepted_at
                );
                return [found.map(d => ({
                    dispatch_id: d.id,
                    smtp_accepted_at: d.smtp_accepted_at,
                    smtp_response_code: d.smtp_response_code,
                    idempotency_key: d.idempotency_key
                }))];
            }

            // 7. SELECT stuck sending dispatches
            if (sql.includes('FROM notification_dispatches') && sql.includes("WHERE status = 'sending' AND last_attempt_at < ?")) {
                const threshold = params[0] instanceof Date ? params[0] : new Date(params[0]);
                const found = mockDispatches.filter(d =>
                    d.status === 'sending' &&
                    d.last_attempt_at &&
                    new Date(d.last_attempt_at) < threshold
                );
                return [found.map(d => ({ id: d.id, attempt_count: d.attempt_count }))];
            }

            // 8. INSERT into notification_dispatches
            if (sql.includes('INSERT INTO notification_dispatches')) {
                const newId = mockDispatches.length + 1;
                const record = {
                    id: newId,
                    user_id: params[0],
                    recipient_email: params[1],
                    channel: 'email',
                    template_type: 'drop_box_incident_reader_notice',
                    title: params[2],
                    content_preview: params[3],
                    status: 'pending',
                    idempotency_key: params[4],
                    attempt_count: 0,
                    last_attempt_at: null,
                    smtp_accepted_at: null,
                    smtp_response_code: null,
                    error_message: null
                };
                mockDispatches.push(record);
                return [{ insertId: newId, affectedRows: 1 }];
            }

            // 9. UPDATE notification_dispatches
            if (/UPDATE\s+notification_dispatches/i.test(sql)) {
                // Lock atomic: status = 'sending' WHERE id = ? AND status = 'pending'
                if (/SET\s+status\s*=\s*'sending'/i.test(sql)) {
                    const nowAttempt = params[0];
                    const targetId = params[1];
                    const d = mockDispatches.find(item => item.id === targetId && item.status === 'pending');
                    if (d) {
                        d.status = 'sending';
                        d.attempt_count = (d.attempt_count || 0) + 1;
                        d.last_attempt_at = nowAttempt;
                        return [{ affectedRows: 1 }];
                    }
                    return [{ affectedRows: 0 }];
                }

                // Update to delivered
                if (/SET\s+status\s*=\s*'delivered'/i.test(sql)) {
                    const acceptedAt = params[0];
                    const code = params[1];
                    const targetId = params[2];
                    const d = mockDispatches.find(item => item.id === targetId);
                    if (d) {
                        d.status = 'delivered';
                        d.smtp_accepted_at = acceptedAt;
                        d.smtp_response_code = code;
                        d.error_message = null;
                        return [{ affectedRows: 1 }];
                    }
                }

                // Update to failed / undetermined / pending
                const targetId = params[params.length - 1];
                const d = mockDispatches.find(item => item.id === targetId);
                if (d) {
                    if (/SET\s+status\s*=\s*'failed'/i.test(sql)) d.status = 'failed';
                    if (/SET\s+status\s*=\s*'undetermined'/i.test(sql)) d.status = 'undetermined';
                    if (/SET\s+status\s*=\s*'pending'/i.test(sql)) d.status = 'pending';
                    d.error_message = params[0];
                    return [{ affectedRows: 1 }];
                }
                return [{ affectedRows: 1 }];
            }

            // 10. UPDATE drop_box_incidents
            if (/UPDATE\s+drop_box_incidents/i.test(sql)) {
                const targetId = params[params.length - 1];
                const inc = mockIncidents.find(i => i.id === targetId);
                if (inc) {
                    if (sql.includes('first_successful_dispatch_id = ?')) {
                        inc.first_successful_dispatch_id = params[0];
                        inc.first_smtp_accepted_at = params[1];
                        inc.sla_reader_deadline = params[2];
                        inc.status = 'awaiting_reader';
                        inc.reader_response_status = 'pending';
                    }
                    if (sql.includes("SET reader_response_status = 'timeout'")) {
                        inc.reader_response_status = 'timeout';
                    }
                    if (sql.includes("SET reader_response_status = 'responded'")) {
                        inc.reader_response_status = 'responded';
                        inc.reader_responded_at = params[0];
                        inc.reader_response_note = params[1];
                    }
                    if (sql.includes("SET status = 'awaiting_reader'")) {
                        inc.status = 'awaiting_reader';
                        inc.sla_consumed_work_minutes = params[0];
                        inc.sla_remaining_work_minutes = params[1];
                        inc.sla_paused_at = params[2];
                        inc.sla_pause_count = params[3];
                    }
                    if (sql.includes("SET status = 'investigating'")) {
                        inc.status = 'investigating';
                        inc.last_active_at = params[0];
                        inc.sla_paused_at = null;
                        inc.sla_internal_deadline = params[1];
                        inc.sla_internal_warning_at = params[2];
                    }
                }
                return [{ affectedRows: 1 }];
            }

            // 11. INSERT into incident_logs
            if (sql.includes('INSERT INTO incident_logs')) {
                mockIncidentLogs.push({
                    id: mockIncidentLogs.length + 1,
                    incident_id: params[0],
                    action_type: params[1],
                    old_state: params[2],
                    new_state: params[3],
                    reason: params[4],
                    actor_type: params[5],
                    actor_id: params[6],
                    metadata: params[7]
                });
                return [{ insertId: mockIncidentLogs.length, affectedRows: 1 }];
            }

            if (sql.trim().toUpperCase().startsWith('SELECT')) {
                return [[]];
            }
            return [{ affectedRows: 1 }];
        }
    };

    // Override db.getConnection and db.execute
    const originalGetConn = require('../config/db').getConnection;
    const originalExecute = require('../config/db').execute;
    require('../config/db').getConnection = async () => mockConnection;
    require('../config/db').execute = mockConnection.execute;

    t.after(() => {
        require('../config/db').getConnection = originalGetConn;
        require('../config/db').execute = originalExecute;
    });

    // =============================================================
    // 15 TEST SCENARIOS GĐ3.2.4
    // =============================================================

    await t.test('1. Tạo Outbox khi thủ thư yêu cầu giải trình', async () => {
        resetMockDb();

        const result = await IncidentOutboxService.createReaderNoticeDispatch({
            incidentId: 1,
            note: 'Sách bị rách trang 15-20',
            reqUserId: 10
        });

        assert.equal(result.success, true);
        assert.equal(result.alreadyExists, false);
        assert.equal(mockDispatches.length, 1);
        assert.equal(mockDispatches[0].status, 'pending');
        assert.equal(mockDispatches[0].idempotency_key, 'incident-reader-notice-1-0');
        assert.equal(mockDispatches[0].attempt_count, 0);

        // Kiểm tra audit log
        const log = mockIncidentLogs.find(l => l.action_type === 'reader_notification_dispatched');
        assert.ok(log, 'Phải có audit log reader_notification_dispatched');
        assert.equal(log.actor_id, 10);
    });

    await t.test('2. Outbox pending không kích hoạt SLA 48 giờ', async () => {
        // Incident vẫn chưa có deadline hay first_smtp_accepted_at
        assert.equal(mockIncidents[0].first_smtp_accepted_at, null);
        assert.equal(mockIncidents[0].sla_reader_deadline, null);
    });

    await t.test('3. SMTP acceptance lần đầu kích hoạt SLA chính xác (+48h)', async () => {
        const acceptTime = new Date('2026-11-23T09:00:00.000Z');
        const mockTransporter = {
            sendMail: async () => ({
                response: '250 2.0.0 OK: message queued 12345',
                acceptedAt: acceptTime,
                messageId: '<test-msg-001@smartlibrary.local>'
            })
        };

        const res = await IncidentOutboxService.processDispatchRecord(1, {
            transporter: mockTransporter,
            now: acceptTime
        });

        assert.equal(res.success, true);
        assert.equal(res.status, 'delivered');
        assert.equal(mockDispatches[0].status, 'delivered');
        assert.equal(mockDispatches[0].smtp_response_code, '250 2.0.0 OK: message queued 12345');

        // Kiểm tra SLA độc giả
        assert.equal(mockIncidents[0].first_successful_dispatch_id, 1);
        assert.equal(mockIncidents[0].first_smtp_accepted_at.toISOString(), acceptTime.toISOString());

        const expectedDeadline = new Date(acceptTime.getTime() + 48 * 60 * 60 * 1000);
        assert.equal(mockIncidents[0].sla_reader_deadline.toISOString(), expectedDeadline.toISOString());

        // Kiểm tra audit log smtp_accepted
        const log = mockIncidentLogs.find(l => l.action_type === 'smtp_accepted');
        assert.ok(log, 'Phải ghi nhận audit log smtp_accepted');
    });

    await t.test('4. SMTP retry không thay đổi deadline ban đầu', async () => {
        const originalAccepted = mockIncidents[0].first_smtp_accepted_at;
        const originalDeadline = mockIncidents[0].sla_reader_deadline;

        // Giả lập lần gửi lại 3 giờ sau
        const retryTime = new Date(originalAccepted.getTime() + 3 * 60 * 60 * 1000);
        const retryRes = await IncidentOutboxService.activateReaderSla({
            incidentId: 1,
            dispatchId: 999,
            smtpAcceptedAt: retryTime,
            smtpResponseCode: '250 2.0.0 OK (Retry)'
        });

        assert.equal(retryRes.activated, false);
        assert.equal(retryRes.reason, 'ALREADY_ACTIVATED');
        assert.equal(mockIncidents[0].first_smtp_accepted_at.toISOString(), originalAccepted.toISOString());
        assert.equal(mockIncidents[0].sla_reader_deadline.toISOString(), originalDeadline.toISOString());
    });

    await t.test('5. SMTP thất bại không kích hoạt SLA', async () => {
        resetMockDb();

        // Tạo dispatch cho Incident 1
        await IncidentOutboxService.createReaderNoticeDispatch({ incidentId: 1, reqUserId: 10 });

        const failingTransporter = {
            sendMail: async () => {
                throw new Error('550 5.1.1 User unknown / recipient rejected');
            }
        };

        const res = await IncidentOutboxService.processDispatchRecord(1, {
            transporter: failingTransporter
        });

        assert.equal(res.success, false);
        assert.equal(res.status, 'failed');
        assert.equal(res.classification, 'permanent_failure');
        assert.equal(mockDispatches[0].status, 'failed');

        // SLA vẫn KHÔNG được kích hoạt
        assert.equal(mockIncidents[0].first_smtp_accepted_at, null);
        assert.equal(mockIncidents[0].sla_reader_deadline, null);

        // Audit log smtp_failed
        const log = mockIncidentLogs.find(l => l.action_type === 'smtp_failed');
        assert.ok(log, 'Phải ghi nhận audit log smtp_failed');
    });

    await t.test('6. Worker crash trước khi gửi (dispatch pending)', async () => {
        resetMockDb();
        // Dispatch được tạo thành công vào DB nhưng tiến trình bị dừng ngay lập tức
        await IncidentOutboxService.createReaderNoticeDispatch({ incidentId: 1, reqUserId: 10 });
        assert.equal(mockDispatches[0].status, 'pending');

        // Khi worker khởi động lại và quét batch
        const mockTransporter = {
            sendMail: async () => ({ response: '250 OK', acceptedAt: new Date() })
        };
        const batchRes = await IncidentOutboxService.processPendingDispatches({
            transporter: mockTransporter
        });

        assert.equal(batchRes.totalFound, 1);
        assert.equal(batchRes.successCount, 1);
        assert.equal(mockDispatches[0].status, 'delivered');
        assert.ok(mockIncidents[0].sla_reader_deadline);
    });

    await t.test('7. Worker crash sau SMTP acceptance nhưng trước DB update (Crash Recovery)', async () => {
        resetMockDb();
        // Dispatch đã được ghi nhận delivered và có smtp_accepted_at
        const acceptedAt = new Date('2026-11-23T10:00:00.000Z');
        mockDispatches.push({
            id: 88,
            template_type: 'drop_box_incident_reader_notice',
            status: 'delivered',
            smtp_accepted_at: acceptedAt,
            smtpResponseCode: '250 OK',
            idempotency_key: 'incident-reader-notice-1-0'
        });

        // Nhưng Incident 1 bị crash nên first_smtp_accepted_at vẫn là null
        assert.equal(mockIncidents[0].first_smtp_accepted_at, null);

        // Chạy Crash Recovery
        const recoveryRes = await IncidentOutboxService.runCrashRecovery();

        assert.equal(recoveryRes.recoveredIncidentsCount, 1);
        assert.equal(mockIncidents[0].first_successful_dispatch_id, 88);
        assert.equal(mockIncidents[0].first_smtp_accepted_at.toISOString(), acceptedAt.toISOString());
        assert.ok(mockIncidents[0].sla_reader_deadline);
    });

    await t.test('8. Nhiều Worker cùng xử lý một dispatch (Khóa đồng thời)', async () => {
        resetMockDb();
        await IncidentOutboxService.createReaderNoticeDispatch({ incidentId: 1, reqUserId: 10 });

        let emailSentCounter = 0;
        const mockTransporter = {
            sendMail: async () => {
                emailSentCounter++;
                return { response: '250 OK', acceptedAt: new Date() };
            }
        };

        // Giả lập 2 worker đồng thời gọi processDispatchRecord trên dispatchId = 1
        const [worker1, worker2] = await Promise.all([
            IncidentOutboxService.processDispatchRecord(1, { transporter: mockTransporter }),
            IncidentOutboxService.processDispatchRecord(1, { transporter: mockTransporter })
        ]);

        // Một worker thành công, worker kia bị từ chối do khóa nguyên tử
        const successCount = (worker1.success ? 1 : 0) + (worker2.success ? 1 : 0);
        assert.equal(successCount, 1, 'Chỉ duy nhất 1 worker được phép xử lý dispatch');
        assert.equal(emailSentCounter, 1, 'Chỉ duy nhất 1 email được gửi qua SMTP');
    });

    await t.test('9. SMTP timeout với kết quả không xác định (undetermined)', async () => {
        resetMockDb();
        await IncidentOutboxService.createReaderNoticeDispatch({ incidentId: 1, reqUserId: 10 });

        const timeoutTransporter = {
            sendMail: async () => {
                throw new Error('Connection timeout / socket hang up during DATA transmission');
            }
        };

        const res = await IncidentOutboxService.processDispatchRecord(1, {
            transporter: timeoutTransporter
        });

        assert.equal(res.success, false);
        assert.equal(res.status, 'undetermined');
        assert.equal(mockDispatches[0].status, 'undetermined');

        // KHÔNG kích hoạt SLA khi chưa xác định
        assert.equal(mockIncidents[0].first_smtp_accepted_at, null);
        assert.equal(mockIncidents[0].sla_reader_deadline, null);
    });

    await t.test('10. Phục hồi sau restart (Stuck in sending > timeout)', async () => {
        resetMockDb();
        const pastTime = new Date('2026-11-23T05:00:00.000Z');
        mockDispatches.push({
            id: 99,
            template_type: 'drop_box_incident_reader_notice',
            status: 'sending', // Bị kẹt do process die
            attempt_count: 1,
            last_attempt_at: pastTime,
            idempotency_key: 'incident-reader-notice-1-0'
        });

        const now = new Date('2026-11-23T05:10:00.000Z'); // 10 phút sau
        const recoveryRes = await IncidentOutboxService.runCrashRecovery({
            lockTimeoutMinutes: 5,
            now
        });

        assert.equal(recoveryRes.resetCount, 1);
        assert.equal(mockDispatches[0].status, 'pending', 'Dispatch phải được reset về pending để retry');
    });

    await t.test('11. Hai request cùng kích hoạt SLA (Idempotent lock)', async () => {
        resetMockDb();
        const acceptTime = new Date();

        // Trong môi trường đa tiến trình, MySQL InnoDB serialize 2 request bằng FOR UPDATE:
        // Request 1 hoàn tất ghi nhận, Request 2 đọc lại bản ghi đã có first_smtp_accepted_at
        const res1 = await IncidentOutboxService.activateReaderSla({ incidentId: 1, dispatchId: 1, smtpAcceptedAt: acceptTime });
        const res2 = await IncidentOutboxService.activateReaderSla({ incidentId: 1, dispatchId: 2, smtpAcceptedAt: acceptTime });

        assert.equal(res1.isFirst, true, 'Request 1 kích hoạt thành công lần đầu');
        assert.equal(res2.isFirst, false, 'Request 2 bị chặn idempotent không đổi deadline');
        assert.equal(res2.reason, 'ALREADY_ACTIVATED');
    });

    await t.test('12. Độc giả phản hồi đúng hạn', async () => {
        resetMockDb();
        const acceptTime = new Date(Date.now() - 10 * 60 * 60 * 1000);
        const deadline = new Date(acceptTime.getTime() + 48 * 60 * 60 * 1000);

        mockIncidents[0].status = 'awaiting_reader';
        mockIncidents[0].first_smtp_accepted_at = acceptTime;
        mockIncidents[0].sla_reader_deadline = deadline;

        // Phản hồi sau 10 giờ (trước deadline 48h)
        const replyTime = new Date(acceptTime.getTime() + 10 * 60 * 60 * 1000);

        let jsonOutput = null;
        let statusCode = null;
        const mockReq = {
            params: { id: 1 },
            user: { id: 1001, role: 'reader' },
            body: { response_note: 'Tôi trả sách đúng hạn và sách không bị rách lúc thả hòm' }
        };
        const mockRes = {
            status: (code) => { statusCode = code; return mockRes; },
            json: (obj) => { jsonOutput = obj; return mockRes; }
        };

        await DropBoxIncidentController.submitReaderResponse(mockReq, mockRes);

        assert.equal(statusCode, 200);
        assert.equal(jsonOutput.isLate, false);
        assert.equal(mockIncidents[0].reader_response_status, 'responded');
    });

    await t.test('13. Độc giả phản hồi muộn (Vẫn tiếp nhận và ghi nhận muộn)', async () => {
        resetMockDb();
        const acceptTime = new Date('2026-11-20T08:00:00.000Z');
        const deadline = new Date(acceptTime.getTime() + 48 * 60 * 60 * 1000); // 2026-11-22T08:00

        mockIncidents[0].status = 'awaiting_reader';
        mockIncidents[0].first_smtp_accepted_at = acceptTime;
        mockIncidents[0].sla_reader_deadline = deadline;

        // Phản hồi sau 60 giờ (quá 48h)
        const mockReq = {
            params: { id: 1 },
            user: { id: 1001, role: 'reader' },
            body: { response_note: 'Xin lỗi thư viện vì tôi bận công tác nên trả lời trễ' }
        };
        let jsonOutput = null;
        let statusCode = null;
        const mockRes = {
            status: (code) => { statusCode = code; return mockRes; },
            json: (obj) => { jsonOutput = obj; return mockRes; }
        };

        await DropBoxIncidentController.submitReaderResponse(mockReq, mockRes);

        assert.equal(statusCode, 200);
        assert.equal(jsonOutput.isLate, true, 'Hệ thống phải phát hiện và đánh dấu nộp muộn');
        assert.equal(mockIncidents[0].reader_response_status, 'responded');
    });

    await t.test('14. Cron timeout và phản hồi xảy ra đồng thời (Race condition)', async () => {
        resetMockDb();
        const acceptTime = new Date('2026-11-20T08:00:00.000Z');
        const deadline = new Date(acceptTime.getTime() + 48 * 60 * 60 * 1000);

        mockIncidents[0].status = 'awaiting_reader';
        mockIncidents[0].sla_reader_deadline = deadline;

        const now = new Date('2026-11-22T09:00:00.000Z'); // Đã quá hạn 1 tiếng

        // 1. Cron sweep quét timeout
        const sweepRes = await IncidentOutboxService.sweepReaderTimeout({ now });
        assert.equal(sweepRes.sweptCount, 1);
        assert.equal(mockIncidents[0].reader_response_status, 'timeout');

        // 2. Ngay sau đó, độc giả nộp giải trình muộn
        const mockReq = {
            params: { id: 1 },
            user: { id: 1001, role: 'reader' },
            body: { response_note: 'Tôi giải trình bổ sung dù đã quá hạn 48h' }
        };
        let jsonOutput = null;
        const mockRes = {
            status: () => mockRes,
            json: (obj) => { jsonOutput = obj; return mockRes; }
        };

        await DropBoxIncidentController.submitReaderResponse(mockReq, mockRes);

        assert.equal(jsonOutput.isLate, true);
        assert.equal(mockIncidents[0].reader_response_status, 'responded');
        assert.match(mockIncidents[0].reader_response_note, /giải trình bổ sung/);
    });

    await t.test('15. Không gửi trùng dispatch theo cùng idempotency key', async () => {
        resetMockDb();

        const call1 = await IncidentOutboxService.createReaderNoticeDispatch({
            incidentId: 1,
            note: 'Lần 1',
            reqUserId: 10
        });

        const call2 = await IncidentOutboxService.createReaderNoticeDispatch({
            incidentId: 1,
            note: 'Lần 2 cùng tham số',
            reqUserId: 10
        });

        assert.equal(call1.alreadyExists, false);
        assert.equal(call2.alreadyExists, true);
        assert.equal(call1.dispatchId, call2.dispatchId);
        assert.equal(mockDispatches.length, 1, 'Chỉ tồn tại duy nhất 1 bản ghi dispatch trong Outbox');
    });
});
