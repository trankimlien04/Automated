const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// Mock db module before loading borrowController to avoid real MySQL network connection
const dbModulePath = require.resolve('../config/db');
let mockDbState = {
    copies: [],
    borrowRecords: [],
    books: [],
    users: [],
    fines: [],
    activityLogs: [],
    reservationsSynced: false,
    rollbackCalled: false,
    commitCalled: false,
    releaseCalled: false,
    failOnStep: null,
};

function resetMockDb() {
    mockDbState = {
        copies: [
            { id: 1, qr_code: 'BC-TEST-01', book_id: 10, status: 'borrowed', condition_note: null },
            { id: 2, qr_code: 'BC-TEST-02', book_id: 20, status: 'borrowed', condition_note: null },
            { id: 3, qr_code: 'BC-TEST-AVAILABLE', book_id: 30, status: 'available', condition_note: null },
            { id: 4, qr_code: 'BC-TEST-CONFLICT', book_id: 40, status: 'borrowed', condition_note: null },
        ],
        books: [
            { id: 10, title: 'Tôi Thấy Hoa Vàng Trên Cỏ Xanh', total_copies: 5, available_copies: 2, location: 'Kệ A1' },
            { id: 20, title: 'Mắt Biếc', total_copies: 3, available_copies: 0, location: 'Kệ B2' },
            { id: 30, title: 'Dế Mèn Phiêu Lưu Ký', total_copies: 4, available_copies: 4, location: 'Kệ C1' },
            { id: 40, title: 'Lập Trình Hướng Đối Tượng', total_copies: 2, available_copies: 0, location: 'Kệ D1' },
        ],
        users: [
            { id: 99, full_name: 'Thủ Thư Kiểm Kê', role: 'librarian', email: 'librarian@lib.vn', card_number: 'LIB-ST-099' },
            { id: 1, full_name: 'Độc Giả Thử Nghiệm', role: 'reader', email: 'reader@test.vn', card_number: 'LIB-RD-001', status: 'active', suspended_until: null },
        ],
        borrowRecords: [
            // Sách 1: Đã khai báo pending_audit
            {
                id: 101,
                user_id: 1,
                book_copy_id: 1,
                borrow_date: '2026-10-01',
                due_date: '2026-10-15',
                status: 'returned_drop_box',
                is_drop_box: 1,
                drop_box_at: '2026-10-14T20:00:00Z',
                drop_box_status: 'pending_audit',
                drop_box_audit_note: 'Độc giả trả ngoài giờ',
                drop_box_proof_image: '["proof_1.jpg"]',
            },
            // Sách 2: Chưa khai báo, đang mượn trực tiếp (Unannounced)
            {
                id: 102,
                user_id: 1,
                book_copy_id: 2,
                borrow_date: '2026-10-05',
                due_date: '2026-10-19',
                status: 'borrowing',
                is_drop_box: 0,
                drop_box_at: null,
                drop_box_status: 'none',
                drop_box_audit_note: null,
                drop_box_proof_image: null,
            },
            // Sách 4: Có 2 phiếu mượn mở đồng thời (Conflict data)
            {
                id: 104,
                user_id: 1,
                book_copy_id: 4,
                borrow_date: '2026-10-01',
                due_date: '2026-10-15',
                status: 'borrowing',
                is_drop_box: 0,
                drop_box_at: null,
                drop_box_status: 'none',
            },
            {
                id: 105,
                user_id: 1,
                book_copy_id: 4,
                borrow_date: '2026-10-02',
                due_date: '2026-10-16',
                status: 'borrowing',
                is_drop_box: 0,
                drop_box_at: null,
                drop_box_status: 'none',
            },
        ],
        fines: [],
        activityLogs: [],
        reservationsSynced: false,
        rollbackCalled: false,
        commitCalled: false,
        releaseCalled: false,
        failOnStep: null,
    };
}

// Custom mock connection for Stage 2
function createMockConnection() {
    return {
        beginTransaction: async () => {},
        commit: async () => {
            mockDbState.commitCalled = true;
        },
        rollback: async () => {
            mockDbState.rollbackCalled = true;
        },
        release: () => {
            mockDbState.releaseCalled = true;
        },
        execute: async (sql, params = []) => {
            const sqlUpper = sql.toUpperCase();

            if (mockDbState.failOnStep && sqlUpper.includes(mockDbState.failOnStep.toUpperCase())) {
                throw new Error(`Simulated database failure on: ${mockDbState.failOnStep}`);
            }

            // SELECT borrow_records FOR UPDATE
            if (sqlUpper.includes('FROM BORROW_RECORDS BR') && sqlUpper.includes('FOR UPDATE')) {
                const recId = params[0];
                const rec = mockDbState.borrowRecords.find(r => r.id === recId);
                if (!rec) return [[]];
                const copy = mockDbState.copies.find(c => c.id === rec.book_copy_id);
                const book = mockDbState.books.find(b => b.id === copy.book_id);
                const user = mockDbState.users.find(u => u.id === rec.user_id);
                return [[{
                    ...rec,
                    copy_id: copy.id,
                    qr_code: copy.qr_code,
                    book_id: book.id,
                    copy_status: copy.status,
                    book_title: book.title,
                    cover_image: null,
                    location: book.location,
                    reader_id: user.id,
                    reader_name: user.full_name,
                    reader_email: user.email,
                    reader_card: user.card_number,
                }]];
            }

            // UPDATE borrow_records
            if (sqlUpper.includes('UPDATE BORROW_RECORDS')) {
                const recId = params[params.length - 1];
                const rec = mockDbState.borrowRecords.find(r => r.id === recId);
                if (rec) {
                    if (sqlUpper.includes("STATUS = 'RETURNED'")) rec.status = 'returned';
                    if (sqlUpper.includes("STATUS = 'BORROWING'")) rec.status = 'borrowing';
                    if (sqlUpper.includes("DROP_BOX_STATUS = 'VERIFIED_INTACT'")) rec.drop_box_status = 'verified_intact';
                    if (sqlUpper.includes("DROP_BOX_STATUS = 'DAMAGED'")) rec.drop_box_status = 'damaged';
                    if (sqlUpper.includes("DROP_BOX_STATUS = 'MISSING'")) rec.drop_box_status = 'missing';
                }
                return [{ affectedRows: 1 }];
            }

            // UPDATE book_copies
            if (sqlUpper.includes('UPDATE BOOK_COPIES')) {
                const copyId = params[params.length - 1];
                const copy = mockDbState.copies.find(c => c.id === copyId);
                if (copy) {
                    if (sqlUpper.includes('STATUS = "AVAILABLE"') || sqlUpper.includes("STATUS = 'AVAILABLE'")) copy.status = 'available';
                    if (params[0] === 'damaged') copy.status = 'damaged';
                }
                return [{ affectedRows: 1 }];
            }

            // UPDATE books available_copies
            if (sqlUpper.includes('UPDATE BOOKS SET AVAILABLE_COPIES')) {
                const bookId = params[0];
                const book = mockDbState.books.find(b => b.id === bookId);
                if (book) {
                    book.available_copies = Math.min(book.total_copies, book.available_copies + 1);
                }
                return [{ affectedRows: 1 }];
            }

            // Users query
            if (sqlUpper.includes('FROM USERS WHERE ID = ?')) {
                const user = mockDbState.users.find(u => u.id === params[0]) || mockDbState.users[0];
                return [[user]];
            }

            // Fines / pass queries
            if (sqlUpper.includes('FROM FINES')) return [[]];
            if (sqlUpper.includes('FROM EXIT_PASSES')) return [[]];
            if (sqlUpper.includes('FROM SYSTEM_CONFIGS')) return [[{ key_name: 'max_books_per_user', value: '5' }]];
            if (sqlUpper.includes('INSERT INTO ACTIVITY_LOGS')) return [{ insertId: 1 }];
            if (sqlUpper.includes('INSERT INTO NOTIFICATIONS')) return [{ insertId: 1 }];
            if (sqlUpper.includes('INSERT INTO RETURN_SLIPS')) return [{ insertId: 1 }];
            if (sqlUpper.includes('INSERT INTO FINES')) return [{ insertId: 1 }];

            return [[]];
        },
    };
}

require.cache[dbModulePath] = {
    id: dbModulePath,
    filename: dbModulePath,
    loaded: true,
    exports: {
        execute: async (sql, params = []) => {
            const sqlUpper = sql.toUpperCase();

            // 1. SELECT book_copies JOIN books
            if (sqlUpper.includes('FROM BOOK_COPIES BC') && sqlUpper.includes('JOIN BOOKS B')) {
                const qr = params[0];
                const copy = mockDbState.copies.find(c => c.qr_code === qr);
                if (!copy) return [[]];
                const book = mockDbState.books.find(b => b.id === copy.book_id);
                return [[{
                    copy_id: copy.id,
                    qr_code: copy.qr_code,
                    book_id: book.id,
                    copy_status: copy.status,
                    condition_note: copy.condition_note,
                    book_title: book.title,
                    cover_image: null,
                    author: 'Tác giả',
                    isbn: '1234567890',
                    book_location: book.location,
                }]];
            }

            // 2. Active borrow records query for a copy
            if (sqlUpper.includes('FROM BORROW_RECORDS BR') && sqlUpper.includes('JOIN USERS U')) {
                const copyId = params[0];
                const matches = mockDbState.borrowRecords.filter(
                    r => r.book_copy_id === copyId && ['borrowing', 'overdue', 'returned_drop_box'].includes(r.status)
                );
                return [matches.map(r => {
                    const user = mockDbState.users.find(u => u.id === r.user_id);
                    return {
                        record_id: r.id,
                        borrow_date: r.borrow_date,
                        due_date: r.due_date,
                        borrow_status: r.status,
                        drop_box_at: r.drop_box_at,
                        drop_box_status: r.drop_box_status,
                        drop_box_audit_note: r.drop_box_audit_note,
                        drop_box_proof_image: r.drop_box_proof_image,
                        is_drop_box: r.is_drop_box,
                        reader_id: user.id,
                        reader_name: user.full_name,
                        card_number: user.card_number,
                        reader_phone: '0901234567',
                        reader_email: user.email,
                    };
                })];
            }

            if (sqlUpper.includes('FROM USERS WHERE ID = ?')) {
                const user = mockDbState.users.find(u => u.id === params[0]) || mockDbState.users[0];
                return [[user]];
            }

            return [[]];
        },
        getConnection: async () => createMockConnection(),
    },
};

// Mock reservationController
const resvPath = require.resolve('../controllers/reservationController');
require.cache[resvPath] = {
    id: resvPath,
    filename: resvPath,
    loaded: true,
    exports: {
        syncWaitingReservationsWithStock: async () => {
            mockDbState.reservationsSynced = true;
        },
    },
};

const borrowController = require('../controllers/borrowController');

// Test Case 1: Quét bản sao có khai báo pending_audit
test('TC 1: Quét bản sao có khai báo pending_audit -> Nhận diện DECLARED_PENDING_AUDIT', async () => {
    resetMockDb();
    let resData = null;
    const req = { body: { qrCode: 'BC-TEST-01' } };
    const res = {
        status: (code) => ({
            json: (payload) => { resData = payload; return payload; },
        }),
    };

    await borrowController.scanDropBoxItem(req, res);
    assert.equal(resData.success, true);
    assert.equal(resData.scanType, 'DECLARED_PENDING_AUDIT');
    assert.equal(resData.data.recordId, 101);
    assert.equal(resData.data.isDeclared, true);
});

// Test Case 2: Quét bản sao chưa khai báo nhưng có đúng 1 phiếu mượn mở
test('TC 2: Quét bản sao chưa khai báo nhưng có đúng 1 phiếu mượn mở -> Nhận diện UNANNOUNCED_DROP', async () => {
    resetMockDb();
    let resData = null;
    const req = { body: { qrCode: 'BC-TEST-02' } };
    const res = {
        status: (code) => ({
            json: (payload) => { resData = payload; return payload; },
        }),
    };

    await borrowController.scanDropBoxItem(req, res);
    assert.equal(resData.success, true);
    assert.equal(resData.scanType, 'UNANNOUNCED_DROP');
    assert.equal(resData.data.recordId, 102);
    assert.equal(resData.data.isDeclared, false);
});

// Test Case 3: Quét QR không tồn tại trong thư viện
test('TC 3: Quét QR không tồn tại -> Nhận diện UNKNOWN_ITEM (Lost & Found)', async () => {
    resetMockDb();
    let resData = null;
    const req = { body: { qrCode: 'UNKNOWN-STRANGER-QR-999' } };
    const res = {
        status: (code) => ({
            json: (payload) => { resData = payload; return payload; },
        }),
    };

    await borrowController.scanDropBoxItem(req, res);
    assert.equal(resData.success, true);
    assert.equal(resData.scanType, 'UNKNOWN_ITEM');
    assert.equal(resData.data.isLibraryCopy, false);
});

// Test Case 4: Quét QR thuộc thư viện nhưng không có phiếu mượn mở
test('TC 4: Quét QR thuộc thư viện nhưng không có phiếu mượn mở -> Nhận diện NO_ACTIVE_LOAN', async () => {
    resetMockDb();
    let resData = null;
    const req = { body: { qrCode: 'BC-TEST-AVAILABLE' } };
    const res = {
        status: (code) => ({
            json: (payload) => { resData = payload; return payload; },
        }),
    };

    await borrowController.scanDropBoxItem(req, res);
    assert.equal(resData.success, true);
    assert.equal(resData.scanType, 'NO_ACTIVE_LOAN');
    assert.equal(resData.data.isLibraryCopy, true);
});

// Test Case 5: Quét bản sao có nhiều bản ghi mượn mở mâu thuẫn
test('TC 5: Quét bản sao có nhiều bản ghi mượn mở -> Báo CONFLICT_DATA', async () => {
    resetMockDb();
    let resData = null;
    const req = { body: { qrCode: 'BC-TEST-CONFLICT' } };
    const res = {
        status: (code) => ({
            json: (payload) => { resData = payload; return payload; },
        }),
    };

    await borrowController.scanDropBoxItem(req, res);
    assert.equal(resData.success, false);
    assert.equal(resData.scanType, 'CONFLICT_DATA');
});

// Test Case 6: Tiếp nhận nguyên vẹn và giải phóng hạn ngạch
test('TC 6: Tiếp nhận nguyên vẹn (verify_intact) -> Cập nhật returned, copy available, giải phóng hạn ngạch', async () => {
    resetMockDb();
    let resData = null;
    let statusCode = 200;
    const req = {
        user: { id: 99 },
        body: { recordId: 101, action: 'verify_intact', auditNote: 'Sách nguyên vẹn đạt chuẩn' },
    };
    const res = {
        status: (code) => {
            statusCode = code;
            return {
                json: (payload) => { resData = payload; return payload; },
            };
        },
    };

    await borrowController.auditDropBoxItem(req, res);
    assert.equal(statusCode, 200);
    assert.equal(resData.success, true);
    assert.equal(mockDbState.borrowRecords.find(r => r.id === 101).status, 'returned');
    assert.equal(mockDbState.copies.find(c => c.id === 1).status, 'available');
    assert.equal(mockDbState.books.find(b => b.id === 10).available_copies, 3);
    assert.equal(mockDbState.commitCalled, true);
    assert.equal(mockDbState.releaseCalled, true);
});

// Test Case 7: Tiếp nhận hư hỏng và giải phóng hạn ngạch
test('TC 7: Tiếp nhận hư hỏng (report_damaged) -> Cập nhật returned, copy damaged, giải phóng hạn ngạch', async () => {
    resetMockDb();
    let resData = null;
    let statusCode = 200;
    const req = {
        user: { id: 99 },
        body: { recordId: 102, action: 'report_damaged', severity: 'moderate', auditNote: 'Rách trang 15' },
    };
    const res = {
        status: (code) => {
            statusCode = code;
            return {
                json: (payload) => { resData = payload; return payload; },
            };
        },
    };

    await borrowController.auditDropBoxItem(req, res);
    assert.equal(statusCode, 200);
    assert.equal(resData.success, true);
    // Thu hồi vật lý -> status là returned (giải phóng hạn ngạch)
    assert.equal(mockDbState.borrowRecords.find(r => r.id === 102).status, 'returned');
    // Bản sao chuyển sang damaged
    assert.equal(mockDbState.copies.find(c => c.id === 2).status, 'damaged');
    // available_copies của sách không được tăng
    assert.equal(mockDbState.books.find(b => b.id === 20).available_copies, 0);
});

// Test Case 8: Quét lặp không tạo giao dịch trùng (Idempotent scan)
test('TC 8: Quét lặp lại nhiều lần không tạo bản ghi mới và không làm sai lệch DB', async () => {
    resetMockDb();
    const req = { body: { qrCode: 'BC-TEST-01' } };
    let firstRes = null;
    let secondRes = null;
    const res1 = { status: () => ({ json: (p) => { firstRes = p; } }) };
    const res2 = { status: () => ({ json: (p) => { secondRes = p; } }) };

    await borrowController.scanDropBoxItem(req, res1);
    await borrowController.scanDropBoxItem(req, res2);

    assert.equal(firstRes.data.recordId, secondRes.data.recordId);
    assert.equal(mockDbState.borrowRecords.length, 4, 'Số lượng bản ghi phiếu mượn không thay đổi sau khi quét lặp');
});

// Test Case 9: Hai thủ thư đồng thời xử lý cùng một bản sao (Double Audit Guard)
test('TC 9: Hai thủ thư cùng xử lý một bản sao -> Lần thứ 2 bị chặn 409 Conflict', async () => {
    resetMockDb();
    // Giả lập phiếu 101 đã được hoàn tất bởi thủ thư 1 trước đó
    mockDbState.borrowRecords.find(r => r.id === 101).status = 'returned';

    let resData = null;
    let statusCode = 200;
    const req = {
        user: { id: 99 },
        body: { recordId: 101, action: 'verify_intact' },
    };
    const res = {
        status: (code) => {
            statusCode = code;
            return { json: (payload) => { resData = payload; return payload; } };
        },
    };

    await borrowController.auditDropBoxItem(req, res);
    assert.equal(statusCode, 409, 'Phải trả về mã lỗi 409 Conflict');
    assert.match(resData.message, /đã được.*kiểm kê hoàn tất/);
    assert.equal(mockDbState.rollbackCalled, true);
});

// Test Case 10: Đồng bộ Reservation khi sách nguyên vẹn được tiếp nhận
test('TC 10: Tiếp nhận nguyên vẹn -> Kích hoạt syncWaitingReservationsWithStock()', async () => {
    resetMockDb();
    mockDbState.reservationsSynced = false;
    const req = {
        user: { id: 99 },
        body: { recordId: 101, action: 'verify_intact' },
    };
    const res = { status: () => ({ json: () => {} }) };

    await borrowController.auditDropBoxItem(req, res);
    assert.equal(mockDbState.reservationsSynced, true, 'Reservation queue phải được kích hoạt đồng bộ khi sách nguyên vẹn');
});

// Test Case 11: Không phân bổ Reservation cho sách hư hỏng
test('TC 11: Tiếp nhận hư hỏng -> KHÔNG phân bổ sách vào hàng đợi Reservation', async () => {
    resetMockDb();
    mockDbState.reservationsSynced = false;
    const req = {
        user: { id: 99 },
        body: { recordId: 102, action: 'report_damaged', severity: 'moderate' },
    };
    const res = { status: () => ({ json: () => {} }) };

    await borrowController.auditDropBoxItem(req, res);
    assert.equal(mockDbState.reservationsSynced, false, 'Sách hư hỏng tuyệt đối không được đưa vào Reservation queue');
});

// Test Case 12: Rollback khi một bước cập nhật transaction thất bại
test('TC 12: Rollback khi cập nhật gặp sự cố lỗi cơ sở dữ liệu giữa chừng', async () => {
    resetMockDb();
    mockDbState.failOnStep = 'UPDATE BOOKS SET AVAILABLE_COPIES';

    let statusCode = 200;
    let resData = null;
    const req = {
        user: { id: 99 },
        body: { recordId: 101, action: 'verify_intact' },
    };
    const res = {
        status: (code) => {
            statusCode = code;
            return { json: (payload) => { resData = payload; return payload; } };
        },
    };

    await borrowController.auditDropBoxItem(req, res);
    assert.equal(statusCode, 500);
    assert.equal(mockDbState.rollbackCalled, true, 'Rollback phải được gọi đầy đủ khi transaction gặp lỗi');
    assert.equal(mockDbState.releaseCalled, true, 'Connection phải được giải phóng khi rollback');
});

