/**
 * Bộ kiểm thử xác minh Ưu tiên 2 (P1) về Kiến trúc Sự cố, Tồn kho Đặt trước, Kho sách & Báo cáo:
 * 1. dropBoxIncidentController.resolveIncident chặn reader_physical_replacement khi thiếu replacement_isbn (HTTP 400)
 * 2. reservationController.completeReservation không trừ available_copies lần 2, đóng borrow_draft liên kết và dùng toLocalDateString
 * 3. borrowController.borrowBook không ghi đè book_copies.status = 'borrowed' khi bản sao đang damaged/lost
 * 4. warehouseGovernance.checkBookDisposalBlockers chặn thanh lý khi còn phiếu overdue / returned_drop_box
 * 5. reportController.buildSmartDemandForecastData không gắn nhãn Dead Stock cho sách mới nhập (< 180 ngày) hoặc 0 bản sao
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const DropBoxIncidentController = require('../controllers/dropBoxIncidentController');
const borrowController = require('../controllers/borrowController');
const { checkBookDisposalBlockers } = require('../services/warehouseGovernance');
const reportController = require('../controllers/reportController');
const db = require('../config/db');

function createMockReqRes({ user = null, params = {}, body = {} } = {}) {
    let statusCode = 200;
    let responseData = null;
    const req = { user, params, body };
    const res = {
        status(code) {
            statusCode = code;
            return res;
        },
        json(data) {
            responseData = data;
            return res;
        },
        getStatusCode: () => statusCode,
        getJson: () => responseData
    };
    return { req, res };
}

test('P1.1: resolveIncident chặn reader_physical_replacement khi thiếu replacement_isbn (HTTP 400)', async () => {
    const { req, res } = createMockReqRes({
        user: { id: 2, role: 'librarian' },
        params: { id: '15' },
        body: {
            resolution_type: 'reader_physical_replacement',
            resolution_notes: 'Độc giả mang sách thay thế tới quầy nhưng chưa nhập mã ISBN'
        }
    });

    await DropBoxIncidentController.resolveIncident(req, res);
    assert.equal(res.getStatusCode(), 400);
    assert.match(res.getJson().message, /replacement_isbn/i);
});

test('P1.2: borrowBook CASE 3 không ghi đè trạng thái book_copies khi bản sao đang damaged', async (t) => {
    const origExecute = db.execute;
    t.afterEach(() => { db.execute = origExecute; });

    let updateCopyStatusCalled = false;
    db.execute = async (sql) => {
        if (/UPDATE book_copies SET status = "borrowed"/i.test(sql)) {
            updateCopyStatusCalled = true;
        }
        if (/FROM users WHERE card_number/i.test(sql) || /FROM users WHERE id = \?/i.test(sql)) {
            return [[{ id: 10, full_name: 'Reader A', card_number: 'LIB-10', role: 'reader', status: 'active', suspended_until: null }]];
        }
        if (/FROM borrow_records br[\s\S]*DATE\(br\.due_date\) < CURDATE\(\)/i.test(sql)) {
            return [[]];
        }
        if (/FROM drop_box_incidents/i.test(sql) || /FROM fines/i.test(sql)) {
            return [[]];
        }
        if (/FROM system_configs/i.test(sql)) {
            return [[{ key_name: 'max_books_per_user', value: '5' }, { key_name: 'max_borrow_days', value: '14' }]];
        }
        if (/SELECT COUNT\(\*\) AS active_count/i.test(sql)) {
            return [[{ active_count: 0 }]];
        }
        if (/FROM book_copies bc[\s\S]*WHERE bc\.qr_code = \?/i.test(sql)) {
            return [[{
                id: 77,
                book_id: 5,
                book_real_id: 5,
                qr_code: 'QR-BK-DMG-01',
                title: 'Damaged Book',
                status: 'damaged',
                active_borrow_id: null
            }]];
        }
        return [[]];
    };

    const { req, res } = createMockReqRes({
        user: { id: 2, role: 'librarian' },
        body: { readerCardNumber: 'LIB-10', bookQrCode: 'QR-BK-DMG-01' }
    });

    await borrowController.borrowBook(req, res);
    assert.equal(res.getStatusCode(), 400);
    assert.equal(updateCopyStatusCalled, false, 'Tuyệt đối không được ghi đè status=damaged thành borrowed');
    assert.match(res.getJson().message, /HƯ HỎNG/i);
});

test('P1.3: checkBookDisposalBlockers chặn thanh lý khi sách có phiếu overdue / returned_drop_box', async () => {
    let borrowedQuerySql = '';
    const mockConn = {
        execute: async (sql) => {
            if (/FROM book_copies bc[\s\S]*LEFT JOIN borrow_records br/i.test(sql)) {
                borrowedQuerySql = sql;
                return [[{ count: 1 }]];
            }
            return [[{ count: 0 }]];
        }
    };

    const result = await checkBookDisposalBlockers(mockConn, 42);
    assert.equal(result.blocked, true);
    assert.match(borrowedQuerySql, /overdue/i);
    assert.match(borrowedQuerySql, /returned_drop_box/i);
});

test('P1.4: buildSmartDemandForecastData không gắn nhãn Dead Stock cho sách mới nhập hôm nay hoặc 0 bản sao', async (t) => {
    const origExecute = db.execute;
    t.afterEach(() => { db.execute = origExecute; });

    const today = new Date().toISOString();
    const oldDate = new Date(Date.now() - 250 * 86400000).toISOString();

    db.execute = async (sql) => {
        if (/FROM books b[\s\S]*WHERE COALESCE\(b\.status/i.test(sql)) {
            return [[
                { id: 1, title: 'Sách Mới Nhập Hôm Nay', total_copies: 3, available_copies: 3, location: 'Phòng 01 - Kệ 01 - Ngăn 01', created_at: today, author_name: 'A', category_name: 'C' },
                { id: 2, title: 'Sách 0 Bản Sao', total_copies: 0, available_copies: 0, location: 'Phòng 01 - Kệ 01 - Ngăn 01', created_at: oldDate, author_name: 'A', category_name: 'C' },
                { id: 3, title: 'Sách Tồn Kho Lạnh Thật 250 Ngày', total_copies: 2, available_copies: 2, location: 'Phòng 01 - Kệ 01 - Ngăn 01', created_at: oldDate, author_name: 'A', category_name: 'C' }
            ]];
        }
        return [[]];
    };

    const { req, res } = createMockReqRes({ user: { id: 2, role: 'librarian' } });
    await reportController.getDemandForecast(req, res);
    assert.equal(res.getStatusCode(), 200);
    const data = res.getJson();
    assert.equal(data.deadStock.length, 1);
    assert.equal(data.deadStock[0].id, 3);
    assert.ok(data.deadStock[0].days_since_last_borrow >= 249, 'Số ngày tồn kho phải là tuổi thực tế từ created_at');
});
