/**
 * Bộ kiểm thử xác minh Ưu tiên 3 (P2) về Thẻ hết hạn, Bảo mật Auth/RBAC, Chống trùng thông báo & Kiểm kê kệ:
 * 1. CirculationQuotaService.checkBorrowEligibility chặn thẻ đã hết hạn (CARD_EXPIRED)
 * 2. userController.renewReaderCard gia hạn thẻ +4 năm và ghi activity_logs
 * 3. authenticateToken chặn ngay JWT của tài khoản đang bị khóa (status = 'locked')
 * 4. authController.resetPassword khóa sau 5 lần nhập sai OTP (HTTP 429)
 * 5. userController RBAC: chặn librarian xem hồ sơ admin/owner và chặn admin khóa admin khác
 * 6. bookController.scanCopyForShelfAudit cảnh báo status_mismatch khi bản sao đang borrowed/lost/damaged xuất hiện trên kệ
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const CirculationQuotaService = require('../services/circulationQuotaService');
const { authenticateToken, getJwtSecret } = require('../middlewares/authMiddleware');
const authController = require('../controllers/authController');
const userController = require('../controllers/userController');
const bookController = require('../controllers/bookController');
const db = require('../config/db');

function createMockReqRes({ user = null, params = {}, body = {}, headers = {} } = {}) {
    let statusCode = 200;
    let responseData = null;
    const req = { user, params, body, headers };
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

test('P2.1: CirculationQuotaService chặn độc giả có thẻ đã hết hạn (CARD_EXPIRED)', async () => {
    const expiredDate = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
    const mockConn = {
        execute: async (sql) => {
            if (/FROM users WHERE id = \?/i.test(sql)) {
                return [[{
                    id: 99,
                    full_name: 'Expired Reader',
                    email: 'exp@test.com',
                    role: 'reader',
                    card_number: 'LIB-RD-000099',
                    card_expiry: expiredDate,
                    status: 'active',
                    suspended_until: null
                }]];
            }
            return [[]];
        }
    };

    const result = await CirculationQuotaService.checkBorrowEligibility(99, 1, mockConn);
    assert.equal(result.allowed, false);
    assert.equal(result.reason, 'CARD_EXPIRED');
    assert.match(result.message, /hết hạn/i);
});

test('P2.2: userController.renewReaderCard gia hạn thẻ độc giả và ghi nhật ký', async (t) => {
    const origExecute = db.execute;
    t.afterEach(() => { db.execute = origExecute; });

    let updatedExpiry = null;
    let auditLogged = false;
    db.execute = async (sql, params) => {
        if (/SELECT id, full_name, email, role, card_number, card_expiry, status FROM users/i.test(sql)) {
            return [[{ id: 55, full_name: 'Reader Z', email: 'z@test.com', role: 'reader', card_number: 'LIB-RD-000055', card_expiry: '2025-01-01', status: 'active' }]];
        }
        if (/UPDATE users SET card_expiry = \?/i.test(sql)) {
            updatedExpiry = params[0];
            return [{ affectedRows: 1 }];
        }
        if (/INSERT INTO activity_logs/i.test(sql)) {
            auditLogged = true;
            return [{ affectedRows: 1 }];
        }
        return [[]];
    };

    const { req, res } = createMockReqRes({
        user: { id: 2, role: 'librarian' },
        params: { id: '55' },
        body: { years: 4 }
    });
    await userController.renewReaderCard(req, res);
    assert.equal(res.getStatusCode(), 200);
    assert.ok(updatedExpiry, 'Phải cập nhật card_expiry mới');
    assert.ok(new Date(updatedExpiry).getFullYear() >= new Date().getFullYear() + 3);
    assert.equal(auditLogged, true);
});

test('P2.3: authenticateToken chặn ngay JWT của tài khoản đã bị khóa (status = locked)', async (t) => {
    const origExecute = db.execute;
    t.afterEach(() => { db.execute = origExecute; });

    db.execute = async () => [[{ status: 'locked', role: 'reader' }]];

    const token = jwt.sign({ id: 77, role: 'reader', email: 'locked@test.com' }, getJwtSecret(), { expiresIn: '1h' });
    const { req, res } = createMockReqRes({ headers: { authorization: `Bearer ${token}` } });

    let nextCalled = false;
    await new Promise((resolve) => {
        const origJson = res.json.bind(res);
        res.json = (data) => {
            origJson(data);
            resolve();
            return res;
        };
        authenticateToken(req, res, () => {
            nextCalled = true;
            resolve();
        });
    });

    assert.equal(nextCalled, false);
    assert.equal(res.getStatusCode(), 403);
    assert.match(res.getJson().message, /bị khóa/i);
});

test('P2.4: authController.resetPassword khóa sau 5 lần nhập sai OTP (HTTP 429)', async (t) => {
    const origExecute = db.execute;
    t.afterEach(() => { db.execute = origExecute; });

    let invalidatedTokens = false;
    db.execute = async (sql) => {
        if (/SELECT id, full_name, email, status FROM users/i.test(sql)) {
            return [[{ id: 88, full_name: 'OTP User', email: 'otp_lock@test.com', status: 'active' }]];
        }
        if (/FROM password_reset_tokens/i.test(sql)) {
            return [[]];
        }
        if (/UPDATE password_reset_tokens SET used = 1/i.test(sql)) {
            invalidatedTokens = true;
            return [{ affectedRows: 1 }];
        }
        return [[]];
    };

    for (let i = 1; i <= 4; i++) {
        const { req, res } = createMockReqRes({
            body: { email: 'otp_lock@test.com', resetCode: '000000', newPassword: 'newpassword123' }
        });
        await authController.resetPassword(req, res);
        assert.equal(res.getStatusCode(), 400);
    }

    const { req: req5, res: res5 } = createMockReqRes({
        body: { email: 'otp_lock@test.com', resetCode: '000000', newPassword: 'newpassword123' }
    });
    await authController.resetPassword(req5, res5);
    assert.equal(res5.getStatusCode(), 429);
    assert.equal(invalidatedTokens, true);
});

test('P2.5: userController chặn librarian xem hồ sơ admin và chặn admin khóa admin khác', async (t) => {
    const origExecute = db.execute;
    t.afterEach(() => { db.execute = origExecute; });

    db.execute = async () => [[{ id: 1, full_name: 'Admin One', email: 'admin@test.com', role: 'admin', status: 'active' }]];

    // Librarian trying to view Admin profile
    const { req: reqGet, res: resGet } = createMockReqRes({
        user: { id: 2, role: 'librarian' },
        params: { id: '1' }
    });
    await userController.getUserProfile(reqGet, resGet);
    assert.equal(resGet.getStatusCode(), 403);

    // Admin trying to lock another Admin
    const { req: reqLock, res: resLock } = createMockReqRes({
        user: { id: 9, role: 'admin' },
        params: { id: '1' },
        body: { status: 'locked' }
    });
    await userController.updateUserStatus(reqLock, resLock);
    assert.equal(resLock.getStatusCode(), 403);
});

test('P2.6: scanCopyForShelfAudit cảnh báo status_mismatch và ghi log khi bản sao borrowed xuất hiện trên kệ', async (t) => {
    const origExecute = db.execute;
    t.afterEach(() => { db.execute = origExecute; });

    let anomalyLogged = false;
    db.execute = async (sql) => {
        if (/FROM book_copies bc/i.test(sql)) {
            return [[{
                copy_id: 301,
                qr_code: 'QR-BK-301',
                copy_status: 'borrowed',
                book_id: 10,
                book_title: 'Clean Code',
                isbn: '978-0132350884',
                raw_location: 'Phòng 01 - Kệ 01 - Ngăn 01',
                borrower_name: 'Nguyen Van B'
            }]];
        }
        if (/INSERT INTO activity_logs/i.test(sql)) {
            anomalyLogged = true;
            return [{ affectedRows: 1 }];
        }
        return [[]];
    };

    const { req, res } = createMockReqRes({
        user: { id: 2, role: 'librarian' },
        body: { qrCode: 'QR-BK-301', targetLocation: 'Phòng 01 - Kệ 01 - Ngăn 01' }
    });
    await bookController.scanCopyForShelfAudit(req, res);
    assert.equal(res.getStatusCode(), 200);
    assert.equal(res.getJson().auditGroup, 'status_mismatch');
    assert.equal(anomalyLogged, true);
});

