/**
 * Bộ kiểm thử xác minh 5 lỗi Ưu tiên 1 (P0) về Vận hành & Bảo mật:
 * 1. CirculationQuotaService.checkBorrowEligibility() trả về maxBorrowDays
 * 2. POST /api/borrow/return bị khóa cho ['admin', 'librarian'] & hòm trả 24/7 pending_audit không xóa OVERDUE
 * 3. CirculationQuotaService.checkBorrowEligibility() chặn PENDING_REMEDIATION (fines & drop_box_incidents đang mở)
 * 4. renewBook kiểm tra đủ hàng đợi ('waiting','pending','notified','accepted','ready') & chặn tài khoản khóa/đình chỉ/quá hạn/sự cố
 * 5. saveBase64ToDisk siết allowlist MIME + magic bytes & POST /api/upload phân quyền theo thư mục
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const CirculationQuotaService = require('../services/circulationQuotaService');
const borrowController = require('../controllers/borrowController');
const borrowRoutes = require('../routes/borrowRoutes');
const uploadController = require('../controllers/uploadController');
const { saveBase64ToDisk, deleteDiskFile } = require('../utils/fileStorage');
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

test('P0.1 & P0.3 & P0.2b: CirculationQuotaService.checkBorrowEligibility', async (t) => {
    await t.test('Trả về maxBorrowDays đọc từ system_configs khi độc giả đủ điều kiện', async () => {
        const mockConn = {
            execute: async (sql) => {
                if (/FROM users WHERE id = \?/i.test(sql)) {
                    return [[{ id: 10, full_name: 'Nguyen Van A', email: 'a@test.com', role: 'reader', card_number: 'LIB-10', status: 'active', suspended_until: null }]];
                }
                if (/FROM borrow_records br[\s\S]*DATE\(br\.due_date\) < CURDATE\(\)/i.test(sql)) {
                    return [[]];
                }
                if (/FROM drop_box_incidents dbi/i.test(sql)) {
                    return [[]];
                }
                if (/FROM fines f/i.test(sql)) {
                    return [[]];
                }
                if (/FROM system_configs/i.test(sql)) {
                    return [[
                        { key_name: 'max_books_per_user', value: '6' },
                        { key_name: 'max_borrow_days', value: '21' }
                    ]];
                }
                if (/SELECT COUNT\(\*\) AS active_count/i.test(sql)) {
                    return [[{ active_count: 1 }]];
                }
                return [[]];
            }
        };

        const result = await CirculationQuotaService.checkBorrowEligibility(10, 1, mockConn);
        assert.equal(result.allowed, true);
        assert.equal(result.maxBooks, 6);
        assert.equal(result.maxBorrowDays, 21);
        assert.equal(result.remainingSlots, 5);
    });

    await t.test('Chặn mượn khi có drop_box_incidents đang mở (status <> resolved)', async () => {
        const mockConn = {
            execute: async (sql) => {
                if (/FROM users WHERE id = \?/i.test(sql)) {
                    return [[{ id: 11, full_name: 'Reader B', status: 'active', suspended_until: null }]];
                }
                if (/DATE\(br\.due_date\) < CURDATE\(\)/i.test(sql)) {
                    return [[]];
                }
                if (/FROM drop_box_incidents dbi/i.test(sql)) {
                    return [[{ id: 99, incident_code: 'INC-2026-0099', borrow_record_id: 50, incident_type: 'damaged', status: 'investigating' }]];
                }
                if (/FROM fines f/i.test(sql)) {
                    return [[]];
                }
                return [[]];
            }
        };

        const result = await CirculationQuotaService.checkBorrowEligibility(11, 1, mockConn);
        assert.equal(result.allowed, false);
        assert.equal(result.reason, 'PENDING_REMEDIATION');
        assert.equal(result.pendingRemediationCount, 1);
    });

    await t.test('Chặn mượn khi có biên bản PENDING_REMEDIATION trong fines', async () => {
        const mockConn = {
            execute: async (sql) => {
                if (/FROM users WHERE id = \?/i.test(sql)) {
                    return [[{ id: 12, full_name: 'Reader C', status: 'active', suspended_until: null }]];
                }
                if (/DATE\(br\.due_date\) < CURDATE\(\)/i.test(sql)) {
                    return [[]];
                }
                if (/FROM drop_box_incidents dbi/i.test(sql)) {
                    return [[]];
                }
                if (/FROM fines f/i.test(sql)) {
                    return [[{ id: 5, borrow_record_id: 60, violation_type: 'damaged', remediation_status: 'pending_remediation' }]];
                }
                return [[]];
            }
        };

        const result = await CirculationQuotaService.checkBorrowEligibility(12, 1, mockConn);
        assert.equal(result.allowed, false);
        assert.equal(result.reason, 'PENDING_REMEDIATION');
    });

    await t.test('Giữ trạng thái OVERDUE khi sách quá hạn đang ở returned_drop_box pending_audit', async () => {
        let overdueSqlCaptured = '';
        const mockConn = {
            execute: async (sql) => {
                if (/FROM users WHERE id = \?/i.test(sql)) {
                    return [[{ id: 13, full_name: 'Reader D', status: 'active', suspended_until: null }]];
                }
                if (/DATE\(br\.due_date\) < CURDATE\(\)/i.test(sql)) {
                    overdueSqlCaptured = sql;
                    return [[{ borrow_record_id: 77, status: 'returned_drop_box', drop_box_status: 'pending_audit', due_date: '2026-11-01' }]];
                }
                return [[]];
            }
        };

        const result = await CirculationQuotaService.checkBorrowEligibility(13, 1, mockConn);
        assert.equal(result.allowed, false);
        assert.equal(result.reason, 'OVERDUE');
        assert.match(overdueSqlCaptured, /returned_drop_box/i);
        assert.match(overdueSqlCaptured, /pending_audit/i);
    });
});

test('P0.2a: Khóa POST /api/borrow/return chỉ cho admin & librarian', async () => {
    const returnLayer = borrowRoutes.stack.find(
        (layer) => layer.route && layer.route.path === '/return' && layer.route.methods.post
    );
    assert.ok(returnLayer, 'Route POST /return phải tồn tại');
    // Phải có ít nhất 3 handler: authenticateToken, requireRole, returnBook
    assert.ok(returnLayer.route.stack.length >= 3, 'POST /return phải gắn middleware requireRole');

    // Kiểm tra middleware thứ 2 (requireRole) chặn reader với HTTP 403
    const roleMiddleware = returnLayer.route.stack[1].handle;
    const { req, res } = createMockReqRes({ user: { id: 20, role: 'reader' } });
    let nextCalled = false;
    roleMiddleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.getStatusCode(), 403);
});

test('P0.4: renewBook kiểm tra trạng thái độc giả và đủ trạng thái hàng đợi đặt trước', async (t) => {
    const origExecute = db.execute;

    t.afterEach(() => {
        db.execute = origExecute;
    });

    await t.test('Chặn gia hạn khi độc giả đang bị đình chỉ (suspended_until > NOW)', async () => {
        const futureDate = new Date(Date.now() + 5 * 86400000).toISOString();
        const dueDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);

        db.execute = async (sql) => {
            if (/FROM borrow_records br[\s\S]*WHERE br\.id = \?/i.test(sql)) {
                return [[{ id: 1, user_id: 20, book_copy_id: 5, book_real_id: 100, status: 'borrowing', due_date: dueDate, renewal_count: 0, title: 'Test Book' }]];
            }
            if (/SELECT id, status, user_id, book_copy_id, return_date FROM borrow_records/i.test(sql)) {
                return [[{ id: 1, status: 'borrowing', user_id: 20, book_copy_id: 5, return_date: null }]];
            }
            if (/FROM drop_box_incidents/i.test(sql)) {
                return [[]];
            }
            if (/SELECT id, status, suspended_until FROM users/i.test(sql)) {
                return [[{ id: 20, status: 'active', suspended_until: futureDate }]];
            }
            return [[]];
        };

        const { req, res } = createMockReqRes({
            user: { id: 20, role: 'reader' },
            body: { borrowRecordId: 1 }
        });
        await borrowController.renewBook(req, res);
        assert.equal(res.getStatusCode(), 400);
        assert.match(res.getJson().message, /tạm ngưng quyền mượn/i);
    });

    await t.test('Chặn gia hạn khi có độc giả khác đang chờ ở trạng thái waiting/notified/accepted', async () => {
        const dueDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
        let reservationSqlCaptured = '';

        db.execute = async (sql) => {
            if (/FROM borrow_records br[\s\S]*WHERE br\.id = \?/i.test(sql)) {
                return [[{ id: 2, user_id: 20, book_copy_id: 6, book_real_id: 101, status: 'borrowing', due_date: dueDate, renewal_count: 0, title: 'Popular Book' }]];
            }
            if (/SELECT id, status, user_id, book_copy_id, return_date FROM borrow_records/i.test(sql)) {
                return [[{ id: 2, status: 'borrowing', user_id: 20, book_copy_id: 6, return_date: null }]];
            }
            if (/FROM drop_box_incidents/i.test(sql)) {
                return [[]];
            }
            if (/SELECT id, status, suspended_until FROM users/i.test(sql)) {
                return [[{ id: 20, status: 'active', suspended_until: null }]];
            }
            if (/FROM borrow_records[\s\S]*DATE\(due_date\) < CURDATE\(\)/i.test(sql)) {
                return [[]];
            }
            if (/FROM fines/i.test(sql)) {
                return [[]];
            }
            if (/FROM reservations WHERE book_id = \?/i.test(sql)) {
                reservationSqlCaptured = sql;
                return [[{ id: 88, user_id: 30 }]];
            }
            return [[]];
        };

        const { req, res } = createMockReqRes({
            user: { id: 20, role: 'reader' },
            body: { borrowRecordId: 2 }
        });
        await borrowController.renewBook(req, res);
        assert.equal(res.getStatusCode(), 400);
        assert.match(res.getJson().message, /đặt trước trong hàng đợi/i);
        for (const st of ['waiting', 'pending', 'notified', 'accepted', 'ready']) {
            assert.ok(reservationSqlCaptured.includes(`'${st}'`), `SQL đặt trước phải kiểm tra trạng thái ${st}`);
        }
    });
});

test('P0.5: Bảo mật saveBase64ToDisk & phân quyền POST /api/upload', async (t) => {
    // 1x1 PNG hợp lệ (có đầy đủ magic bytes PNG: 89 50 4E 47 0D 0A 1A 0A)
    const validPngBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

    await t.test('Từ chối SVG và HTML payload (chống Stored XSS)', async () => {
        const svgPayload = 'data:image/svg+xml;base64,' + Buffer.from('<svg onload=alert(1)></svg>').toString('base64');
        await assert.rejects(() => saveBase64ToDisk(svgPayload, 'avatars', 'xss'), (err) => err.statusCode === 400);

        const htmlPayload = 'data:image/html;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
        await assert.rejects(() => saveBase64ToDisk(htmlPayload, 'avatars', 'xss'), (err) => err.statusCode === 400);
    });

    await t.test('Từ chối ảnh giả mạo MIME (khai báo image/png nhưng magic bytes là văn bản/HTML)', async () => {
        const fakePng = 'data:image/png;base64,' + Buffer.from('<script>alert(1)</script>1234567890').toString('base64');
        await assert.rejects(() => saveBase64ToDisk(fakePng, 'avatars', 'fake'), (err) => err.statusCode === 400);
    });

    await t.test('Từ chối javascript: URI trong saveBase64ToDisk', async () => {
        await assert.rejects(() => saveBase64ToDisk('javascript:alert(1)', 'avatars', 'js'), (err) => err.statusCode === 400);
    });

    await t.test('Chấp nhận ảnh PNG hợp lệ và ghi/xóa file thành công', async () => {
        const savedUrl = await saveBase64ToDisk(validPngBase64, 'avatars', 'p0_test');
        assert.match(savedUrl, /^\/uploads\/avatars\/p0_test_.*\.png$/);
        const deleted = await deleteDiskFile(savedUrl);
        assert.equal(deleted, true);
    });

    await t.test('POST /api/upload chặn reader tải lên thư mục covers (403) và cho phép avatars (200)', async () => {
        const { req: reqCovers, res: resCovers } = createMockReqRes({
            user: { id: 50, role: 'reader' },
            body: { image: validPngBase64, subfolder: 'covers', prefix: 'bad' }
        });
        await uploadController.uploadImage(reqCovers, resCovers);
        assert.equal(resCovers.getStatusCode(), 403);

        const { req: reqAvatar, res: resAvatar } = createMockReqRes({
            user: { id: 50, role: 'reader' },
            body: { image: validPngBase64, subfolder: 'avatars', prefix: 'ok' }
        });
        await uploadController.uploadImage(reqAvatar, resAvatar);
        assert.equal(resAvatar.getStatusCode(), 200);
        assert.ok(resAvatar.getJson().url);
        await deleteDiskFile(resAvatar.getJson().url);
    });
});

