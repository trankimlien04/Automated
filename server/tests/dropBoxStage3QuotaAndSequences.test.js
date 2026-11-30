const test = require('node:test');
const assert = require('node:assert/strict');
const CirculationQuotaService = require('../services/circulationQuotaService');
const IncidentSequenceService = require('../services/incidentSequenceService');
const {
    canonicalizeBusinessPayload,
    computeBusinessPayloadHash,
    validatePayloadMatch
} = require('../utils/payloadHasher');

test('Phân hệ Giai đoạn 3.2.1 - Hạn ngạch mượn, Cấp số sự cố & Idempotency Hash', async (t) => {
    await t.test('1. CirculationQuotaService - Truy vấn đếm chính xác bao gồm overdue và loại trừ closed_unreturned', async () => {
        let executedSql = '';
        let executedParams = [];

        const mockConnection = {
            execute: async (sql, params) => {
                executedSql = sql;
                executedParams = params;
                return [[{ active_count: 3 }]];
            }
        };

        const count = await CirculationQuotaService.getActiveBorrowCount(105, mockConnection);
        assert.equal(count, 3);
        assert.equal(executedParams[0], 105);

        // Kiểm tra câu lệnh SQL bắt buộc phải có 'overdue' và 'closed_unreturned'
        assert.match(executedSql, /status IN \('borrowing', 'overdue'\)/i, 'Phải đếm cả borrowing và overdue');
        assert.match(executedSql, /drop_box_status = 'pending_audit'/i, 'Phải đếm returned_drop_box có pending_audit');
        assert.match(executedSql, /status <> 'closed_unreturned'/i, 'Phải loại trừ status closed_unreturned');
    });

    await t.test('2. CirculationQuotaService - Kiểm tra hạn ngạch mượn (validateBorrowEligibility)', async () => {
        const mockConnection = {
            execute: async () => [[{ active_count: 4 }]]
        };

        // Đang giữ 4 cuốn, hạn ngạch tối đa 5 cuốn -> mượn thêm 1 cuốn: ĐỦ ĐIỀU KIỆN
        const check1 = await CirculationQuotaService.validateBorrowEligibility(101, 1, 5, mockConnection);
        assert.equal(check1.eligible, true);
        assert.equal(check1.currentActive, 4);
        assert.equal(check1.availableQuota, 1);

        // Đang giữ 4 cuốn, hạn ngạch tối đa 5 cuốn -> mượn thêm 2 cuốn: VƯỢT HẠN NGẠCH
        const check2 = await CirculationQuotaService.validateBorrowEligibility(101, 2, 5, mockConnection);
        assert.equal(check2.eligible, false);
        assert.match(check2.reason, /Vượt quá hạn ngạch mượn sách/i);
    });

    await t.test('3. IncidentSequenceService - Năm sinh mã sự cố theo múi giờ Thư viện (Asia/Ho_Chi_Minh)', async () => {
        // Giờ UTC: 2026-12-31T20:00:00Z (8pm tối 31/12/2026 tại London UTC)
        // Giờ Việt Nam (UTC+7): 2027-01-01T03:00:00 (3h sáng 01/01/2027)
        const newYearBoundaryDate = new Date('2026-12-31T20:00:00.000Z');

        const yearInVietnam = IncidentSequenceService.getLibraryYear('Asia/Ho_Chi_Minh', newYearBoundaryDate);
        const yearInUtc = IncidentSequenceService.getLibraryYear('UTC', newYearBoundaryDate);

        assert.equal(yearInVietnam, 2027, 'Theo giờ Việt Nam (UTC+7), lúc này đã sang năm 2027');
        assert.equal(yearInUtc, 2026, 'Theo giờ UTC, lúc này vẫn là năm 2026');
    });

    await t.test('4. IncidentSequenceService - Cấp mã sự cố dạng INC-YYYY-XXXX nguyên tử', async () => {
        const sqlCalls = [];
        const mockConnection = {
            execute: async (sql, params) => {
                sqlCalls.push({ sql, params });
                if (sql.includes('SELECT LAST_INSERT_ID()')) {
                    return [[{ seq: 42 }]];
                }
                return [{ affectedRows: 1 }];
            }
        };

        const result = await IncidentSequenceService.generateNextIncidentCode(mockConnection, 'Asia/Ho_Chi_Minh');
        assert.equal(result.sequenceNum, 42);
        assert.match(result.incidentCode, /^INC-\d{4}-0042$/);
        assert.equal(sqlCalls.length, 2);
        assert.match(sqlCalls[0].sql, /INSERT INTO incident_sequences/i);
        assert.match(sqlCalls[0].sql, /ON DUPLICATE KEY UPDATE current_seq = LAST_INSERT_ID\(current_seq \+ 1\)/i);
    });

    await t.test('5. PayloadHasher - Tính mã băm nhất quán bất kể thứ tự key và loại bỏ trường phụ', async () => {
        const payload1 = {
            borrow_record_id: 12,
            book_copy_id: 88,
            audit_session_id: 5,
            incident_type: 'damaged',
            initial_notes: 'Rách bìa trang 12',
            reported_condition: 'Bìa rách nặng',
            timestamp: Date.now(), // Trường phụ cần loại bỏ
            client_request_id: 'req-abc-123' // Trường phụ cần loại bỏ
        };

        const payload2 = {
            reported_condition: 'Bìa rách nặng',
            audit_session_id: 5,
            initial_notes: 'Rách bìa trang 12',
            incident_type: 'damaged',
            borrow_record_id: 12,
            book_copy_id: 88,
            random_trace_id: 'trace-xyz'
        };

        const hash1 = computeBusinessPayloadHash(payload1);
        const hash2 = computeBusinessPayloadHash(payload2);

        assert.equal(hash1.length, 64, 'SHA-256 phải có độ dài 64 ký tự hex');
        assert.equal(hash1, hash2, 'Hai payload cùng dữ liệu nghiệp vụ phải sinh mã băm 100% giống nhau');

        // Thử thay đổi 1 trường nghiệp vụ (Ví dụ đổi book_copy_id sang 89)
        const payloadModified = { ...payload1, book_copy_id: 89 };
        const hashModified = computeBusinessPayloadHash(payloadModified);
        assert.notEqual(hash1, hashModified, 'Khi đổi trường nghiệp vụ thì mã băm phải khác nhau');

        // Kiểm tra hàm xác thực validatePayloadMatch
        assert.equal(validatePayloadMatch(hash1, payload2), true);
        assert.equal(validatePayloadMatch(hash1, payloadModified), false);
    });
});

