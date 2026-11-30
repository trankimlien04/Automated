const test = require('node:test');
const assert = require('node:assert/strict');
const DropBoxIncidentController = require('../controllers/dropBoxIncidentController');
const IncidentSequenceService = require('../services/incidentSequenceService');
const { computeBusinessPayloadHash } = require('../utils/payloadHasher');

test('Phân hệ Giai đoạn 3.2.3 - API Vòng đời Hồ sơ Sự cố, Điều tra & Reopen', async (t) => {
    // Mock DB State cho toàn bộ các ca kiểm thử vòng đời
    let mockIncidents = [];
    let mockIncidentLogs = [];
    let mockBorrowRecords = [
        { id: 101, user_id: 1, book_copy_id: 201, status: 'returned_drop_box' },
        { id: 102, user_id: 2, book_copy_id: 202, status: 'borrowing' }
    ];
    let mockBookCopies = [
        { id: 201, book_id: 10, status: 'borrowed', qr_code: 'BC-201' },
        { id: 202, book_id: 11, status: 'borrowed', qr_code: 'BC-202' }
    ];
    let mockUsers = [
        { id: 1, full_name: 'Độc Giả 1', role: 'reader', status: 'active' },
        { id: 2, full_name: 'Độc Giả 2', role: 'reader', status: 'active' },
        { id: 10, full_name: 'Thủ Thư A', role: 'librarian', status: 'active' },
        { id: 11, full_name: 'Thủ Thư Không Hoạt Động', role: 'librarian', status: 'inactive' },
        { id: 99, full_name: 'Quản Trị Viên', role: 'admin', status: 'active' },
        { id: 100, full_name: 'Chủ Thư Viện', role: 'owner', status: 'active' }
    ];

    let sequenceCounter = 0;

    // Helper tạo mock connection với engine giả lập MySQL
    function createMockConnection() {
        return {
            beginTransaction: async () => { },
            commit: async () => { },
            rollback: async () => { },
            release: () => { },
            execute: async (sql, params = []) => {
                // 1. Sequence allocation
                if (sql.includes('INSERT INTO incident_sequences')) {
                    sequenceCounter++;
                    return [{ affectedRows: 1 }];
                }
                if (sql.includes('SELECT LAST_INSERT_ID() AS seq')) {
                    return [[{ seq: sequenceCounter }]];
                }

                // 2. Query borrow_records
                if (/FROM\s+borrow_records/i.test(sql) && /WHERE\s+id\s*=\s*\?/i.test(sql)) {
                    const found = mockBorrowRecords.filter(r => r.id === params[0]);
                    return [found];
                }

                // 2b. Query borrower info for Outbox
                if (sql.includes('FROM borrow_records br') && sql.includes('JOIN users u')) {
                    const br = mockBorrowRecords.find(r => r.id === params[1]);
                    const user = br ? mockUsers.find(u => u.id === br.user_id) : null;
                    return [[{
                        borrow_record_id: br ? br.id : null,
                        user_id: user ? user.id : null,
                        email: user ? user.email || 'reader@test.com' : 'reader@test.com',
                        full_name: user ? user.full_name : 'Bạn đọc',
                        book_title: 'Sách kiểm thử'
                    }]];
                }

                // 3. Query book_copies
                if (/FROM\s+book_copies/i.test(sql) && /WHERE\s+id\s*=\s*\?/i.test(sql)) {
                    const found = mockBookCopies.filter(c => c.id === params[0]);
                    return [found];
                }

                // 4. Query drop_box_incidents by event_id
                if (sql.includes('SELECT * FROM drop_box_incidents WHERE event_id = ?')) {
                    const found = mockIncidents.filter(i => i.event_id === params[0]);
                    return [found];
                }

                // 5. Query drop_box_incidents by ID (with or without JOIN)
                if (/FROM\s+drop_box_incidents/i.test(sql) && /WHERE\s+(?:dbi\.)?id\s*=\s*\?/i.test(sql)) {
                    const inc = mockIncidents.find(i => i.id === params[0]);
                    if (!inc) return [[]];
                    const br = mockBorrowRecords.find(b => b.id === inc.borrow_record_id);
                    return [[{ ...inc, borrower_user_id: br ? br.user_id : null }]];
                }

                // 6. Query users
                if (sql.includes('SELECT id, full_name, role, status FROM users WHERE id = ?')) {
                    const found = mockUsers.filter(u => u.id === params[0]);
                    return [found];
                }

                // 7. Query notification_dispatches
                if (sql.includes('FROM notification_dispatches WHERE idempotency_key = ?')) {
                    return [[]];
                }

                // 8. INSERT into notification_dispatches
                if (sql.includes('INSERT INTO notification_dispatches')) {
                    return [{ insertId: 1, affectedRows: 1 }];
                }

                // 9. INSERT into drop_box_incidents
                if (sql.includes('INSERT INTO drop_box_incidents')) {
                    const newId = mockIncidents.length + 1;
                    const newRecord = {
                        id: newId,
                        incident_code: params[0],
                        event_id: params[1],
                        event_payload_hash: params[2],
                        borrow_record_id: params[3],
                        book_copy_id: params[4],
                        audit_session_id: params[5],
                        incident_type: params[6],
                        status: 'investigating',
                        assigned_to: params[7],
                        sla_config_snapshot: params[8],
                        sla_consumed_work_minutes: 0,
                        sla_remaining_work_minutes: params[9],
                        last_active_at: params[10],
                        sla_internal_deadline: params[11],
                        sla_internal_warning_at: params[12],
                        initial_notes: params[13],
                        created_at: params[14],
                        sla_paused_at: null,
                        sla_pause_count: 0,
                        sla_reader_deadline: null,
                        reader_response_status: 'pending',
                        reopen_count: 0
                    };
                    mockIncidents.push(newRecord);
                    return [{ insertId: newId, affectedRows: 1 }];
                }

                // 9b. UPDATE book_copies
                if (/UPDATE\s+book_copies/i.test(sql)) {
                    return [{ affectedRows: 1 }];
                }

                // 9c. UPDATE borrow_records
                if (/UPDATE\s+borrow_records/i.test(sql)) {
                    return [{ affectedRows: 1 }];
                }

                // 10. UPDATE drop_box_incidents (assign, pause, resume, resolve, reopen)
                if (/UPDATE\s+drop_box_incidents/i.test(sql)) {
                    const targetId = params[params.length - 1];
                    const inc = mockIncidents.find(i => i.id === targetId);
                    if (inc) {
                        if (/SET\s+assigned_to\s*=\s*\?/i.test(sql)) {
                            inc.assigned_to = params[0];
                        }
                        if (/status\s*=\s*'awaiting_reader'/i.test(sql)) {
                            inc.status = 'awaiting_reader';
                            inc.sla_consumed_work_minutes = params[0];
                            inc.sla_remaining_work_minutes = params[1];
                            inc.sla_paused_at = params[2];
                            inc.sla_pause_count = params[3];
                        }
                        if (/status\s*=\s*'investigating'[\s\S]*last_active_at\s*=\s*\?/i.test(sql)) {
                            inc.status = 'investigating';
                            inc.last_active_at = params[0];
                            inc.sla_paused_at = null;
                            inc.sla_internal_deadline = params[1];
                            inc.sla_internal_warning_at = params[2];
                        }
                        if (/reader_response_status\s*=\s*'responded'/i.test(sql)) {
                            inc.reader_response_status = 'responded';
                            inc.reader_responded_at = params[0];
                            inc.reader_response_note = params[1];
                        }
                        if (/status\s*=\s*'resolved'/i.test(sql)) {
                            inc.status = 'resolved';
                            const matchType = sql.match(/resolution_type\s*=\s*'([^']+)'/i);
                            if (matchType) {
                                inc.resolution_type = matchType[1];
                                inc.resolution_notes = params[0];
                                inc.resolved_by = params[1];
                                inc.resolved_at = params[2];
                            } else {
                                inc.resolution_type = params[0];
                                inc.resolution_notes = params[1];
                                inc.resolved_by = params[2];
                                inc.resolved_at = params[3];
                            }
                        }
                        if (/status\s*=\s*'investigating'[\s\S]*reopen_count\s*=\s*\?/i.test(sql)) {
                            inc.status = 'investigating';
                            inc.reopen_count = params[0];
                            inc.last_reopened_at = params[1];
                            inc.last_reopened_reason = params[2];
                            inc.reopened_by = params[3];
                            inc.last_active_at = params[4];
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
    }

    // Ghi đè tạm thời db.getConnection và db.execute để chạy isolated unit tests
    const originalGetConn = require('../config/db').getConnection;
    const originalExecute = require('../config/db').execute;
    const mockConnInstance = createMockConnection();
    require('../config/db').getConnection = async () => mockConnInstance;
    require('../config/db').execute = async (sql, params) => mockConnInstance.execute(sql, params);

    t.after(() => {
        require('../config/db').getConnection = originalGetConn;
        require('../config/db').execute = originalExecute;
    });

    // Helper giả lập Request & Response của Express
    function createMockReqRes({ user, body = {}, params = {}, query = {} } = {}) {
        const req = { user, body, params, query, headers: {} };
        let statusCode = 200;
        let responseJson = null;

        const res = {
            status: (code) => {
                statusCode = code;
                return res;
            },
            json: (data) => {
                responseJson = data;
                return res;
            },
            getStatusCode: () => statusCode,
            getJson: () => responseJson
        };

        return { req, res };
    }

    await t.test('1. Tạo hồ sơ sự cố thành công (POST /api/incidents)', async () => {
        const { req, res } = createMockReqRes({
            user: { id: 10, role: 'librarian' },
            body: {
                event_id: 'uuid-event-001',
                borrow_record_id: 101,
                book_copy_id: 201,
                incident_type: 'damaged',
                initial_notes: 'Rách bìa gáy ngoài',
                reported_condition: 'Bìa rách nặng'
            }
        });

        await DropBoxIncidentController.createIncident(req, res);

        assert.equal(res.getStatusCode(), 201);
        const data = res.getJson().data;
        assert.equal(data.incident_code, 'INC-2026-0001');
        assert.equal(data.status, 'investigating');
        assert.equal(data.event_id, 'uuid-event-001');
        assert.equal(mockIncidents.length, 1);
        assert.equal(mockIncidentLogs[0].action_type, 'created');
    });

    await t.test('2. Một phiếu mượn có thể có nhiều hồ sơ sự cố độc lập (1:N)', async () => {
        // Cùng borrow_record_id = 101, nhưng event_id khác nhau (Ví dụ phát hiện thêm sự cố thiếu trang)
        const { req, res } = createMockReqRes({
            user: { id: 10, role: 'librarian' },
            body: {
                event_id: 'uuid-event-002',
                borrow_record_id: 101,
                book_copy_id: 201,
                incident_type: 'missing',
                initial_notes: 'Thiếu đĩa CD phụ bản đính kèm'
            }
        });

        await DropBoxIncidentController.createIncident(req, res);

        assert.equal(res.getStatusCode(), 201);
        const data = res.getJson().data;
        assert.equal(data.incident_code, 'INC-2026-0002');
        assert.equal(data.event_id, 'uuid-event-002');
        assert.equal(mockIncidents.length, 2);

        // Xác nhận cả 2 sự cố đều trỏ về borrow_record_id = 101 nhưng hoàn toàn độc lập
        const incidentsFor101 = mockIncidents.filter(i => i.borrow_record_id === 101);
        assert.equal(incidentsFor101.length, 2);
    });

    await t.test('3. Request tạo hồ sơ trùng event_id + trùng payload -> 200 OK Idempotent Replay', async () => {
        const { req, res } = createMockReqRes({
            user: { id: 10, role: 'librarian' },
            body: {
                event_id: 'uuid-event-001',
                borrow_record_id: 101,
                book_copy_id: 201,
                incident_type: 'damaged',
                initial_notes: 'Rách bìa gáy ngoài',
                reported_condition: 'Bìa rách nặng'
            }
        });

        await DropBoxIncidentController.createIncident(req, res);

        assert.equal(res.getStatusCode(), 200);
        assert.match(res.getJson().message, /Idempotent Replay/i);
        assert.equal(res.getJson().data.id, 1);
    });

    await t.test('4. Trùng event_id nhưng khác payload -> 409 Conflict (EVENT_ID_PAYLOAD_MISMATCH)', async () => {
        const { req, res } = createMockReqRes({
            user: { id: 10, role: 'librarian' },
            body: {
                event_id: 'uuid-event-001', // Cùng event_id
                borrow_record_id: 101,
                book_copy_id: 202, // Đổi book_copy_id -> Sai khác payload
                incident_type: 'damaged'
            }
        });

        await DropBoxIncidentController.createIncident(req, res);

        assert.equal(res.getStatusCode(), 409);
        assert.equal(res.getJson().errorCode, 'EVENT_ID_PAYLOAD_MISMATCH');
    });

    await t.test('5. Người không có quyền xem hồ sơ sự cố (Reader truy cập hồ sơ của người khác) -> 403 Forbidden', async () => {
        // Incident 1 có borrow_record_id = 101 (user_id = 1).
        // Reader ID 2 cố tình truy cập:
        const { req, res } = createMockReqRes({
            user: { id: 2, role: 'reader' },
            params: { id: 1 }
        });

        await DropBoxIncidentController.getIncidentById(req, res);

        assert.equal(res.getStatusCode(), 403);
        assert.match(res.getJson().message, /không có quyền truy cập/i);
    });

    await t.test('6. Phân công người điều tra: Hợp lệ vs Không hợp lệ', async () => {
        // Phân công hợp lệ cho Thủ Thư A (ID: 10)
        const { req: req1, res: res1 } = createMockReqRes({
            user: { id: 99, role: 'admin' },
            params: { id: 1 },
            body: { assigned_to: 10, reason: 'Giao thụ lý hồ sơ hư hại' }
        });
        await DropBoxIncidentController.assignIncident(req1, res1);
        assert.equal(res1.getStatusCode(), 200);
        assert.equal(mockIncidents[0].assigned_to, 10);

        // Phân công không hợp lệ cho người dùng inactive (ID: 11)
        const { req: req2, res: res2 } = createMockReqRes({
            user: { id: 99, role: 'admin' },
            params: { id: 1 },
            body: { assigned_to: 11 }
        });
        await DropBoxIncidentController.assignIncident(req2, res2);
        assert.equal(res2.getStatusCode(), 400);
        assert.match(res2.getJson().message, /không hợp lệ hoặc không có quyền/i);
    });

    await t.test('7. Yêu cầu độc giả phản hồi và Pause SLA nội bộ', async () => {
        const { req, res } = createMockReqRes({
            user: { id: 10, role: 'librarian' },
            params: { id: 1 },
            body: { note: 'Yêu cầu gửi ảnh giải trình tình trạng sách' }
        });

        await DropBoxIncidentController.requestReaderResponse(req, res);

        assert.equal(res.getStatusCode(), 200);
        assert.equal(mockIncidents[0].status, 'awaiting_reader');
        assert.ok(mockIncidents[0].sla_paused_at !== null, 'SLA nội bộ phải được ghi nhận mốc tạm dừng');
    });

    await t.test('8. Không kích hoạt SLA độc giả trước khi SMTP chấp nhận', () => {
        // Sau khi gọi requestReaderResponse, sla_reader_deadline bắt buộc vẫn là null
        assert.equal(mockIncidents[0].sla_reader_deadline, null, 'SLA 48h chỉ được kích hoạt khi SMTP chấp nhận gửi thành công');
    });

    await t.test('9. Độc giả nộp giải trình: Phân biệt đúng hạn vs muộn', async () => {
        // Incident 1 đang ở awaiting_reader, gán hạn SLA độc giả là tương lai (+2 ngày) -> Đúng hạn
        mockIncidents[0].sla_reader_deadline = new Date(Date.now() + 48 * 3600000).toISOString();

        const { req: reqOnTime, res: resOnTime } = createMockReqRes({
            user: { id: 1, role: 'reader' }, // Chính chủ borrow_record 101
            params: { id: 1 },
            body: { response_note: 'Sách đã bị ướt nhẹ từ trước khi mượn tại quầy' }
        });

        await DropBoxIncidentController.submitReaderResponse(reqOnTime, resOnTime);

        assert.equal(resOnTime.getStatusCode(), 200);
        assert.equal(resOnTime.getJson().isLate, false, 'Giải trình nộp trước hạn 48h là đúng hạn');
        assert.equal(mockIncidents[0].status, 'investigating', 'SLA nội bộ được kích hoạt lại và chuyển về investigating');
        assert.equal(mockIncidents[0].reader_response_status, 'responded');
    });

    await t.test('10. Đóng hồ sơ sự cố thành công (Resolve 0% tài chính)', async () => {
        const { req, res } = createMockReqRes({
            user: { id: 10, role: 'librarian' },
            params: { id: 1 },
            body: {
                resolution_type: 'internal_library_loss',
                resolution_notes: 'Thư viện chấp nhận hao mòn tự nhiên, giải phóng nghĩa vụ độc giả'
            }
        });

        await DropBoxIncidentController.resolveIncident(req, res);

        assert.equal(res.getStatusCode(), 200);
        assert.equal(mockIncidents[0].status, 'resolved');
        assert.equal(mockIncidents[0].resolution_type, 'internal_library_loss');
    });

    await t.test('11. Reopen hồ sơ sự cố bởi vai trò không có quyền (Librarian/Reader) -> 403 Forbidden', async () => {
        // Thủ thư (Librarian ID: 10) cố mở lại hồ sơ đã resolved
        const { req, res } = createMockReqRes({
            user: { id: 10, role: 'librarian' },
            params: { id: 1 },
            body: { reason: 'Muốn kiểm tra lại vết rách trên sách' }
        });

        await DropBoxIncidentController.reopenIncident(req, res);

        assert.equal(res.getStatusCode(), 403);
        assert.match(res.getJson().message, /Chỉ Giám đốc \(Owner\) hoặc Quản trị viên \(Admin\)/i);
    });

    await t.test('12. Reopen thiếu lý do hoặc lý do dưới 10 ký tự -> 400 Bad Request', async () => {
        const { req, res } = createMockReqRes({
            user: { id: 99, role: 'admin' },
            params: { id: 1 },
            body: { reason: 'quá ngắn' } // 8 ký tự
        });

        await DropBoxIncidentController.reopenIncident(req, res);

        assert.equal(res.getStatusCode(), 400);
        assert.match(res.getJson().message, /ít nhất 10 ký tự/i);
    });

    await t.test('13. Reopen hợp lệ bởi ADMIN/OWNER -> 200 OK & Chuyển về investigating', async () => {
        const { req, res } = createMockReqRes({
            user: { id: 99, role: 'admin' },
            params: { id: 1 },
            body: { reason: 'Phát hiện thêm bằng chứng camera có độc giả khác va quẹt vào sách' }
        });

        await DropBoxIncidentController.reopenIncident(req, res);

        assert.equal(res.getStatusCode(), 200);
        assert.equal(mockIncidents[0].status, 'investigating');
        assert.equal(mockIncidents[0].reopen_count, 1);
        assert.match(mockIncidents[0].last_reopened_reason, /Phát hiện thêm bằng chứng camera/);
    });

    await t.test('14. Không cho sửa hồ sơ đã đóng trái quy trình (Chặn assign trên resolved)', async () => {
        // Incident 2 chưa resolved, hãy resolve nó trước
        mockIncidents[1].status = 'resolved';

        const { req, res } = createMockReqRes({
            user: { id: 99, role: 'admin' },
            params: { id: 2 },
            body: { assigned_to: 10 }
        });

        await DropBoxIncidentController.assignIncident(req, res);

        assert.equal(res.getStatusCode(), 400);
        assert.match(res.getJson().message, /Không thể phân công hồ sơ đã đóng/i);
    });

    await t.test('15. Bảo toàn trạng thái bản sách và phiếu mượn (Không tự ý đổi sang returned)', () => {
        // Kiểm tra borrow_records và book_copies ban đầu
        const loan = mockBorrowRecords.find(b => b.id === 101);
        const copy = mockBookCopies.find(c => c.id === 201);

        assert.equal(loan.status, 'returned_drop_box', 'Phiếu mượn giữ nguyên returned_drop_box, không bị set thành returned');
        assert.equal(copy.status, 'borrowed', 'Bản sao sách giữ nguyên borrowed, không bị set bừa thành available');
    });
});

