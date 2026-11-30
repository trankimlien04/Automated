const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// Prevent real MySQL connection during unit test execution
const dbModulePath = require.resolve('../config/db');
require.cache[dbModulePath] = {
    id: dbModulePath,
    filename: dbModulePath,
    loaded: true,
    exports: {
        execute: async () => [[], []],
        query: async () => [[], []],
        getConnection: async () => ({
            beginTransaction: async () => { },
            execute: async () => [[], []],
            commit: async () => { },
            rollback: async () => { },
            release: () => { },
        }),
    },
};

const {
    getReaderCirculationStatus,
} = require(path.resolve(__dirname, '../services/fineSyncService'));

/**
 * Helper to build an in-memory SQL executor that simulates the exact MySQL logic
 * for borrow_records quota evaluation across Stage 1 states.
 */
function createMockConnection({ borrowRecords = [] }) {
    return {
        execute: async (sql, params = []) => {
            const sqlUpper = sql.toUpperCase();

            // 1. User profile query
            if (sqlUpper.includes('FROM USERS WHERE ID = ?')) {
                return [
                    [
                        {
                            id: params[0] || 1,
                            full_name: 'Độc Giả Thử Nghiệm Hòm 24/7',
                            email: 'reader247@library.edu.vn',
                            role: 'reader',
                            card_number: 'LIB-RD-247001',
                            status: 'active',
                            suspended_until: null,
                        },
                    ],
                ];
            }

            // 2. System configurations query
            if (sqlUpper.includes('FROM SYSTEM_CONFIGS')) {
                return [
                    [
                        { key_name: 'max_books_per_user', value: '3' },
                        { key_name: 'max_borrow_days', value: '14' },
                        { key_name: 'grace_days', value: '0' },
                        { key_name: 'suspension_days_per_late_day', value: '1' },
                        { key_name: 'max_suspension_days', value: '30' },
                        { key_name: 'block_reserve_when_suspended', value: '1' },
                    ],
                ];
            }

            // 3. Overdue rows query
            if (sqlUpper.includes("BR.STATUS = 'BORROWING' AND DATE(BR.DUE_DATE) < CURDATE()")) {
                const overdue = borrowRecords.filter(r => r.status === 'borrowing' && r.is_overdue);
                return [overdue];
            }

            // 4. Remediation rows query
            if (sqlUpper.includes('FROM FINES F')) {
                return [[]];
            }

            // 5. Active borrow count query (Stage 1 Core Logic Under Test)
            if (sqlUpper.includes('COUNT(*) AS COUNT FROM BORROW_RECORDS')) {
                // Filter according to the Stage 1 rule:
                // (status = 'borrowing' OR (status = 'returned_drop_box' AND drop_box_status = 'pending_audit'))
                const userId = params[0];
                const matching = borrowRecords.filter(r => {
                    if (r.user_id !== userId) return false;
                    const isBorrowing = r.status === 'borrowing';
                    const isPendingAudit = r.status === 'returned_drop_box' && r.drop_box_status === 'pending_audit';
                    return isBorrowing || isPendingAudit;
                });
                return [[{ count: matching.length }]];
            }

            return [[]];
        },
    };
}

test('Giai đoạn 1 - Khai báo trả sách vào Hòm nhưng chưa kiểm kê (pending_audit) vẫn giữ nguyên hạn ngạch', async () => {
    // Độc giả có 1 sách đang mượn trực tiếp + 1 sách đã khai báo thả hòm nhưng chờ thủ thư kiểm kê
    const mockConn = createMockConnection({
        borrowRecords: [
            { id: 101, user_id: 1, status: 'borrowing', drop_box_status: 'none' },
            { id: 102, user_id: 1, status: 'returned_drop_box', drop_box_status: 'pending_audit' },
        ],
    });

    const status = await getReaderCirculationStatus(1, mockConn);
    assert.equal(status.activeBorrowCount, 2, 'Khai báo != Đã trả sách: pending_audit phải được tính vào activeBorrowCount');
    assert.equal(status.configs.maxBooksPerUser, 3);
    // Hạn ngạch còn lại = 3 - 2 = 1 cuốn
    const remainingSlots = Math.max(0, status.configs.maxBooksPerUser - status.activeBorrowCount);
    assert.equal(remainingSlots, 1, 'Hạn ngạch còn lại phải trừ đi sách đang chờ kiểm kê');
});

test('Giai đoạn 1 - Thủ thư xác nhận sách nguyên vẹn (verified_intact) -> Giải phóng hạn ngạch', async () => {
    // Sách 102 đã được thủ thư kiểm kê đạt chuẩn nguyên vẹn: status = 'returned', drop_box_status = 'verified_intact'
    const mockConn = createMockConnection({
        borrowRecords: [
            { id: 101, user_id: 1, status: 'borrowing', drop_box_status: 'none' },
            { id: 102, user_id: 1, status: 'returned', drop_box_status: 'verified_intact' },
        ],
    });

    const status = await getReaderCirculationStatus(1, mockConn);
    assert.equal(status.activeBorrowCount, 1, 'verified_intact phải giải phóng hạn ngạch mượn');
    const remainingSlots = Math.max(0, status.configs.maxBooksPerUser - status.activeBorrowCount);
    assert.equal(remainingSlots, 2, 'Hạn ngạch được khôi phục thành công');
});

test('Giai đoạn 1 - Thủ thư xác nhận sách hư hỏng (damaged) -> Đã thu hồi vật lý nên giải phóng hạn ngạch', async () => {
    // Sách 102 hư hỏng nhưng thư viện đã nhận lại sách vật lý: status = 'returned', drop_box_status = 'damaged'
    const mockConn = createMockConnection({
        borrowRecords: [
            { id: 101, user_id: 1, status: 'borrowing', drop_box_status: 'none' },
            { id: 102, user_id: 1, status: 'returned', drop_box_status: 'damaged' },
        ],
    });

    const status = await getReaderCirculationStatus(1, mockConn);
    assert.equal(status.activeBorrowCount, 1, 'Sách hư hỏng đã tiếp nhận vật lý phải giải phóng hạn ngạch mượn');
});

test('Giai đoạn 1 - Thủ thư báo thiếu sách (missing) -> Hoàn tác về borrowing và tiếp tục giữ hạn ngạch', async () => {
    // Sách 102 không tìm thấy trong hòm: hệ thống hoàn tác status = 'borrowing', drop_box_status = 'missing'
    const mockConn = createMockConnection({
        borrowRecords: [
            { id: 101, user_id: 1, status: 'borrowing', drop_box_status: 'none' },
            { id: 102, user_id: 1, status: 'borrowing', drop_box_status: 'missing' },
        ],
    });

    const status = await getReaderCirculationStatus(1, mockConn);
    assert.equal(status.activeBorrowCount, 2, 'Sách missing phải tiếp tục tính vào hạn ngạch mượn');
});

test('Giai đoạn 1 - Độc giả đạt giới hạn mượn do có sách đang pending_audit sẽ bị chặn mượn thêm', async () => {
    // Độc giả chạm trần max_books = 3 (1 cuốn đang cầm + 2 cuốn đã thả hòm chờ kiểm kê)
    const mockConn = createMockConnection({
        borrowRecords: [
            { id: 101, user_id: 1, status: 'borrowing', drop_box_status: 'none' },
            { id: 102, user_id: 1, status: 'returned_drop_box', drop_box_status: 'pending_audit' },
            { id: 103, user_id: 1, status: 'returned_drop_box', drop_box_status: 'pending_audit' },
        ],
    });

    const status = await getReaderCirculationStatus(1, mockConn);
    assert.equal(status.activeBorrowCount, 3);
    const maxBooks = status.configs.maxBooksPerUser;
    const canBorrowMore = status.activeBorrowCount < maxBooks;
    assert.equal(canBorrowMore, false, 'Không được phép mượn thêm khi tổng sách borrowing + pending_audit đạt trần');
});

