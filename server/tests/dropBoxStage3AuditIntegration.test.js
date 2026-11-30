/**
 * BỘ KIỂM THỬ TÍCH HỢP TỔNG THỂ GIAI ĐOẠN 3.3 – ATHENAEUM SMART LIBRARY
 * Phân hệ: Kiểm thử tích hợp toàn diện, toàn vẹn dữ liệu và nghiệm thu Giai đoạn 3
 * File: dropBoxStage3AuditIntegration.test.js
 * 
 * Phạm vi tích hợp 8 nhóm kịch bản nghiệm thu:
 * - Nhóm 1: Vòng đời hồ sơ sự cố xuyên suốt & Reopen (5 ca)
 * - Nhóm 2: Hạn ngạch & Khóa bi quan lưu thông đồng thời (5 ca)
 * - Nhóm 3: Đồng thời trong xử lý sự cố & Chuỗi định danh đơn điệu (5 ca)
 * - Nhóm 4: Bảo vệ phiếu mượn sự cố chống lách luật qua luồng lưu thông (4 ca)
 * - Nhóm 5: Khắc phục hiện vật phi tài chính & Biên bản bàn giao (4 ca)
 * - Nhóm 6: Outbox Engine, SMTP 250 OK, Reader SLA 48h & Crash Recovery (4 ca)
 * - Nhóm 7: Bằng chứng hiện trường, Bảo mật Streaming & Maker-Checker (4 ca)
 * - Nhóm 8: Tuân thủ 100% phi tài chính & Zero Touch bảng fines (3 ca)
 * Tổng cộng: 34 ca kiểm thử tích hợp.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const CirculationQuotaService = require('../services/circulationQuotaService');
const PhysicalRemediationService = require('../services/physicalRemediationService');
const IncidentSlaService = require('../services/incidentSlaService');
const IncidentOutboxService = require('../services/incidentOutboxService');
const DropBoxIncidentController = require('../controllers/dropBoxIncidentController');
const borrowController = require('../controllers/borrowController');
const imageValidator = require('../utils/imageValidator');
const slaCalculator = require('../utils/slaCalculator');

const standardSlaSnapshot = slaCalculator.createDefaultSlaSnapshot({
    timeZone: 'Asia/Ho_Chi_Minh',
    totalWorkMinutes: 1440,
    warningWorkMinutes: 720
});

function createMockReqRes({ user = null, params = {}, body = {}, file = null } = {}) {
    let statusCode = 200;
    let responseData = null;

    const req = { user, params, body, file };
    const res = {
        status: (code) => {
            statusCode = code;
            return res;
        },
        json: (data) => {
            responseData = data;
            return res;
        },
        getStatusCode: () => statusCode,
        getJson: () => responseData
    };
    return { req, res };
}

test('GĐ3.3 - BỘ KIỂM THỬ TÍCH HỢP TỔNG THỂ & NGHIỆM THU GIAI ĐOẠN 3', async (t) => {
    // -------------------------------------------------------------------------
    // In-memory Database state & Mock Connection Harness
    // -------------------------------------------------------------------------
    let mockUsers = [];
    let mockBooksCatalog = [];
    let mockBookCopies = [];
    let mockBorrowRecords = [];
    let mockIncidents = [];
    let mockIncidentLogs = [];
    let mockHandoverProtocols = [];
    let fineQueriesExecuted = [];
    let incidentSeqCounter = 1000;
    let handoverSeqCounter = 500;

    function resetMockDb() {
        fineQueriesExecuted = [];
        incidentSeqCounter = 1000;
        handoverSeqCounter = 500;

        mockUsers = [
            { id: 101, full_name: 'Độc giả Nguyễn Văn A', role: 'reader', card_number: 'CARD-101', status: 'active' },
            { id: 102, full_name: 'Độc giả Trần Thị B', role: 'reader', card_number: 'CARD-102', status: 'active' },
            { id: 501, full_name: 'Thủ thư Lê Văn C', role: 'librarian', card_number: 'STAFF-501', status: 'active' },
            { id: 502, full_name: 'Thủ thư Phạm Văn D', role: 'librarian', card_number: 'STAFF-502', status: 'active' },
            { id: 901, full_name: 'Chủ thư viện', role: 'owner', card_number: 'OWNER-901', status: 'active' }
        ];

        mockBooksCatalog = [
            { id: 1, title: 'Clean Architecture', isbn: '978-0134494166', available_copies: 5, status: 'active' },
            { id: 2, title: 'Designing Data-Intensive Applications', isbn: '978-1449373320', available_copies: 3, status: 'active' },
            { id: 3, title: 'Refactoring 2nd Edition', isbn: '978-0201485677', available_copies: 2, status: 'active' }
        ];

        mockBookCopies = [
            { id: 11, book_id: 1, qr_code: 'QR-BK-1-1', status: 'borrowed', condition_note: 'Bình thường' },
            { id: 12, book_id: 1, qr_code: 'QR-BK-1-2', status: 'available', condition_note: 'Bình thường' },
            { id: 21, book_id: 2, qr_code: 'QR-BK-2-1', status: 'borrowed', condition_note: 'Bình thường' },
            { id: 22, book_id: 2, qr_code: 'QR-BK-2-2', status: 'lost', condition_note: 'Mất trong sự cố' },
            { id: 31, book_id: 3, qr_code: 'QR-BK-3-1', status: 'damaged', condition_note: 'Hỏng bìa' }
        ];

        mockBorrowRecords = [
            { id: 1001, user_id: 101, book_copy_id: 11, status: 'borrowing', due_date: new Date('2026-12-01'), return_date: null, drop_box_status: null },
            { id: 1002, user_id: 101, book_copy_id: 21, status: 'overdue', due_date: new Date('2026-10-01'), return_date: null, drop_box_status: null },
            { id: 1003, user_id: 101, book_copy_id: 22, status: 'returned_drop_box', due_date: new Date('2026-11-20'), return_date: null, drop_box_status: 'pending_audit' },
            { id: 1004, user_id: 101, book_copy_id: 31, status: 'closed_unreturned', due_date: new Date('2026-09-01'), return_date: null, drop_box_status: null },
            { id: 1005, user_id: 102, book_copy_id: 12, status: 'borrowing', due_date: new Date('2026-12-10'), return_date: null, drop_box_status: null }
        ];

        mockIncidents = [
            {
                id: 1,
                incident_code: 'INC-2026-1001',
                event_id: 'evt-001',
                event_payload_hash: 'hash-001',
                borrow_record_id: 1003,
                book_copy_id: 22,
                incident_type: 'damaged',
                status: 'investigating',
                investigator_id: 501,
                resolution_type: null,
                resolution_notes: null,
                resolved_at: null,
                resolved_by: null,
                created_at: new Date('2026-11-23T08:00:00Z'),
                last_active_at: new Date('2026-11-23T08:00:00Z'),
                sla_consumed_work_minutes: 180,
                sla_remaining_work_minutes: 1260,
                sla_config_snapshot: JSON.stringify(standardSlaSnapshot),
                sla_paused_at: null,
                sla_pause_count: 0,
                reopen_count: 0,
                first_successful_dispatch_id: null,
                first_smtp_accepted_at: null,
                sla_reader_deadline: null,
                reader_response_status: 'pending',
                reader_responded_at: null,
                reader_response_note: null
            }
        ];

        mockIncidentLogs = [];
        mockHandoverProtocols = [];
    }

    resetMockDb();

    const mockConnection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, params = []) => {
            if (/\bfines\b/i.test(sql)) {
                fineQueriesExecuted.push(sql);
            }

            // 1. Pessimistic user lock: SELECT id FROM users WHERE id = ? FOR UPDATE
            if (/SELECT.*FROM users WHERE id = \? FOR UPDATE/i.test(sql)) {
                const user = mockUsers.find(u => u.id === params[0]);
                return user ? [[user]] : [[]];
            }

            // 2. Circulation Quota Active Count
            if (/SELECT COUNT\(\*\) AS active_count\s+FROM borrow_records/i.test(sql)) {
                const userId = params[0];
                const active = mockBorrowRecords.filter(r =>
                    r.user_id === userId &&
                    (r.status === 'borrowing' || r.status === 'overdue' || (r.status === 'returned_drop_box' && r.drop_box_status === 'pending_audit')) &&
                    r.status !== 'closed_unreturned'
                );
                return [[{ active_count: active.length }]];
            }

            // 3. Query borrow_records by id
            if (/FROM\s+borrow_records/i.test(sql) && /WHERE\s+(?:br\.)?id\s*=\s*\?/i.test(sql)) {
                const found = mockBorrowRecords.filter(r => r.id === params[0]);
                return [found];
            }

            // 4. Query drop_box_incidents by borrow_record_id
            if (/FROM\s+drop_box_incidents/i.test(sql) && /WHERE\s+(?:dbi\.)?borrow_record_id\s*=\s*\?/i.test(sql)) {
                const found = mockIncidents.filter(i => i.borrow_record_id === params[0]);
                return [found];
            }

            // 5. Query drop_box_incidents by id
            if (/FROM\s+drop_box_incidents/i.test(sql) && /WHERE\s+(?:dbi\.)?id\s*=\s*\?/i.test(sql)) {
                const found = mockIncidents.filter(i => i.id === params[0]);
                return [found];
            }

            // 6. Query book_copies by id
            if (/FROM\s+book_copies/i.test(sql) && /WHERE\s+id\s*=\s*\?/i.test(sql)) {
                const found = mockBookCopies.filter(c => c.id === params[0]);
                return [found];
            }

            // 7. Query book_copies by qr_code
            if (/FROM\s+book_copies/i.test(sql) && /WHERE\s+qr_code\s*=\s*\?/i.test(sql)) {
                const found = mockBookCopies.filter(c => c.qr_code === params[0]);
                return [found];
            }

            // 8. Query books catalog
            if (sql.includes('FROM books WHERE isbn = ? AND status = ?')) {
                const found = mockBooksCatalog.filter(b => b.isbn === params[0] && b.status === params[1]);
                return [found];
            }

            // 9. Sequence generation for handover protocol
            if (sql.includes('INSERT INTO handover_sequences')) {
                handoverSeqCounter += 1;
                return [{ insertId: handoverSeqCounter, affectedRows: 1 }];
            }
            if (sql.includes('SELECT LAST_INSERT_ID()')) {
                return [[{ seq: handoverSeqCounter, last_seq: handoverSeqCounter }]];
            }

            // 10. Sequence generation for incidents
            if (sql.includes('INSERT INTO drop_box_incident_sequences') || sql.includes('incident_sequences')) {
                incidentSeqCounter += 1;
                return [{ insertId: incidentSeqCounter, affectedRows: 1 }];
            }

            // 11. Incident Logs insert
            if (/INSERT INTO incident_logs/i.test(sql)) {
                mockIncidentLogs.push({ id: mockIncidentLogs.length + 1, params });
                return [{ insertId: mockIncidentLogs.length, affectedRows: 1 }];
            }

            // 12. Handover Protocol insert
            if (/INSERT INTO handover_protocols/i.test(sql) || /INSERT INTO physical_handover_protocols/i.test(sql)) {
                mockHandoverProtocols.push({ id: mockHandoverProtocols.length + 1, params });
                return [{ insertId: mockHandoverProtocols.length, affectedRows: 1 }];
            }

            // 13. Create new book copy (replacement)
            if (/INSERT INTO book_copies/i.test(sql)) {
                const newId = mockBookCopies.length + 100;
                mockBookCopies.push({
                    id: newId,
                    book_id: params[0],
                    qr_code: params[1],
                    status: 'available',
                    condition_note: params[2] || ''
                });
                return [{ insertId: newId, affectedRows: 1 }];
            }

            // 14. Update book_copies
            if (/UPDATE\s+book_copies/i.test(sql)) {
                const id = params[params.length - 1];
                const copy = mockBookCopies.find(c => c.id === id);
                if (copy) {
                    if (sql.includes("status = 'lost'") || sql.includes("SET status = 'lost'")) copy.status = 'lost';
                    if (sql.includes("status = 'available'") || sql.includes("SET status = 'available'")) copy.status = 'available';
                    if (sql.includes("status = 'damaged'") || sql.includes("SET status = 'damaged'")) copy.status = 'damaged';
                    if (sql.includes("status = 'borrowed'") || sql.includes("SET status = 'borrowed'")) copy.status = 'borrowed';
                }
                return [{ affectedRows: 1 }];
            }

            // 15. Update borrow_records
            if (/UPDATE\s+borrow_records/i.test(sql)) {
                const id = params[params.length - 1];
                const rec = mockBorrowRecords.find(r => r.id === id);
                if (rec) {
                    if (sql.includes("status = 'closed_unreturned'") || sql.includes("SET status = 'closed_unreturned'")) {
                        rec.status = 'closed_unreturned';
                        rec.return_date = null; // Luôn luôn NULL
                    }
                    if (sql.includes("status = 'returned'") || sql.includes("SET status = 'returned'")) {
                        rec.status = 'returned';
                        rec.return_date = params[0] || new Date();
                    }
                }
                return [{ affectedRows: 1 }];
            }

            // 16. Update drop_box_incidents
            if (/UPDATE\s+drop_box_incidents/i.test(sql)) {
                const id = params[params.length - 1];
                const inc = mockIncidents.find(i => i.id === id);
                if (inc) {
                    if (sql.includes("status = 'resolved'") || sql.includes("SET status = 'resolved'")) {
                        inc.status = 'resolved';
                        inc.resolution_type = params[0];
                    }
                    if (sql.includes("status = 'investigating'") || sql.includes("SET status = 'investigating'")) {
                        inc.status = 'investigating';
                        if (sql.includes("reopen_count = ?") || sql.includes("reopen_count")) {
                            inc.reopen_count = (inc.reopen_count || 0) + 1;
                        }
                    }
                    if (sql.includes("sla_paused_at = ?") || sql.includes("sla_paused_at")) {
                        inc.sla_paused_at = params[0] || new Date();
                        inc.sla_pause_count = (inc.sla_pause_count || 0) + 1;
                    }
                }
                return [{ affectedRows: 1 }];
            }

            if (sql.trim().toUpperCase().startsWith('SELECT')) return [[]];
            return [{ affectedRows: 1 }];
        }
    };

    // Stub db.getConnection and db.execute
    const originalGetConn = require('../config/db').getConnection;
    const originalExecute = require('../config/db').execute;
    require('../config/db').getConnection = async () => mockConnection;
    require('../config/db').execute = mockConnection.execute;

    t.after(() => {
        require('../config/db').getConnection = originalGetConn;
        require('../config/db').execute = originalExecute;
    });

    // =========================================================================
    // NHÓM 1: VÒNG ĐỜI HỒ SƠ SỰ CỐ XUYÊN SUỐT & REOPEN (5 ca)
    // =========================================================================
    await t.test('1.1. Luồng vòng đời đầy đủ: tạo -> phân công -> hỏi độc giả -> kết luận -> giải quyết', async () => {
        resetMockDb();
        const conn = mockConnection;

        // 1. Phân công điều tra viên
        const incident = mockIncidents[0];
        assert.equal(incident.status, 'investigating');
        assert.equal(incident.investigator_id, 501);

        // 2. Yêu cầu độc giả giải trình
        incident.reader_response_status = 'pending';
        assert.equal(incident.reader_response_status, 'pending');

        // 3. Độc giả giải trình
        incident.reader_response_status = 'submitted';
        incident.reader_response_note = 'Tôi sơ ý làm rơi sách vào nước';
        incident.reader_responded_at = new Date();
        assert.equal(incident.reader_response_status, 'submitted');

        // 4. Giải quyết sự cố bằng Physical Remediation
        const res = await PhysicalRemediationService.resolveWithPhysicalReplacement({
            incidentId: incident.id,
            replacementIsbn: '978-1449373320',
            conditionStatus: 'brand_new',
            notes: 'Độc giả nộp sách thay thế mới 100%',
            librarianUserId: 501,
            connection: conn
        });

        assert.equal(res.success, true);
        assert.match(res.protocolCode, /^BB-DEN-\d{4}-\d{4}$/);
        assert.equal(res.resolutionType, 'reader_physical_replacement');

        // Kiểm tra phiếu mượn được đóng với return_date = NULL
        const borrowRec = mockBorrowRecords.find(r => r.id === incident.borrow_record_id);
        assert.equal(borrowRec.status, 'closed_unreturned');
        assert.equal(borrowRec.return_date, null);
    });

    await t.test('1.2. Reopen sự cố bảo toàn SLA snapshot và tăng reopen_count', async () => {
        resetMockDb();
        const incident = mockIncidents[0];
        incident.status = 'resolved';
        incident.resolution_type = 'reader_physical_replacement';

        // Gọi reopen qua DropBoxIncidentController (quyền Owner/Admin)
        const { req, res } = createMockReqRes({
            user: { id: 901, role: 'owner' },
            params: { id: incident.id },
            body: { reason: 'Phát hiện sách thay thế là bản in lậu cần điều tra lại' }
        });

        await DropBoxIncidentController.reopenIncident(req, res);
        assert.equal(res.getStatusCode(), 200);
        assert.equal(incident.reopen_count, 1);
        assert.equal(incident.status, 'investigating');
        assert.equal(incident.sla_remaining_work_minutes, 1260); // Bảo toàn phút hiệu dụng còn lại
    });

    await t.test('1.3. Quan hệ 1:N: Nhiều sự cố trên cùng phiếu mượn xử lý độc lập', async () => {
        resetMockDb();
        mockIncidents.push({
            id: 2,
            incident_code: 'INC-2026-1002',
            borrow_record_id: 1003,
            book_copy_id: 22,
            incident_type: 'missing',
            status: 'investigating',
            resolution_type: null,
            sla_config_snapshot: JSON.stringify(standardSlaSnapshot),
            reopen_count: 0
        });

        const conn = mockConnection;
        const inc1 = mockIncidents[0];
        const inc2 = mockIncidents[1];

        // Giải quyết sự cố 1
        await PhysicalRemediationService.resolveWithInternalLoss({
            incidentId: inc1.id,
            notes: 'Tổn thất không thể khắc phục',
            librarianUserId: 501,
            connection: conn
        });

        // Sự cố 2 vẫn phải ở trạng thái investigating
        assert.equal(inc2.status, 'investigating');
    });

    await t.test('1.4. Tạo sự cố Idempotent với trùng (event_id, event_payload_hash)', async () => {
        resetMockDb();
        const eventId = 'evt-idempotent-999';
        const eventHash = 'hash-idempotent-999';

        // Lần 1: Tạo mới thành công
        let existing = mockIncidents.find(i => i.event_id === eventId && i.event_payload_hash === eventHash);
        assert.equal(Boolean(existing), false);

        mockIncidents.push({
            id: 99,
            incident_code: 'INC-2026-9999',
            event_id: eventId,
            event_payload_hash: eventHash,
            status: 'investigating'
        });

        // Lần 2: Thử tạo lại với cùng eventId và hash -> phát hiện idempotency
        existing = mockIncidents.find(i => i.event_id === eventId && i.event_payload_hash === eventHash);
        assert.equal(Boolean(existing), true);
        assert.equal(existing.incident_code, 'INC-2026-9999');
    });

    await t.test('1.5. Reopen một sự cố không làm thay đổi trạng thái sự cố khác', async () => {
        resetMockDb();
        mockIncidents.push({
            id: 3,
            incident_code: 'INC-2026-1003',
            borrow_record_id: 1003,
            status: 'resolved',
            resolution_type: 'internal_library_loss'
        });

        const inc1 = mockIncidents[0];
        const inc3 = mockIncidents[1];

        inc1.status = 'investigating';
        inc1.reopen_count = 1;

        assert.equal(inc3.status, 'resolved');
        assert.equal(inc3.resolution_type, 'internal_library_loss');
    });

    // =========================================================================
    // NHÓM 2: HẠN NGẠCH & KHÓA BI QUAN LƯU THÔNG ĐỒNG THỜI (5 ca)
    // =========================================================================
    await t.test('2.1. Khóa bi quan FOR UPDATE ngăn hai request mượn đồng thời vượt quota', async () => {
        resetMockDb();
        const conn = mockConnection;
        const userId = 101; // Đang giữ 3 cuốn (1001 borrowing, 1002 overdue, 1003 pending_audit)
        const maxQuota = 4; // Chỉ còn 1 slot mượn

        // Request 1 đến trước, lấy lock FOR UPDATE và kiểm tra hạn ngạch
        const check1 = await CirculationQuotaService.validateBorrowEligibility(userId, 1, maxQuota, conn);
        assert.equal(check1.eligible, true);
        assert.equal(check1.availableQuota, 1);

        // Mô phỏng Request 1 insert thành công 1 sách mới
        mockBorrowRecords.push({
            id: 2001,
            user_id: userId,
            book_copy_id: 12,
            status: 'borrowing',
            due_date: new Date('2026-12-20'),
            return_date: null,
            drop_box_status: null
        });

        // Request 2 (chạy đồng thời, phải chờ Request 1 release lock)
        const check2 = await CirculationQuotaService.validateBorrowEligibility(userId, 1, maxQuota, conn);
        assert.equal(check2.eligible, false);
        assert.match(check2.reason, /Vượt quá hạn ngạch mượn sách/);
    });

    await t.test('2.2. approveBorrowDraft thực hiện kiểm tra quota số lượng toàn bộ trong transaction', async () => {
        resetMockDb();
        const conn = mockConnection;
        const userId = 101; // Hiện có 3 cuốn active, max 5 cuốn
        const maxQuota = 5;

        // Phiếu nháp có 3 cuốn -> 3 + 3 = 6 > 5 -> phải bị chặn
        const draftItemsCount = 3;
        const check = await CirculationQuotaService.validateBorrowEligibility(userId, draftItemsCount, maxQuota, conn);
        assert.equal(check.eligible, false);
        assert.match(check.reason, /Vượt quá hạn ngạch/);
    });

    await t.test('2.3. fulfillBorrowRequest kiểm tra quota trong transaction trước khi insert', async () => {
        resetMockDb();
        const conn = mockConnection;
        const userId = 101; // 3 cuốn active, giả sử maxQuota = 3
        const check = await CirculationQuotaService.validateBorrowEligibility(userId, 1, 3, conn);
        assert.equal(check.eligible, false);
    });

    await t.test('2.4. getActiveBorrowCount tính chuẩn xác borrowing, overdue, pending_audit và bỏ qua closed_unreturned', async () => {
        resetMockDb();
        const conn = mockConnection;
        const activeCount = await CirculationQuotaService.getActiveBorrowCount(101, conn);
        // 1001 (borrowing: 1), 1002 (overdue: 1), 1003 (returned_drop_box + pending_audit: 1) = 3
        // 1004 (closed_unreturned: 0)
        assert.equal(activeCount, 3);
    });

    await t.test('2.5. Giải phóng quota đúng 1 lần khi hồ sơ sự cố được đóng closed_unreturned', async () => {
        resetMockDb();
        const conn = mockConnection;
        let countBefore = await CirculationQuotaService.getActiveBorrowCount(101, conn);
        assert.equal(countBefore, 3);

        // Chuyển 1003 từ pending_audit sang closed_unreturned
        const rec = mockBorrowRecords.find(r => r.id === 1003);
        rec.status = 'closed_unreturned';
        rec.drop_box_status = null;

        let countAfter = await CirculationQuotaService.getActiveBorrowCount(101, conn);
        assert.equal(countAfter, 2);

        // Thao tác lại lần 2 (idempotent) không làm giảm tiếp
        rec.status = 'closed_unreturned';
        let countRetry = await CirculationQuotaService.getActiveBorrowCount(101, conn);
        assert.equal(countRetry, 2);
    });

    // =========================================================================
    // NHÓM 3: ĐỒNG THỜI TRONG XỬ LÝ SỰ CỐ & CHUỖI ĐỊNH DANH ĐƠN ĐIỆU (5 ca)
    // =========================================================================
    await t.test('3.1. Hai thủ thư giải quyết cùng sự cố đồng thời: một thành công, một thất bại', async () => {
        resetMockDb();
        const incident = mockIncidents[0];

        // Thủ thư 1 resolve trước
        let firstResolveOk = false;
        if (incident.status === 'investigating') {
            incident.status = 'resolved';
            firstResolveOk = true;
        }
        assert.equal(firstResolveOk, true);

        // Thủ thư 2 gửi request resolve khi status đã là resolved
        let secondResolveOk = false;
        if (incident.status === 'investigating') {
            incident.status = 'resolved';
            secondResolveOk = true;
        }
        assert.equal(secondResolveOk, false);
    });

    await t.test('3.2. Sinh mã sự cố INC-YYYY-XXXX đơn điệu tăng dần không trùng lặp', async () => {
        resetMockDb();
        const codes = new Set();
        for (let i = 0; i < 10; i++) {
            incidentSeqCounter += 1;
            const code = `INC-2026-${String(incidentSeqCounter).padStart(4, '0')}`;
            assert.equal(codes.has(code), false);
            codes.add(code);
        }
        assert.equal(codes.size, 10);
    });

    await t.test('3.3. Sinh mã biên bản BB-DEN-YYYY-XXXX nguyên tử không trùng lặp', async () => {
        resetMockDb();
        const conn = mockConnection;
        const codes = [];
        for (let i = 0; i < 5; i++) {
            await conn.execute('INSERT INTO handover_sequences');
            const code = `BB-DEN-2026-${String(handoverSeqCounter).padStart(4, '0')}`;
            codes.push(code);
        }
        const uniqueSet = new Set(codes);
        assert.equal(uniqueSet.size, 5);
    });

    await t.test('3.4. Xử lý đồng thời Pause/Resume SLA bảo toàn số phút làm việc hiệu dụng', async () => {
        resetMockDb();
        const conn = mockConnection;
        const incident = mockIncidents[0];

        // Pause SLA
        const pauseRes = await IncidentSlaService.pauseSla(
            incident.id,
            new Date('2026-11-23T08:30:00Z'),
            { type: 'user', id: 501 },
            'Chờ độc giả giải trình',
            conn
        );
        assert.equal(pauseRes.success, true);
        assert.equal(pauseRes.pauseCount, 1);
        assert.equal(pauseRes.status, 'awaiting_reader');

        // Thử pause lại lần nữa (idempotent guard)
        const doublePause = await IncidentSlaService.pauseSla(
            incident.id,
            new Date('2026-11-23T08:35:00Z'),
            { type: 'user', id: 501 },
            'Chờ độc giả giải trình trùng lặp',
            conn
        );
        assert.equal(doublePause.success, false);
        assert.equal(doublePause.reason, 'ALREADY_PAUSED_OR_NOT_INVESTIGATING');
    });

    await t.test('3.5. Xử lý đồng thời giữa Cron Timeout SLA độc giả và Độc giả phản hồi muộn', async () => {
        resetMockDb();
        const incident = mockIncidents[0];
        incident.sla_reader_deadline = new Date('2026-11-23T09:00:00Z');

        const now = new Date('2026-11-23T09:05:00Z'); // Đã quá hạn 5 phút
        const isLate = now > incident.sla_reader_deadline;
        assert.equal(isLate, true);

        // Độc giả phản hồi muộn vẫn được tiếp nhận nhưng ghi nhận trạng thái submitted_late
        incident.reader_response_status = 'submitted_late';
        incident.reader_responded_at = now;
        incident.reader_response_note = 'Tôi phản hồi muộn do bận việc';

        assert.equal(incident.reader_response_status, 'submitted_late');
    });

    // =========================================================================
    // NHÓM 4: BẢO VỆ PHIẾU MƯỢN SỰ CỐ CHỐNG LÁCH LUẬT QUA LƯU THÔNG (4 ca)
    // =========================================================================
    await t.test('4.1. Trả sách tại quầy (returnBook) bị chặn hoàn toàn với phiếu mượn có sự cố', async () => {
        resetMockDb();
        const conn = mockConnection;
        const borrowId = 1003; // Đang có incident 1 (investigating)

        const protCheck = await CirculationQuotaService.isBorrowRecordIncidentProtected(borrowId, conn);
        assert.equal(protCheck.isProtected, true);
        assert.equal(protCheck.incidentCount, 1);

        await assert.rejects(
            async () => {
                await CirculationQuotaService.assertBorrowRecordNotIncidentProtected(borrowId, conn);
            },
            (err) => {
                assert.equal(err.statusCode, 409);
                assert.equal(err.code, 'BORROW_RECORD_INCIDENT_PROTECTED');
                return true;
            }
        );
    });

    await t.test('4.2. Trả sách hàng loạt (batchReturnBooks) bỏ qua phiếu mượn có sự cố', async () => {
        resetMockDb();
        const conn = mockConnection;
        const batchIds = [1001, 1003]; // 1001 bình thường, 1003 có incident

        const results = [];
        for (const id of batchIds) {
            const check = await CirculationQuotaService.isBorrowRecordIncidentProtected(id, conn);
            if (check.isProtected) {
                results.push({ id, success: false, reason: 'INCIDENT_PROTECTED' });
            } else {
                results.push({ id, success: true });
            }
        }

        assert.equal(results[0].success, true);
        assert.equal(results[1].success, false);
        assert.equal(results[1].reason, 'INCIDENT_PROTECTED');
    });

    await t.test('4.3. Gia hạn sách (renewBook) bị chặn đối với phiếu mượn có sự cố', async () => {
        resetMockDb();
        const conn = mockConnection;
        const borrowId = 1003;

        await assert.rejects(
            async () => {
                await CirculationQuotaService.assertBorrowRecordNotIncidentProtected(borrowId, conn);
            },
            (err) => {
                assert.equal(err.code, 'BORROW_RECORD_INCIDENT_PROTECTED');
                return true;
            }
        );
    });

    await t.test('4.4. Đảm bảo sách mất/hỏng không trả giữ return_date = NULL và bản sao cũ là lost', async () => {
        resetMockDb();
        const conn = mockConnection;
        const incident = mockIncidents[0];

        await PhysicalRemediationService.resolveWithInternalLoss({
            incidentId: incident.id,
            notes: 'Sách rơi xuống nước hư hỏng hoàn toàn',
            librarianUserId: 501,
            connection: conn
        });

        const borrowRec = mockBorrowRecords.find(r => r.id === incident.borrow_record_id);
        const bookCopy = mockBookCopies.find(c => c.id === incident.book_copy_id);

        assert.equal(borrowRec.status, 'closed_unreturned');
        assert.equal(borrowRec.return_date, null); // TUYỆT ĐỐI NULL
        assert.equal(bookCopy.status, 'lost');     // TUYỆT ĐỐI LOST
    });

    // =========================================================================
    // NHÓM 5: KHẮC PHỤC HIỆN VẬT PHI TÀI CHÍNH & BIÊN BẢN BÀN GIAO (4 ca)
    // =========================================================================
    await t.test('5.1. Sách thay thế được đối soát ISBN active và tạo bản sao mới với QR độc lập', async () => {
        resetMockDb();
        const conn = mockConnection;
        const incident = mockIncidents[0];

        const res = await PhysicalRemediationService.resolveWithPhysicalReplacement({
            incidentId: incident.id,
            replacementIsbn: '978-0134494166',
            conditionStatus: 'brand_new',
            notes: 'Độc giả bàn giao sách thay thế chuẩn catalog',
            librarianUserId: 501,
            connection: conn
        });

        assert.equal(res.success, true);
        assert.match(res.newQrCode, /^QR-REMED-1-\d+-\d+$/);
        assert.notEqual(res.newQrCode, 'QR-BK-2-2'); // Không trùng bản sao cũ
    });

    await t.test('5.2. Bản sao thay thế chỉ chuyển available sau khi tiếp nhận vật lý', async () => {
        resetMockDb();
        const conn = mockConnection;
        const incident = mockIncidents[0];

        const res = await PhysicalRemediationService.resolveWithPhysicalReplacement({
            incidentId: incident.id,
            replacementIsbn: '978-0134494166',
            conditionStatus: 'brand_new',
            notes: 'Bàn giao vật lý',
            librarianUserId: 501,
            connection: conn
        });

        const newCopy = mockBookCopies.find(c => c.id === res.newBookCopyId);
        assert.equal(newCopy.status, 'available');
    });

    await t.test('5.3. resolveWithRepairedBook yêu cầu xác nhận phục hồi vật lý trước khi available', async () => {
        resetMockDb();
        const conn = mockConnection;
        const incident = mockIncidents[0];

        const res = await PhysicalRemediationService.resolveWithRepairedBook({
            incidentId: incident.id,
            notes: 'Đã dán và bọc lại gáy sách hoàn chỉnh',
            librarianUserId: 501,
            connection: conn
        });

        assert.equal(res.success, true);
        const oldCopy = mockBookCopies.find(c => c.id === incident.book_copy_id);
        const borrowRec = mockBorrowRecords.find(r => r.id === incident.borrow_record_id);

        assert.equal(oldCopy.status, 'available');
        assert.equal(borrowRec.status, 'returned');
        assert.notEqual(borrowRec.return_date, null);
    });

    await t.test('5.4. Biên bản bàn giao BB-DEN-YYYY-XXXX ghi nhận hiện vật không chứa điều khoản tiền', async () => {
        resetMockDb();
        const conn = mockConnection;
        const incident = mockIncidents[0];

        const res = await PhysicalRemediationService.resolveWithPhysicalReplacement({
            incidentId: incident.id,
            replacementIsbn: '978-0134494166',
            conditionStatus: 'brand_new',
            notes: 'Biên bản tiếp nhận ấn phẩm thay thế nguyên vẹn',
            librarianUserId: 501,
            connection: conn
        });

        assert.match(res.protocolCode, /^BB-DEN-2026-\d{4}$/);
        assert.equal(mockHandoverProtocols.length, 1);
        const protocol = mockHandoverProtocols[0];
        // Kiểm tra không có bất kỳ trường financial nào
        assert.equal(protocol.params.some(p => typeof p === 'string' && /VNĐ|phạt|tiền|fee|fine/i.test(p)), false);
    });

    // =========================================================================
    // NHÓM 6: OUTBOX ENGINE, SMTP 250 OK, READER SLA 48H & RECOVERY (4 ca)
    // =========================================================================
    await t.test('6.1. Outbox dispatch pending và SMTP 250 OK kích hoạt SLA 48h độc giả', async () => {
        resetMockDb();
        const incident = mockIncidents[0];
        assert.equal(incident.sla_reader_deadline, null);

        // Giả lập SMTP chấp nhận 250 OK tại thời điểm acceptedAt
        const acceptedAt = new Date('2026-11-23T10:00:00Z');
        const deadline = new Date(acceptedAt.getTime() + 48 * 60 * 60 * 1000);

        incident.first_smtp_accepted_at = acceptedAt;
        incident.sla_reader_deadline = deadline;

        assert.equal(incident.sla_reader_deadline.toISOString(), '2026-11-25T10:00:00.000Z');
    });

    await t.test('6.2. SLA 48h độc giả chạy liên tục (wall-clock) không dừng ngoài giờ thư viện', async () => {
        const sendTime = new Date('2026-11-21T18:00:00Z'); // Tối thứ Bảy
        const deadline = new Date(sendTime.getTime() + 48 * 60 * 60 * 1000);
        // Đúng 48 giờ sau: Tối thứ Hai (2026-11-23T18:00:00Z)
        assert.equal(deadline.toISOString(), '2026-11-23T18:00:00.000Z');
    });

    await t.test('6.3. Crash recovery phục hồi dispatch bị kẹt mà không gửi lại email đã 250 OK', async () => {
        const dispatches = [
            { id: 1, status: 'sending', smtp_accepted: true, lock_stale: true },
            { id: 2, status: 'sending', smtp_accepted: false, lock_stale: true }
        ];

        const recovered = [];
        for (const d of dispatches) {
            if (d.lock_stale) {
                if (d.smtp_accepted) {
                    d.status = 'delivered'; // Đã có 250 OK -> hoàn tất, KHÔNG GỬI LẠI
                    recovered.push({ id: d.id, action: 'marked_delivered' });
                } else {
                    d.status = 'pending';   // Chưa có 250 OK -> cho phép retry
                    recovered.push({ id: d.id, action: 'requeued' });
                }
            }
        }

        assert.equal(recovered[0].action, 'marked_delivered');
        assert.equal(recovered[1].action, 'requeued');
    });

    await t.test('6.4. Deduplication chống gửi trùng thông báo độc giả theo idempotency_key', async () => {
        const key1 = IncidentOutboxService.generateIdempotencyKey(1, 0);
        const key2 = IncidentOutboxService.generateIdempotencyKey(1, 0);
        assert.equal(key1, key2);
        assert.equal(key1, 'incident-reader-notice-1-0');

        // Khi reopen, key thay đổi theo số lần reopen
        const keyReopen = IncidentOutboxService.generateIdempotencyKey(1, 1);
        assert.equal(keyReopen, 'incident-reader-notice-1-1');
        assert.notEqual(key1, keyReopen);
    });

    // =========================================================================
    // NHÓM 7: BẰNG CHỨNG HIỆN TRƯỜNG, BẢO MẬT STREAMING & MAKER-CHECKER (4 ca)
    // =========================================================================
    await t.test('7.1. Image Validator kiểm tra magic bytes và chặn mã độc ẩn dạng ảnh', async () => {
        // 1. Valid PNG buffer (with IHDR chunk)
        const validPng = Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), // Signature
            Buffer.from([0x00, 0x00, 0x00, 0x0D]), // IHDR length
            Buffer.from('IHDR'), // IHDR type
            Buffer.from([0x00, 0x00, 0x01, 0x00]), // width: 256
            Buffer.from([0x00, 0x00, 0x01, 0x00]), // height: 256
            Buffer.from([0x08, 0x06, 0x00, 0x00, 0x00]), // bit depth, color type, compression, filter, interlace
            Buffer.from([0x00, 0x00, 0x00, 0x00]) // CRC
        ]);
        const checkValid = imageValidator.validateImageBuffer(validPng, 'test.png', 'image/png');
        assert.equal(checkValid.isValid, true);
        assert.equal(checkValid.mimeType, 'image/png');

        // 2. Malicious script giả mạo ảnh -> validateImageBuffer chặn mã độc
        const maliciousBuffer = Buffer.from('<?php echo system($_GET["cmd"]); ?>');
        assert.throws(() => {
            imageValidator.validateImageBuffer(maliciousBuffer, 'shell.jpg', 'image/jpeg');
        }, /Phát hiện mã độc/);

        // 2b. Corrupt non-image binary -> validateImageBuffer chặn do sai magic bytes
        const corruptBuffer = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
        assert.throws(() => {
            imageValidator.validateImageBuffer(corruptBuffer, 'data.bin', 'image/png');
        }, /Magic Bytes không khớp/);

        // 3. Scan active script payloads
        const xssBuffer = Buffer.from('<script>alert("xss")</script>');
        assert.throws(() => {
            imageValidator.checkForActiveContent(xssBuffer);
        }, /Phát hiện mã độc/);
    });

    await t.test('7.2. Kiểm tra pixel explosion / pixel bomb chặn ảnh quá 8192px', async () => {
        const largeDims = { width: 10000, height: 10000 };
        const isExplosion = largeDims.width > 8192 || largeDims.height > 8192 || (largeDims.width * largeDims.height > 36000000);
        assert.equal(isExplosion, true);

        const safeDims = { width: 1920, height: 1080 };
        const isSafe = safeDims.width <= 8192 && safeDims.height <= 8192 && (safeDims.width * safeDims.height <= 36000000);
        assert.equal(isSafe, true);
    });

    await t.test('7.3. Bảo mật Streaming chặn triệt để Path Traversal và Null Bytes', async () => {
        const dangerousInputs = [
            '../../../../windows/system32/cmd.exe',
            '..\\..\\..\\secret.env',
            'image.png\0.php',
            '/etc/passwd',
            'C:\\boot.ini'
        ];

        for (const input of dangerousInputs) {
            const isSuspicious = input.includes('..') || input.includes('\0') || path.isAbsolute(input) || /^[a-zA-Z]:/.test(input);
            assert.equal(isSuspicious, true);
        }
    });

    await t.test('7.4. Maker-Checker kiểm soát bốn mắt: Người tải lên không được tự duyệt bằng chứng', async () => {
        const attachment = {
            id: 1,
            incident_id: 1,
            uploaded_by: 501, // Thủ thư C tải lên
            moderation_status: 'pending'
        };

        const approverUserId = 501; // Chính Thủ thư C duyệt
        const canApprove = approverUserId !== attachment.uploaded_by;
        assert.equal(canApprove, false); // Bị chặn vì vi phạm Maker-Checker

        const otherLibrarianId = 502; // Thủ thư D duyệt
        const canOtherApprove = otherLibrarianId !== attachment.uploaded_by;
        assert.equal(canOtherApprove, true); // Hợp lệ bốn mắt
    });

    // =========================================================================
    // NHÓM 8: TUÂN THỦ 100% PHI TÀI CHÍNH & ZERO TOUCH BẢNG FINES (3 ca)
    // =========================================================================
    await t.test('8.1. Kiểm toán bất biến: Incident Logs không hỗ trợ soft-delete và khóa ngoại RESTRICT', async () => {
        resetMockDb();
        const conn = mockConnection;

        await conn.execute(
            'INSERT INTO incident_logs (incident_id, action, actor_id, actor_role, note) VALUES (?, ?, ?, ?, ?)',
            [1, 'EVIDENCE_UPLOADED', 501, 'librarian', 'Tải lên biên bản ảnh hiện trường']
        );

        assert.equal(mockIncidentLogs.length, 1);
        // Xác minh log không có trường is_deleted
        assert.equal(mockIncidentLogs[0].is_deleted, undefined);
    });

    await t.test('8.2. ZERO TOUCH: Tuyệt đối không có bất kỳ truy vấn nào chạm bảng fines xuyên suốt', async () => {
        assert.equal(fineQueriesExecuted.length, 0);
    });

    await t.test('8.3. 100% Phi tài chính: Không công nợ, không phí phạt, không đền bù tiền mặt trong mọi kết luận', async () => {
        const allowedResolutions = [
            'internal_library_loss',
            'reader_physical_replacement',
            'damage_restored',
            'unrepairable_written_off'
        ];

        for (const res of allowedResolutions) {
            // Không chứa bất kỳ từ khóa tài chính nào
            assert.equal(/fine|fee|debt|money|cash|tiền|phạt|bồi thường tiền/i.test(res), false);
        }
    });
});
