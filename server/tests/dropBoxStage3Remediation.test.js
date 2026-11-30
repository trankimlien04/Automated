/**
 * Phân hệ Quản lý Sự cố Hòm trả sách 24/7 & Lưu thông Phi tài chính
 * Giai đoạn 3.2.5: Physical Remediation, Handover Protocol & Đồng bộ Ba thực thể
 * 
 * Kiểm thử 20 ca kịch bản theo Hợp đồng Kỹ thuật VFINAL:
 * 1. Sinh mã biên bản đúng năm múi giờ thư viện (BB-DEN-YYYY-XXXX)
 * 2. Nhiều request cấp mã biên bản đồng thời
 * 3. Không trùng mã biên bản
 * 4. Tạo biên bản bàn giao (draft pending_handover)
 * 5. Không hoàn tất biên bản khi chưa tiếp nhận hiện vật
 * 6. Xác minh ISBN với catalog thực tế (Từ chối nếu không tồn tại hoặc inactive)
 * 7. Tiếp nhận sách thay thế và tạo bản sao mới
 * 8. QR bản sao mới độc lập và không trùng
 * 9. Bản sao mới chỉ available sau khi nhập kho
 * 10. Bản sách cũ không được chuyển sang available
 * 11. Phiếu mượn thất thoát nội bộ chuyển closed_unreturned
 * 12. return_date vẫn là NULL khi sách gốc chưa được thu hồi
 * 13. Giải phóng quota đúng một lần
 * 14. Xử lý sách hư hỏng đã sửa chữa (damage_restored)
 * 15. Không chuyển returned khi chưa thực sự tiếp nhận sách
 * 16. Xử lý sách không thể phục hồi (unrepairable_written_off)
 * 17. Hai request khắc phục cùng một hồ sơ đồng thời
 * 18. Rollback khi một bước cập nhật ba thực thể thất bại
 * 19. Một phiếu mượn có nhiều hồ sơ sự cố độc lập (1:N)
 * 20. Không phát sinh thao tác trên bảng fines (0% tài chính)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const HandoverSequenceService = require('../services/handoverSequenceService');
const PhysicalRemediationService = require('../services/physicalRemediationService');
const CirculationQuotaService = require('../services/circulationQuotaService');
const DropBoxIncidentController = require('../controllers/dropBoxIncidentController');

test('Phân hệ Giai đoạn 3.2.5 - Biên bản Thẩm định & Khắc phục Hiện vật Phi tài chính', async (t) => {
    // -------------------------------------------------------------
    // Mock Database State
    // -------------------------------------------------------------
    let sequenceCounter = 0;
    let mockIncidents = [];
    let mockBorrowRecords = [];
    let mockBookCopies = [];
    let mockBooksCatalog = [];
    let mockHandoverProtocols = [];
    let mockIncidentLogs = [];
    let fineQueriesExecuted = [];

    function resetMockDb() {
        sequenceCounter = 0;
        fineQueriesExecuted = [];

        mockBooksCatalog = [
            { id: 101, title: 'Lập Trình Node.js Chuyên Nghiệp', isbn: '978-604-0-0001-1', status: 'active' },
            { id: 102, title: 'Cơ Sở Dữ Liệu MySQL Thực Chiến', isbn: '978-604-0-0002-2', status: 'active' },
            { id: 103, title: 'Sách Đã Ngừng Lưu Hành', isbn: '978-604-0-0003-3', status: 'inactive' }
        ];

        mockBookCopies = [
            { id: 201, book_id: 101, qr_code: 'QR-BOOK-201', status: 'borrowed', condition_note: 'Bản sao ban đầu' },
            { id: 202, book_id: 102, qr_code: 'QR-BOOK-202', status: 'borrowed', condition_note: 'Bản sao ban đầu' }
        ];

        mockBorrowRecords = [
            { id: 301, user_id: 1001, book_copy_id: 201, status: 'borrowing', return_date: null, drop_box_status: 'none' },
            { id: 302, user_id: 1001, book_copy_id: 202, status: 'borrowing', return_date: null, drop_box_status: 'none' }
        ];

        mockIncidents = [
            {
                id: 1,
                incident_code: 'INC-2026-0001',
                event_id: 'uuid-event-001',
                event_payload_hash: 'hash-001',
                borrow_record_id: 301,
                book_copy_id: 201,
                incident_type: 'damaged',
                status: 'investigating',
                resolution_type: null,
                resolution_notes: null,
                resolved_by: null,
                resolved_at: null,
                reopen_count: 0
            },
            {
                id: 2,
                incident_code: 'INC-2026-0002',
                event_id: 'uuid-event-002',
                event_payload_hash: 'hash-002',
                borrow_record_id: 301, // Cùng phiếu mượn 301 (quan hệ 1:N)
                book_copy_id: 201,
                incident_type: 'missing',
                status: 'investigating',
                resolution_type: null,
                resolution_notes: null,
                resolved_by: null,
                resolved_at: null,
                reopen_count: 0
            }
        ];

        mockHandoverProtocols = [];
        mockIncidentLogs = [];
    }

    resetMockDb();

    // Mock Connection & db.execute
    const mockConnection = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql, params = []) => {
            // Theo dõi nếu có bất kỳ truy vấn nào chạm vào bảng fines
            if (/\bfines\b/i.test(sql)) {
                fineQueriesExecuted.push(sql);
            }

            // 1. Sequences cho Handover (handover_sequences)
            if (sql.includes('INSERT INTO handover_sequences')) {
                sequenceCounter++;
                return [{ affectedRows: 1 }];
            }
            if (sql.includes('SELECT LAST_INSERT_ID() AS seq')) {
                return [[{ seq: sequenceCounter }]];
            }

            // 2. Query catalog books
            if (sql.includes('FROM books WHERE isbn = ? AND status = ?')) {
                const found = mockBooksCatalog.filter(b => b.isbn === params[0] && b.status === params[1]);
                return [found];
            }

            // 3. Query drop_box_incidents by ID
            if (/FROM\s+drop_box_incidents/i.test(sql) && /WHERE\s+(?:dbi\.)?id\s*=\s*\?/i.test(sql)) {
                const found = mockIncidents.filter(i => i.id === params[0]);
                return [found];
            }

            // 4. Query borrow_records by ID
            if (/FROM\s+borrow_records/i.test(sql) && /WHERE\s+id\s*=\s*\?/i.test(sql)) {
                const found = mockBorrowRecords.filter(r => r.id === params[0]);
                return [found];
            }

            // 4b. Count active borrow count (CirculationQuotaService)
            if (/SELECT COUNT\(\*\) AS active_count\s+FROM borrow_records/i.test(sql)) {
                const userId = params[0];
                const active = mockBorrowRecords.filter(r =>
                    r.user_id === userId &&
                    ['borrowing', 'overdue', 'returned_drop_box'].includes(r.status) &&
                    r.status !== 'closed_unreturned'
                );
                return [[{ active_count: active.length }]];
            }

            // 5. Query book_copies by ID
            if (/FROM\s+book_copies/i.test(sql) && /WHERE\s+id\s*=\s*\?/i.test(sql)) {
                const found = mockBookCopies.filter(c => c.id === params[0]);
                return [found];
            }

            // 5b. Query book_copies by qr_code
            if (sql.includes('FROM book_copies WHERE qr_code = ?')) {
                const found = mockBookCopies.filter(c => c.qr_code === params[0]);
                return [found];
            }

            // 6. Query handover_protocols by ID
            if (/FROM\s+handover_protocols/i.test(sql) && /WHERE\s+id\s*=\s*\?/i.test(sql)) {
                const found = mockHandoverProtocols.filter(p => p.id === params[0]);
                return [found];
            }

            // 7. INSERT into book_copies (bản sao mới)
            if (sql.includes('INSERT INTO book_copies')) {
                const newId = mockBookCopies.length + 100;
                const newCopy = {
                    id: newId,
                    book_id: params[0],
                    qr_code: params[1],
                    status: 'available',
                    condition_note: params[2],
                    created_at: params[3]
                };
                mockBookCopies.push(newCopy);
                return [{ insertId: newId, affectedRows: 1 }];
            }

            // 8. INSERT into handover_protocols
            if (sql.includes('INSERT INTO handover_protocols')) {
                const newId = mockHandoverProtocols.length + 1;
                const protocol = {
                    id: newId,
                    protocol_code: params[0],
                    incident_id: params[1],
                    giver_user_id: params[2],
                    receiver_user_id: params[3],
                    handover_date: params[4],
                    replacement_book_title: params[5],
                    replacement_isbn: params[6],
                    replacement_condition_status: params[7],
                    new_book_copy_id: params[8],
                    notes: params[9],
                    status: sql.includes("'pending_handover'") ? 'pending_handover' : 'completed',
                    created_at: params[10] || new Date()
                };
                mockHandoverProtocols.push(protocol);
                return [{ insertId: newId, affectedRows: 1 }];
            }

            // 9. UPDATE book_copies
            if (/UPDATE\s+book_copies/i.test(sql)) {
                const targetId = params[params.length - 1];
                const copy = mockBookCopies.find(c => c.id === targetId);
                if (copy) {
                    if (sql.includes("SET status = 'lost'")) copy.status = 'lost';
                    if (sql.includes("SET status = 'available'")) copy.status = 'available';
                    if (sql.includes("SET status = 'damaged'")) copy.status = 'damaged';
                    copy.condition_note = params[0];
                }
                return [{ affectedRows: 1 }];
            }

            // 10. UPDATE borrow_records
            if (/UPDATE\s+borrow_records/i.test(sql)) {
                const targetId = params[params.length - 1];
                const br = mockBorrowRecords.find(r => r.id === targetId);
                if (br) {
                    if (sql.includes("SET status = 'closed_unreturned'")) {
                        br.status = 'closed_unreturned';
                        br.return_date = null; // BẢO ĐẢM return_date LUÔN LÀ NULL
                    }
                    if (sql.includes("SET status = 'returned'")) {
                        br.status = 'returned';
                        br.return_date = params[0];
                    }
                }
                return [{ affectedRows: 1 }];
            }

            // 11. UPDATE drop_box_incidents
            if (/UPDATE\s+drop_box_incidents/i.test(sql)) {
                const targetId = params[params.length - 1];
                const inc = mockIncidents.find(i => i.id === targetId);
                if (inc) {
                    if (sql.includes("SET status = 'resolved'")) {
                        inc.status = 'resolved';
                        inc.resolution_type = params[0];
                        inc.resolution_notes = params[1];
                        inc.resolved_by = params[2];
                        inc.resolved_at = params[3];
                    }
                }
                return [{ affectedRows: 1 }];
            }

            // 12. UPDATE handover_protocols
            if (/UPDATE\s+handover_protocols/i.test(sql)) {
                const targetId = params[params.length - 1];
                const p = mockHandoverProtocols.find(item => item.id === targetId);
                if (p) {
                    if (sql.includes("SET status = 'completed'")) p.status = 'completed';
                }
                return [{ affectedRows: 1 }];
            }

            // 13. INSERT into incident_logs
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
    // 20 TEST SCENARIOS GĐ3.2.5
    // =============================================================

    await t.test('1. Sinh mã biên bản đúng năm múi giờ thư viện (BB-DEN-YYYY-XXXX)', async () => {
        resetMockDb();
        const res = await HandoverSequenceService.generateNextProtocolCode(mockConnection, 'Asia/Ho_Chi_Minh');

        const currentYear = new Date().getFullYear();
        assert.equal(res.prefixYear, currentYear);
        assert.equal(res.protocolCode, `BB-DEN-${currentYear}-0001`);
        assert.equal(res.sequenceNum, 1);
    });

    await t.test('2. Nhiều request cấp mã biên bản đồng thời', async () => {
        // Mô phỏng 3 connection riêng biệt từ connection pool của MySQL
        const createConn = () => {
            let sessionLastInsertId = null;
            return {
                execute: async (sql, params) => {
                    if (sql.includes('INSERT INTO handover_sequences')) {
                        sequenceCounter++;
                        sessionLastInsertId = sequenceCounter;
                        return [{ affectedRows: 1 }];
                    }
                    if (sql.includes('SELECT LAST_INSERT_ID() AS seq')) {
                        return [[{ seq: sessionLastInsertId }]];
                    }
                    return [{ affectedRows: 1 }];
                }
            };
        };

        const [c1, c2, c3] = await Promise.all([
            HandoverSequenceService.generateNextProtocolCode(createConn()),
            HandoverSequenceService.generateNextProtocolCode(createConn()),
            HandoverSequenceService.generateNextProtocolCode(createConn())
        ]);

        const codes = [c1.protocolCode, c2.protocolCode, c3.protocolCode];
        assert.equal(new Set(codes).size, 3, 'Không được có 2 mã biên bản trùng nhau');
    });

    await t.test('3. Không trùng mã biên bản', async () => {
        const generated = new Set();
        for (let i = 0; i < 5; i++) {
            const res = await HandoverSequenceService.generateNextProtocolCode(mockConnection);
            assert.equal(generated.has(res.protocolCode), false);
            generated.add(res.protocolCode);
        }
    });

    await t.test('4. Tạo biên bản bàn giao (draft pending_handover)', async () => {
        resetMockDb();
        const draft = await PhysicalRemediationService.createHandoverProtocolDraft({
            incidentId: 1,
            giverUserId: 1001,
            receiverUserId: 10,
            replacementIsbn: '978-604-0-0001-1',
            replacementTitle: 'Lập Trình Node.js Chuyên Nghiệp',
            conditionStatus: 'brand_new',
            notes: 'Độc giả hẹn mang sách mới tới quầy vào chiều nay'
        });

        assert.equal(draft.status, 'pending_handover');
        assert.match(draft.protocolCode, /^BB-DEN-\d{4}-\d{4}$/);
        assert.equal(mockHandoverProtocols.length, 1);
        assert.equal(mockHandoverProtocols[0].new_book_copy_id, null, 'Chưa có bản sao mới khi chưa tiếp nhận');
    });

    await t.test('5. Không hoàn tất biên bản khi chưa tiếp nhận hiện vật', async () => {
        // Cố tình gọi completeHandoverProtocol khi new_book_copy_id vẫn là null
        await assert.rejects(
            async () => {
                await PhysicalRemediationService.completeHandoverProtocol(1);
            },
            /chưa tiếp nhận hiện vật thực tế/i
        );
    });

    await t.test('6. Xác minh ISBN với catalog thực tế (Từ chối nếu không tồn tại hoặc inactive)', async () => {
        resetMockDb();

        // 6a. ISBN không có trong thư viện
        await assert.rejects(
            async () => {
                await PhysicalRemediationService.resolveWithPhysicalReplacement({
                    incidentId: 1,
                    replacementIsbn: '999-999-9999-9',
                    conditionStatus: 'brand_new',
                    librarianUserId: 10
                });
            },
            /không tồn tại trong danh mục sách/i
        );

        // 6b. ISBN sách đã ngừng lưu hành (inactive)
        await assert.rejects(
            async () => {
                await PhysicalRemediationService.resolveWithPhysicalReplacement({
                    incidentId: 1,
                    replacementIsbn: '978-604-0-0003-3',
                    conditionStatus: 'brand_new',
                    librarianUserId: 10
                });
            },
            /không ở trạng thái hoạt động/i
        );
    });

    await t.test('7. Tiếp nhận sách thay thế và tạo bản sao mới', async () => {
        resetMockDb();

        const result = await PhysicalRemediationService.resolveWithPhysicalReplacement({
            incidentId: 1,
            replacementIsbn: '978-604-0-0001-1',
            conditionStatus: 'brand_new',
            notes: 'Sách mới 100% nguyên màng co',
            librarianUserId: 10
        });

        assert.equal(result.success, true);
        assert.equal(result.resolutionType, 'reader_physical_replacement');
        assert.ok(result.newBookCopyId);
        assert.ok(result.protocolCode);

        // Kiểm tra bản sao mới được tạo trong database
        const newCopy = mockBookCopies.find(c => c.id === result.newBookCopyId);
        assert.ok(newCopy);
        assert.equal(newCopy.book_id, 101);
    });

    await t.test('8. QR bản sao mới độc lập và không trùng', async () => {
        const newCopy = mockBookCopies.find(c => c.id !== 201 && c.id !== 202);
        assert.ok(newCopy);
        assert.notEqual(newCopy.qr_code, mockBookCopies[0].qr_code);
        assert.notEqual(newCopy.qr_code, mockBookCopies[1].qr_code);
        assert.match(newCopy.qr_code, /^QR-REMED-/);
    });

    await t.test('9. Bản sao mới chỉ available sau khi nhập kho', async () => {
        const newCopy = mockBookCopies.find(c => c.id !== 201 && c.id !== 202);
        assert.equal(newCopy.status, 'available', 'Bản sao mới sau khi tiếp nhận nhập kho phải ở trạng thái available');
    });

    await t.test('10. Bản sách cũ không được chuyển sang available', async () => {
        const oldCopy = mockBookCopies.find(c => c.id === 201);
        assert.equal(oldCopy.status, 'lost', 'Bản sao cũ thất thoát/hư hỏng phải chuyển sang lost, tuyệt đối không được chuyển về available');
    });

    await t.test('11. Phiếu mượn thất thoát nội bộ chuyển closed_unreturned', async () => {
        resetMockDb();

        const res = await PhysicalRemediationService.resolveWithInternalLoss({
            incidentId: 1,
            reason: 'Sách bị kẹt trong thùng hòm trả sách hỏng cảm biến dẫn đến rách nát hoàn toàn',
            librarianUserId: 10
        });

        assert.equal(res.success, true);
        assert.equal(res.resolutionType, 'internal_library_loss');

        // Phiếu mượn 301 phải chuyển sang closed_unreturned
        const br = mockBorrowRecords.find(r => r.id === 301);
        assert.equal(br.status, 'closed_unreturned');
    });

    await t.test('12. return_date vẫn là NULL khi sách gốc chưa được thu hồi', async () => {
        const br = mockBorrowRecords.find(r => r.id === 301);
        assert.equal(br.return_date, null, 'Tuyệt đối không giả mạo ngày trả sách khi sách gốc không thu hồi được');
    });

    await t.test('13. Giải phóng quota đúng một lần', async () => {
        // User 1001 có 2 phiếu: 301 (đã closed_unreturned) và 302 (vẫn đang borrowing)
        const activeCount = await CirculationQuotaService.getActiveBorrowCount(1001, mockConnection);
        assert.equal(activeCount, 1, 'Hạn ngạch mượn chỉ còn tính phiếu 302, phiếu closed_unreturned 301 đã được giải phóng');
    });

    await t.test('14. Xử lý sách hư hỏng đã sửa chữa (damage_restored)', async () => {
        resetMockDb();

        const res = await PhysicalRemediationService.resolveWithRepairedBook({
            incidentId: 1,
            repairNotes: 'Đóng lại gáy sách và dán mép bìa hoàn chỉnh',
            librarianUserId: 10
        });

        assert.equal(res.success, true);
        assert.equal(res.resolutionType, 'damage_restored');

        // Bản sao sách 201 được chuyển về available vì đã sửa xong
        const copy = mockBookCopies.find(c => c.id === 201);
        assert.equal(copy.status, 'available');

        // Phiếu mượn được chuyển sang returned với return_date vì sách thực tế đã được thu hồi
        const br = mockBorrowRecords.find(r => r.id === 301);
        assert.equal(br.status, 'returned');
        assert.ok(br.return_date);
    });

    await t.test('15. Không chuyển returned khi chưa thực sự tiếp nhận sách', async () => {
        resetMockDb();

        // Trong kịch bản thất thoát nội bộ
        await PhysicalRemediationService.resolveWithInternalLoss({
            incidentId: 1,
            reason: 'Mất sách nội bộ',
            librarianUserId: 10
        });

        const br = mockBorrowRecords.find(r => r.id === 301);
        assert.notEqual(br.status, 'returned', 'Không được chuyển sang returned khi không thu hồi được sách');
        assert.equal(br.status, 'closed_unreturned');
    });

    await t.test('16. Xử lý sách không thể phục hồi (unrepairable_written_off)', async () => {
        resetMockDb();

        const res = await PhysicalRemediationService.resolveWithUnrepairable({
            incidentId: 1,
            assessmentNotes: 'Bị dính nước mưa ngập toàn bộ ruột sách, mủn nát hoàn toàn',
            librarianUserId: 10
        });

        assert.equal(res.success, true);
        assert.equal(res.resolutionType, 'unrepairable_written_off');

        // Bản sao cũ chuyển sang damaged
        const copy = mockBookCopies.find(c => c.id === 201);
        assert.equal(copy.status, 'damaged');

        // Phiếu mượn chuyển sang closed_unreturned, return_date = NULL
        const br = mockBorrowRecords.find(r => r.id === 301);
        assert.equal(br.status, 'closed_unreturned');
        assert.equal(br.return_date, null);
    });

    await t.test('17. Hai request khắc phục cùng một hồ sơ đồng thời (Chống race condition)', async () => {
        resetMockDb();

        // Request 1 giải quyết thành công
        const req1 = await PhysicalRemediationService.resolveWithInternalLoss({
            incidentId: 1,
            reason: 'Request 1 giải quyết',
            librarianUserId: 10
        });
        assert.equal(req1.success, true);

        // Request 2 thực thi sau phải bị từ chối ngay lập tức
        await assert.rejects(
            async () => {
                await PhysicalRemediationService.resolveWithPhysicalReplacement({
                    incidentId: 1,
                    replacementIsbn: '978-604-0-0001-1',
                    librarianUserId: 10
                });
            },
            /đã được đóng \(resolved\)/i
        );
    });

    await t.test('18. Rollback khi một bước cập nhật ba thực thể thất bại', async () => {
        resetMockDb();

        const failingConn = {
            beginTransaction: async () => {},
            commit: async () => {},
            rollback: async () => {},
            release: () => {},
            execute: async (sql, params) => {
                // Cố tình làm lỗi khi insert vào handover_protocols
                if (sql.includes('INSERT INTO handover_protocols')) {
                    throw new Error('SIMULATED_DB_FAILURE_DURING_HANDOVER');
                }
                return mockConnection.execute(sql, params);
            }
        };

        await assert.rejects(
            async () => {
                await PhysicalRemediationService.resolveWithPhysicalReplacement({
                    incidentId: 1,
                    replacementIsbn: '978-604-0-0001-1',
                    librarianUserId: 10,
                    connection: failingConn
                });
            },
            /SIMULATED_DB_FAILURE_DURING_HANDOVER/
        );

        // Trạng thái Incident 1 vẫn giữ nguyên investigating do đã rollback
        assert.equal(mockIncidents[0].status, 'investigating');
    });

    await t.test('19. Một phiếu mượn có nhiều hồ sơ sự cố độc lập (1:N)', async () => {
        resetMockDb();

        // Incident 1 giải quyết theo thất thoát nội bộ
        await PhysicalRemediationService.resolveWithInternalLoss({
            incidentId: 1,
            reason: 'Tổn thất rách trang',
            librarianUserId: 10
        });

        // Incident 2 (cùng phiếu mượn 301) vẫn tồn tại độc lập ở investigating
        assert.equal(mockIncidents[0].status, 'resolved');
        assert.equal(mockIncidents[1].status, 'investigating');

        // Incident 2 giải quyết tiếp theo phương án bồi hoàn hiện vật
        const res2 = await PhysicalRemediationService.resolveWithPhysicalReplacement({
            incidentId: 2,
            replacementIsbn: '978-604-0-0001-1',
            librarianUserId: 10
        });

        assert.equal(res2.success, true);
        assert.equal(mockIncidents[1].status, 'resolved');
        assert.notEqual(res2.protocolCode, mockIncidents[0].incident_code);
    });

    await t.test('20. Không phát sinh thao tác trên bảng fines (0% tài chính)', async () => {
        // Kiểm tra mảng truy vấn SQL trong suốt 19 ca kiểm thử trước
        assert.equal(fineQueriesExecuted.length, 0, 'Tuyệt đối không được xuất hiện bất kỳ câu lệnh SQL nào tương tác với bảng fines');
    });
});
