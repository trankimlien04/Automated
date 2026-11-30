const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// Prevent fineSyncService from opening a real MySQL connection during unit tests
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
    calculateOverdue,
    getDisciplineConfigs,
    applyLateReturnSuspension,
    getReaderCirculationStatus,
} = require(path.resolve(__dirname, '../services/fineSyncService'));

test('calculateOverdue normalizes midnight boundaries and avoids negative counts', () => {
    const due = new Date('2026-10-10T23:59:00');
    const sameDayEarly = new Date('2026-10-10T01:00:00');
    const fiveDaysLater = new Date('2026-10-15T08:30:00');

    assert.equal(calculateOverdue(due, sameDayEarly).overdueDays, 0);
    assert.equal(calculateOverdue(due, fiveDaysLater).overdueDays, 5);
});

test('getDisciplineConfigs parses regulation rows and boolean flags with safe defaults', async () => {
    const mockConn = {
        execute: async () => [
            [
                { key_name: 'max_books_per_user', value: '7' },
                { key_name: 'max_borrow_days', value: '21' },
                { key_name: 'grace_days', value: '2' },
                { key_name: 'suspension_days_per_late_day', value: '2' },
                { key_name: 'max_suspension_days', value: '10' },
                { key_name: 'block_reserve_when_suspended', value: '0' },
            ],
        ],
    };

    const cfg = await getDisciplineConfigs(mockConn);
    assert.deepEqual(cfg, {
        maxBooksPerUser: 7,
        maxBorrowDays: 21,
        graceDays: 2,
        suspensionDaysPerLateDay: 2,
        maxSuspensionDays: 10,
        blockReserveWhenSuspended: false,
    });
});

test('applyLateReturnSuspension skips suspension within grace days and caps penalty at maxSuspensionDays', async () => {
    const configRows = [
        { key_name: 'grace_days', value: '2' },
        { key_name: 'suspension_days_per_late_day', value: '3' },
        { key_name: 'max_suspension_days', value: '10' },
    ];

    const callsDuringGrace = [];
    const graceConn = {
        execute: async (sql, params) => {
            callsDuringGrace.push({ sql, params });
            return [configRows];
        },
    };
    const withinGrace = await applyLateReturnSuspension(
        graceConn,
        42,
        new Date('2026-10-10T00:00:00'),
        new Date('2026-10-12T00:00:00')
    );
    assert.equal(withinGrace.overdueDays, 2);
    assert.equal(withinGrace.effectiveLateDays, 0);
    assert.equal(withinGrace.suspendedDaysAdded, 0);
    assert.equal(callsDuringGrace.length, 1);

    const queries = [];
    const lateConn = {
        execute: async (sql, params) => {
            queries.push({ sql, params });
            if (sql.includes('FROM system_configs')) return [configRows];
            if (sql.includes('UPDATE users')) return [{ affectedRows: 1 }];
            if (sql.includes('SELECT suspended_until')) {
                return [[{ suspended_until: '2026-10-30T00:00:00.000Z' }]];
            }
            return [[]];
        },
    };
    // 8 days overdue - 2 grace days = 6 effective days; 6 * 3 = 18 days -> capped at 10 days
    const penalized = await applyLateReturnSuspension(
        lateConn,
        42,
        new Date('2026-10-10T00:00:00'),
        new Date('2026-10-18T00:00:00')
    );
    assert.equal(penalized.overdueDays, 8);
    assert.equal(penalized.effectiveLateDays, 6);
    assert.equal(penalized.suspendedDaysAdded, 10);
    assert.equal(penalized.suspendedUntil, '2026-10-30T00:00:00.000Z');
    assert.deepEqual(queries[1].params, [10, 10, 42]);
});

test('getReaderCirculationStatus isolates independent lock causes and only unlocks when zero causes remain', async () => {
    const futureSuspension = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();

    function createStatusConn({
        userStatus = 'active',
        suspendedUntil = null,
        overdueRows = [],
        remediationRows = [],
        blockReserve = '1',
    }) {
        return {
            execute: async (sql) => {
                if (sql.includes('FROM users WHERE id')) {
                    return [
                        [
                            {
                                id: 3,
                                full_name: 'Độc Giả Test',
                                email: 'reader@library.com',
                                role: 'reader',
                                card_number: 'LIB-RD-000003',
                                status: userStatus,
                                suspended_until: suspendedUntil,
                            },
                        ],
                    ];
                }
                if (sql.includes('FROM system_configs')) {
                    return [[{ key_name: 'block_reserve_when_suspended', value: blockReserve }]];
                }
                if (sql.includes("DATE(br.due_date) < CURDATE()")) {
                    return [overdueRows];
                }
                if (sql.includes('FROM fines f')) {
                    return [remediationRows];
                }
                if (sql.includes('COUNT(*) as count FROM borrow_records')) {
                    return [[{ count: overdueRows.length }]];
                }
                return [[]];
            },
        };
    }

    // All three discipline causes stacked simultaneously
    const stacked = await getReaderCirculationStatus(
        3,
        createStatusConn({
            suspendedUntil: futureSuspension,
            overdueRows: [{ borrow_record_id: 1, title: 'Mắt Biếc', overdue_days: 4 }],
            remediationRows: [{ id: 9, violation_type: 'damaged', remediation_status: 'pending_remediation' }],
        })
    );
    assert.equal(stacked.eligibleToBorrow, false);
    assert.equal(stacked.eligibleToReserve, false);
    assert.equal(stacked.primaryStatus, 'OVERDUE');
    assert.deepEqual(stacked.restrictions, ['OVERDUE', 'SUSPENDED', 'PENDING_REMEDIATION']);

    // Overdue resolved, but suspension + pending remediation remain -> STILL locked
    const partial = await getReaderCirculationStatus(
        3,
        createStatusConn({
            suspendedUntil: futureSuspension,
            overdueRows: [],
            remediationRows: [{ id: 9, violation_type: 'damaged', remediation_status: 'pending_remediation' }],
        })
    );
    assert.equal(partial.eligibleToBorrow, false);
    assert.equal(partial.primaryStatus, 'PENDING_REMEDIATION');
    assert.deepEqual(partial.restrictions, ['SUSPENDED', 'PENDING_REMEDIATION']);

    // Only suspended with block_reserve_when_suspended = 0 -> borrow blocked, reserve allowed
    const suspendedReserveAllowed = await getReaderCirculationStatus(
        3,
        createStatusConn({
            suspendedUntil: futureSuspension,
            blockReserve: '0',
        })
    );
    assert.equal(suspendedReserveAllowed.eligibleToBorrow, false);
    assert.equal(suspendedReserveAllowed.eligibleToReserve, true);
    assert.equal(suspendedReserveAllowed.primaryStatus, 'SUSPENDED');

    // All restrictions cleared -> ELIGIBLE
    const clean = await getReaderCirculationStatus(3, createStatusConn({}));
    assert.equal(clean.eligibleToBorrow, true);
    assert.equal(clean.eligibleToReserve, true);
    assert.equal(clean.primaryStatus, 'ELIGIBLE');
    assert.deepEqual(clean.restrictions, []);
});

test('Case 1: Độc giả trả sách quá hạn và không còn vi phạm khác -> tự động khôi phục quyền mượn', async () => {
    const conn = {
        execute: async (sql) => {
            if (sql.includes('FROM users WHERE id')) {
                return [[{ id: 10, full_name: 'Độc giả 1', email: 'd1@test.com', role: 'reader', status: 'active', suspended_until: null }]];
            }
            if (sql.includes('FROM system_configs')) {
                return [[{ key_name: 'block_reserve_when_suspended', value: '1' }]];
            }
            if (sql.includes("DATE(br.due_date) < CURDATE()")) {
                return [[]]; // Đã trả hết sách quá hạn
            }
            if (sql.includes('FROM fines f')) {
                return [[]]; // Không còn biên bản hư hỏng
            }
            if (sql.includes('COUNT(*) as count FROM borrow_records')) {
                return [[{ count: 0 }]];
            }
            return [[]];
        }
    };

    const status = await getReaderCirculationStatus(10, conn);
    assert.equal(status.eligibleToBorrow, true, 'Quyền mượn phải được tự động khôi phục khi không còn vi phạm');
    assert.equal(status.eligibleToReserve, true);
    assert.equal(status.primaryStatus, 'ELIGIBLE');
    assert.deepEqual(status.restrictions, []);
});

test('Case 2: Độc giả trả sách nhưng còn biên bản hư hỏng chưa xử lý -> vẫn bị khóa PENDING_REMEDIATION', async () => {
    const conn = {
        execute: async (sql) => {
            if (sql.includes('FROM users WHERE id')) {
                return [[{ id: 11, full_name: 'Độc giả 2', email: 'd2@test.com', role: 'reader', status: 'active', suspended_until: null }]];
            }
            if (sql.includes('FROM system_configs')) {
                return [[{ key_name: 'block_reserve_when_suspended', value: '1' }]];
            }
            if (sql.includes("DATE(br.due_date) < CURDATE()")) {
                return [[]]; // Đã trả hết sách quá hạn
            }
            if (sql.includes('FROM fines f')) {
                // Còn 1 biên bản hư hỏng chưa khắc phục
                return [[{ id: 50, violation_type: 'damaged', remediation_status: 'pending_remediation', reason: 'Rách bìa sách' }]];
            }
            if (sql.includes('COUNT(*) as count FROM borrow_records')) {
                return [[{ count: 0 }]];
            }
            return [[]];
        }
    };

    const status = await getReaderCirculationStatus(11, conn);
    assert.equal(status.eligibleToBorrow, false, 'Không được phép mượn khi còn biên bản hư hỏng chưa giải quyết');
    assert.equal(status.primaryStatus, 'PENDING_REMEDIATION');
    assert.deepEqual(status.restrictions, ['PENDING_REMEDIATION']);
});

test('Case 3: Hết thời hạn tạm ngưng nhưng còn điều kiện hạn chế khác (giữ sách quá hạn) -> vẫn bị khóa OVERDUE', async () => {
    const pastSuspension = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const conn = {
        execute: async (sql) => {
            if (sql.includes('FROM users WHERE id')) {
                return [[{ id: 12, full_name: 'Độc giả 3', email: 'd3@test.com', role: 'reader', status: 'active', suspended_until: pastSuspension }]];
            }
            if (sql.includes('FROM system_configs')) {
                return [[{ key_name: 'block_reserve_when_suspended', value: '1' }]];
            }
            if (sql.includes("DATE(br.due_date) < CURDATE()")) {
                return [[{ borrow_record_id: 101, title: 'Lập trình Node.js', overdue_days: 2 }]]; // Vẫn giữ sách trễ
            }
            if (sql.includes('FROM fines f')) {
                return [[]];
            }
            if (sql.includes('COUNT(*) as count FROM borrow_records')) {
                return [[{ count: 1 }]];
            }
            return [[]];
        }
    };

    const status = await getReaderCirculationStatus(12, conn);
    assert.equal(status.isSuspended, false, 'Thời hạn đình chỉ trong quá khứ phải tự hết hiệu lực');
    assert.equal(status.isOverdue, true, 'Sách quá hạn vẫn đang bị giữ');
    assert.equal(status.eligibleToBorrow, false);
    assert.equal(status.primaryStatus, 'OVERDUE');
    assert.deepEqual(status.restrictions, ['OVERDUE']);
});

test('Case 4 & 6: Người có quyền mở khóa sớm thành công với lý do, lưu audit log, bảo toàn 100% lịch sử vi phạm', async () => {
    const fineController = require(path.resolve(__dirname, '../controllers/fineController'));
    const futureSuspension = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();

    const executedSqls = [];
    const mockConnection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, params) => {
            executedSqls.push({ sql, params });
            if (sql.includes('SELECT id, full_name, email, card_number, role, status, suspended_until FROM users WHERE id = ? FOR UPDATE')) {
                return [[{ id: 25, full_name: 'Độc giả Vi Phạm', card_number: 'LIB-RD-000025', role: 'reader', status: 'active', suspended_until: futureSuspension }]];
            }
            if (sql.includes('FROM users WHERE id')) {
                return [[{ id: 25, full_name: 'Độc giả Vi Phạm', card_number: 'LIB-RD-000025', role: 'reader', status: 'active', suspended_until: null }]];
            }
            if (sql.includes('FROM system_configs')) {
                return [[{ key_name: 'block_reserve_when_suspended', value: '1' }]];
            }
            if (sql.includes("DATE(br.due_date) < CURDATE()")) {
                return [[]]; // Không giữ sách quá hạn
            }
            if (sql.includes('FROM fines f')) {
                return [[]]; // Không còn biên bản hư hỏng
            }
            if (sql.includes('COUNT(*) as count FROM borrow_records')) {
                return [[{ count: 0 }]];
            }
            return [{ affectedRows: 1, insertId: 999 }];
        }
    };

    const db = require('../config/db');
    const origGetConnection = db.getConnection;
    db.getConnection = async () => mockConnection;

    let resStatus = 0;
    let resJson = null;
    const req = {
        params: { id: '25' },
        body: { reason: 'Đã hoàn thành lao động công ích và nộp đơn giải trình được BGD duyệt' },
        user: { id: 2, role: 'librarian', fullName: 'Thủ thư Trưởng' }
    };
    const res = {
        status: (s) => {
            resStatus = s;
            return {
                json: (j) => { resJson = j; }
            };
        }
    };

    try {
        await fineController.earlyUnlockReader(req, res);

        assert.equal(resStatus, 200);
        assert.ok(resJson?.message.includes('thành công'));

        // Kiểm tra lệnh UPDATE users SET suspended_until = NULL
        const userUpdateQuery = executedSqls.find(q => q.sql.includes('UPDATE users SET suspended_until = NULL WHERE id = ?'));
        assert.ok(userUpdateQuery, 'Phải cập nhật suspended_until = NULL');
        assert.equal(userUpdateQuery.params[0], 25);

        // Kiểm tra ghi nhật ký kiểm toán activity_logs với hành động EARLY_UNLOCK_SUSPENSION
        const auditLogQuery = executedSqls.find(q => q.sql.includes('INSERT INTO activity_logs'));
        assert.ok(auditLogQuery, 'Bắt buộc ghi nhận activity_logs khi mở khóa sớm');
        assert.equal(auditLogQuery.params[0], 2, 'Lưu user_id của cán bộ thực hiện');
        assert.equal(auditLogQuery.params[1], 'EARLY_UNLOCK_SUSPENSION');
        assert.equal(auditLogQuery.params[3], 25, 'target_id là ID độc giả');
        assert.ok(auditLogQuery.params[4].includes('Đã hoàn thành lao động công ích'), 'Nội dung audit log phải chứa lý do');

        // Kiểm tra Case 6: Bảo toàn lịch sử vi phạm - KHÔNG CÓ lệnh DELETE xóa dữ liệu bảng fines hay borrow_records
        const fineDeleteQuery = executedSqls.find(q => q.sql.toUpperCase().includes('DELETE FROM FINES') && !q.sql.includes('f.remediation_status'));
        assert.equal(fineDeleteQuery, undefined, 'Không được xóa lịch sử vi phạm trong bảng fines khi mở khóa sớm');
        const borrowDeleteQuery = executedSqls.find(q => q.sql.toUpperCase().includes('DELETE FROM BORROW_RECORDS'));
        assert.equal(borrowDeleteQuery, undefined, 'Không được xóa dữ liệu lịch sử mượn trả trong borrow_records');
    } finally {
        db.getConnection = origGetConnection;
    }
});

test('Case 5: Người không có quyền (Reader) hoặc vi phạm nghĩa vụ bắt buộc bị từ chối mở khóa', async () => {
    const fineController = require(path.resolve(__dirname, '../controllers/fineController'));
    const { requireRole } = require('../middlewares/authMiddleware');

    // 5.1. Phân quyền RBAC: Reader bị chặn 403 Forbidden
    const earlyUnlockGuard = requireRole(['admin', 'librarian', 'owner']);
    let guardStatus = 0;
    let guardJson = null;
    const fakeReaderReq = { user: { id: 9, role: 'reader' } };
    const fakeRes = {
        status: (s) => {
            guardStatus = s;
            return { json: (j) => { guardJson = j; } };
        }
    };
    let nextCalled = false;
    earlyUnlockGuard(fakeReaderReq, fakeRes, () => { nextCalled = true; });

    assert.equal(nextCalled, false, 'Reader không được phép vượt qua middleware phân quyền');
    assert.equal(guardStatus, 403, 'Phải trả về 403 Forbidden cho Reader');
    assert.ok(guardJson?.message.includes('không có quyền'));

    // Cán bộ hợp lệ (librarian, admin, owner) được phép qua middleware
    let librarianPassed = false;
    earlyUnlockGuard({ user: { id: 1, role: 'librarian' } }, fakeRes, () => { librarianPassed = true; });
    assert.equal(librarianPassed, true);

    let ownerPassed = false;
    earlyUnlockGuard({ user: { id: 2, role: 'owner' } }, fakeRes, () => { ownerPassed = true; });
    assert.equal(ownerPassed, true);

    // 5.2. Thiếu lý do mở khóa sớm -> 400
    let statusMissingReason = 0;
    let jsonMissingReason = null;
    await fineController.earlyUnlockReader(
        {
            params: { id: '30' },
            body: { reason: '   ' }, // Rỗng
            user: { id: 2, role: 'librarian' }
        },
        {
            status: (s) => {
                statusMissingReason = s;
                return { json: (j) => { jsonMissingReason = j; } };
            }
        }
    );
    assert.equal(statusMissingReason, 400);
    assert.ok(jsonMissingReason?.message.includes('lý do'));

    // 5.3. Độc giả vẫn còn sách quá hạn chưa hoàn trả -> từ chối với 400
    const futureSuspension = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const mockConnectionWithOverdue = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql) => {
            if (sql.includes('SELECT id, full_name, email, card_number, role, status, suspended_until FROM users WHERE id = ? FOR UPDATE')) {
                return [[{ id: 31, full_name: 'Độc giả Quá Hạn', card_number: 'LIB-RD-000031', role: 'reader', status: 'active', suspended_until: futureSuspension }]];
            }
            if (sql.includes('FROM users WHERE id')) {
                return [[{ id: 31, full_name: 'Độc giả Quá Hạn', card_number: 'LIB-RD-000031', role: 'reader', status: 'active', suspended_until: futureSuspension }]];
            }
            if (sql.includes('FROM system_configs')) {
                return [[{ key_name: 'block_reserve_when_suspended', value: '1' }]];
            }
            if (sql.includes("DATE(br.due_date) < CURDATE()")) {
                return [[{ borrow_record_id: 202, title: 'Sách Quá Hạn', overdue_days: 5 }]]; // Vẫn đang giữ sách quá hạn
            }
            if (sql.includes('FROM fines f')) {
                return [[]];
            }
            if (sql.includes('COUNT(*) as count FROM borrow_records')) {
                return [[{ count: 1 }]];
            }
            return [{ affectedRows: 1 }];
        }
    };

    const db = require('../config/db');
    const origGetConnection = db.getConnection;
    db.getConnection = async () => mockConnectionWithOverdue;

    try {
        let statusWithOverdue = 0;
        let jsonWithOverdue = null;
        await fineController.earlyUnlockReader(
            {
                params: { id: '31' },
                body: { reason: 'Xin mở khóa mượn trước khi trả sách' },
                user: { id: 2, role: 'librarian' }
            },
            {
                status: (s) => {
                    statusWithOverdue = s;
                    return { json: (j) => { jsonWithOverdue = j; } };
                }
            }
        );
        assert.equal(statusWithOverdue, 400);
        assert.ok(jsonWithOverdue?.message.includes('quá hạn chưa hoàn trả'));
    } finally {
        db.getConnection = origGetConnection;
    }
});

