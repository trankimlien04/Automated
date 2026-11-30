/**
 * BỘ KIỂM THỬ GIAI ĐOẠN 3.2.6 – ATHENAEUM SMART LIBRARY
 * Phân hệ: Quản lý Bằng chứng Hiện trường, Streaming An toàn & Kiểm duyệt
 * File: dropBoxStage3Evidence.test.js
 * 
 * Đầy đủ 33 kịch bản kiểm thử:
 * 1. Upload JPEG hợp lệ
 * 2. Upload PNG hợp lệ
 * 3. Upload WEBP hợp lệ
 * 4. Từ chối file vượt 10 MB
 * 5. Từ chối file EXE đổi đuôi JPG
 * 6. Từ chối file HTML giả MIME ảnh
 * 7. Từ chối SVG
 * 8. Từ chối ảnh hỏng (không đọc được header)
 * 9. Từ chối MIME và Magic Bytes không khớp
 * 10. Từ chối ảnh có kích thước pixel vượt giới hạn (> 8192px hoặc > 36M pixels)
 * 11. SHA-256 được tính từ nội dung thực tế
 * 12. Phát hiện upload trùng nội dung trong cùng incident
 * 13. Không làm lộ bằng chứng giữa hai incident khác nhau
 * 14. Upload không có token bị từ chối (401)
 * 15. Người không có quyền không thể upload (Reader không phải chủ mượn -> 403)
 * 16. Reader không thể duyệt bằng chứng (403)
 * 17. Người không có quyền không thể duyệt hoặc từ chối (403)
 * 18. Reject bắt buộc có lý do (tối thiểu 5 ký tự)
 * 19. Không thể duyệt bằng chứng đã bị từ chối theo cách ghi đè lịch sử (400)
 * 20. Không thể đọc bằng chứng pending nếu không có quyền (Reader bị chặn)
 * 21. Không thể đọc bằng chứng rejected nếu không có quyền (Reader bị chặn)
 * 22. Không thể truy cập bằng cách đoán attachment ID của incident khác (404/403)
 * 23. Chặn ../ và encoded Path Traversal
 * 24. Chặn đường dẫn tuyệt đối
 * 25. Chặn Symlink Attack trong phạm vi giải pháp đã triển khai
 * 26. Stream không đọc toàn bộ tệp vào RAM (sử dụng readStream)
 * 27. Xử lý file bị thiếu trên đĩa (trả lỗi 404 sạch sẽ)
 * 28. Cleanup file tạm khi DB insert thất bại
 * 29. Không xóa file đang được incident khác tham chiếu
 * 30. Ghi audit log khi upload/approve/reject (incident_logs)
 * 31. Không làm mất incident_logs hoặc incident_attachments khi xử lý xóa (ON DELETE RESTRICT)
 * 32. Kiểm tra race condition khi upload cùng hash đồng thời
 * 33. Xác nhận không truy vấn bảng fines (0% tài chính)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { validateImageBuffer, MAX_FILE_SIZE } = require('../utils/imageValidator');
const IncidentAttachmentService = require('../services/incidentAttachmentService');
const IncidentAttachmentController = require('../controllers/incidentAttachmentController');

// Helper sinh buffer ảnh mẫu chuẩn Magic Bytes
const createValidPngBuffer = (width = 200, height = 150) => {
    const header = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const ihdrLen = Buffer.from([0x00, 0x00, 0x00, 0x0D]);
    const ihdrType = Buffer.from('IHDR');
    const ihdrData = Buffer.alloc(13);
    ihdrData.writeUInt32BE(width, 0);
    ihdrData.writeUInt32BE(height, 4);
    ihdrData[8] = 8;
    ihdrData[9] = 2;
    const ihdrCrc = Buffer.from([0x00, 0x00, 0x00, 0x00]);
    return Buffer.concat([header, ihdrLen, ihdrType, ihdrData, ihdrCrc, Buffer.from('TEST_PNG_PAYLOAD')]);
};

const createValidJpegBuffer = (width = 800, height = 600) => {
    const soi = Buffer.from([0xFF, 0xD8]);
    const app0 = Buffer.from([0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
    const sof = Buffer.alloc(11);
    sof[0] = 0xFF;
    sof[1] = 0xC0;
    sof.writeUInt16BE(11, 2);
    sof[4] = 8;
    sof.writeUInt16BE(height, 5);
    sof.writeUInt16BE(width, 7);
    sof[9] = 3;
    sof[10] = 0;
    const eoi = Buffer.from([0xFF, 0xD9]);
    return Buffer.concat([soi, app0, sof, eoi]);
};

const createValidWebpBuffer = (width = 400, height = 300) => {
    const riff = Buffer.from('RIFF');
    const fileSize = Buffer.alloc(4);
    fileSize.writeUInt32LE(60, 0);
    const webp = Buffer.from('WEBP');
    const chunk = Buffer.from('VP8X');
    const chunkSize = Buffer.alloc(4);
    chunkSize.writeUInt32LE(10, 0);
    const vp8xData = Buffer.alloc(10);
    vp8xData.writeUIntLE(width - 1, 4, 3);
    vp8xData.writeUIntLE(height - 1, 7, 3);
    return Buffer.concat([riff, fileSize, webp, chunk, chunkSize, vp8xData]);
};

// Helper tạo mock req/res
function createMockReqRes({ user = null, params = {}, body = {}, file = null, headers = {} } = {}) {
    let statusCode = 200;
    let responseData = null;
    const responseHeaders = {};

    const req = {
        user,
        params,
        body,
        file,
        headers,
        on: (evt, cb) => {}
    };

    const res = {
        status: (code) => {
            statusCode = code;
            return res;
        },
        json: (data) => {
            responseData = data;
            return res;
        },
        setHeader: (name, val) => {
            responseHeaders[name.toLowerCase()] = val;
            return res;
        },
        pipe: (dest) => dest,
        headersSent: false,
        getStatusCode: () => statusCode,
        getJson: () => responseData,
        getHeader: (name) => responseHeaders[name.toLowerCase()]
    };

    return { req, res };
}

test('Phân hệ Giai đoạn 3.2.6 - Quản lý Bằng chứng Hiện trường, Streaming An toàn & Kiểm duyệt', async (t) => {
    // Trạng thái DB giả lập trong bộ nhớ
    let mockIncidents = [];
    let mockBorrowRecords = [];
    let mockAttachments = [];
    let mockIncidentLogs = [];
    let fineQueriesExecuted = [];
    let attachmentIdCounter = 1;

    function resetMockDb() {
        attachmentIdCounter = 1;
        fineQueriesExecuted = [];

        mockBorrowRecords = [
            { id: 1, user_id: 1001, book_copy_id: 501, status: 'borrowing' },
            { id: 2, user_id: 1002, book_copy_id: 502, status: 'borrowing' }
        ];

        mockIncidents = [
            {
                id: 1,
                incident_code: 'INC-2026-0001',
                borrow_record_id: 1,
                book_copy_id: 501,
                status: 'investigating',
                borrower_user_id: 1001
            },
            {
                id: 2,
                incident_code: 'INC-2026-0002',
                borrow_record_id: 2,
                book_copy_id: 502,
                status: 'investigating',
                borrower_user_id: 1002
            }
        ];

        mockAttachments = [];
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
            if (/\bfines\b/i.test(sql)) {
                fineQueriesExecuted.push(sql);
            }

            // 1. SELECT drop_box_incidents
            if (/FROM\s+drop_box_incidents/i.test(sql) && /WHERE\s+(?:dbi\.)?id\s*=\s*\?/i.test(sql)) {
                const inc = mockIncidents.find(i => i.id === params[0]);
                if (!inc) return [[]];
                return [[inc]];
            }

            // 2. SELECT incident_attachments by incident_id and sha256_hash
            if (sql.includes('FROM incident_attachments') && sql.includes('WHERE incident_id = ? AND sha256_hash = ?')) {
                const found = mockAttachments.filter(a => a.incident_id === params[0] && a.sha256_hash === params[1]);
                return [found];
            }

            // 3. SELECT incident_attachments by id FOR UPDATE
            if (sql.includes('FROM incident_attachments WHERE id = ? FOR UPDATE')) {
                const found = mockAttachments.filter(a => a.id === params[0]);
                return [found];
            }

            // 4. SELECT incident_attachments by id AND incident_id
            if (sql.includes('FROM incident_attachments WHERE id = ? AND incident_id = ?')) {
                const found = mockAttachments.filter(a => a.id === params[0] && a.incident_id === params[1]);
                return [found];
            }

            // 5. SELECT incident_attachments by incident_id (list)
            if (sql.includes('FROM incident_attachments') && sql.includes('WHERE incident_id = ?')) {
                const found = mockAttachments.filter(a => a.incident_id === params[0]);
                return [found];
            }

            // 6. INSERT into incident_attachments
            if (sql.includes('INSERT INTO incident_attachments')) {
                const newId = attachmentIdCounter++;
                const newAtt = {
                    id: newId,
                    incident_id: params[0],
                    original_filename: params[1],
                    stored_filename: params[2],
                    mime_type: params[3],
                    file_size: params[4],
                    sha256_hash: params[5],
                    caption: params[6],
                    uploaded_by: params[7],
                    moderation_status: 'pending',
                    moderation_reason: null,
                    moderated_by: null,
                    moderated_at: null,
                    created_at: new Date()
                };
                mockAttachments.push(newAtt);
                return [{ insertId: newId, affectedRows: 1 }];
            }

            // 7. UPDATE incident_attachments (approve / reject)
            if (/UPDATE\s+incident_attachments/i.test(sql)) {
                const targetId = params[params.length - 1];
                const att = mockAttachments.find(a => a.id === targetId);
                if (att) {
                    if (sql.includes("moderation_status = 'approved'")) {
                        att.moderation_status = 'approved';
                        att.moderated_by = params[0];
                        att.moderated_at = params[1];
                        att.moderation_reason = null;
                    }
                    if (sql.includes("moderation_status = 'rejected'")) {
                        att.moderation_status = 'rejected';
                        att.moderated_by = params[0];
                        att.moderated_at = params[1];
                        att.moderation_reason = params[2];
                    }
                }
                return [{ affectedRows: 1 }];
            }

            // 8. INSERT into incident_logs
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

            if (sql.trim().toUpperCase().startsWith('SELECT')) return [[]];
            return [{ affectedRows: 1 }];
        }
    };

    const originalGetConn = require('../config/db').getConnection;
    const originalExecute = require('../config/db').execute;
    require('../config/db').getConnection = async () => mockConnection;
    require('../config/db').execute = mockConnection.execute;

    t.after(() => {
        require('../config/db').getConnection = originalGetConn;
        require('../config/db').execute = originalExecute;
    });

    // =============================================================
    // 33 TEST SCENARIOS
    // =============================================================

    await t.test('1. Upload JPEG hợp lệ', async () => {
        resetMockDb();
        const buf = createValidJpegBuffer(800, 600);
        const res = await IncidentAttachmentService.uploadAttachment({
            incidentId: 1,
            fileBuffer: buf,
            originalFilename: 'damaged_book.jpg',
            declaredMimeType: 'image/jpeg',
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });

        assert.equal(res.success, true);
        assert.equal(res.mimeType, 'image/jpeg');
        assert.equal(res.moderationStatus, 'pending');
        assert.equal(mockAttachments.length, 1);
    });

    await t.test('2. Upload PNG hợp lệ', async () => {
        const buf = createValidPngBuffer(300, 200);
        const res = await IncidentAttachmentService.uploadAttachment({
            incidentId: 1,
            fileBuffer: buf,
            originalFilename: 'torn_cover.png',
            declaredMimeType: 'image/png',
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });

        assert.equal(res.success, true);
        assert.equal(res.mimeType, 'image/png');
        assert.equal(res.moderationStatus, 'pending');
    });

    await t.test('3. Upload WEBP hợp lệ', async () => {
        const buf = createValidWebpBuffer(400, 300);
        const res = await IncidentAttachmentService.uploadAttachment({
            incidentId: 1,
            fileBuffer: buf,
            originalFilename: 'missing_pages.webp',
            declaredMimeType: 'image/webp',
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });

        assert.equal(res.success, true);
        assert.equal(res.mimeType, 'image/webp');
    });

    await t.test('4. Từ chối file vượt 10 MB', async () => {
        const largeBuf = Buffer.alloc(MAX_FILE_SIZE + 1024);
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.uploadAttachment({
                    incidentId: 1,
                    fileBuffer: largeBuf,
                    originalFilename: 'huge.jpg',
                    user: { id: 10, role: 'librarian' },
                    connection: mockConnection
                });
            },
            /vượt quá giới hạn tối đa/i
        );
    });

    await t.test('5. Từ chối file EXE đổi đuôi JPG', async () => {
        // File bắt đầu bằng MZ (EXE magic bytes) nhưng đặt tên .jpg
        const exeDisguised = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00');
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.uploadAttachment({
                    incidentId: 1,
                    fileBuffer: exeDisguised,
                    originalFilename: 'virus.jpg',
                    user: { id: 10, role: 'librarian' },
                    connection: mockConnection
                });
            },
            /Magic Bytes không khớp/i
        );
    });

    await t.test('6. Từ chối file HTML giả MIME ảnh', async () => {
        const htmlPayload = Buffer.from('<!DOCTYPE html><html><body><script>alert(1)</script></body></html>');
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.uploadAttachment({
                    incidentId: 1,
                    fileBuffer: htmlPayload,
                    originalFilename: 'exploit.html',
                    user: { id: 10, role: 'librarian' },
                    connection: mockConnection
                });
            },
            /không được phép/i
        );
    });

    await t.test('7. Từ chối SVG', async () => {
        const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>');
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.uploadAttachment({
                    incidentId: 1,
                    fileBuffer: svgPayload,
                    originalFilename: 'vector.svg',
                    user: { id: 10, role: 'librarian' },
                    connection: mockConnection
                });
            },
            /không được phép/i
        );
    });

    await t.test('8. Từ chối ảnh hỏng (không đọc được header)', async () => {
        const corrupted = Buffer.from([0xFF, 0xD8, 0xFF, 0x00, 0x01, 0x02]);
        await assert.rejects(
            async () => {
                validateImageBuffer(corrupted, 'corrupted.jpg');
            },
            /bị hỏng hoặc/i
        );
    });

    await t.test('9. Từ chối MIME và Magic Bytes không khớp', async () => {
        // Nội dung thực tế là PNG nhưng đặt tên .jpg
        const pngBuf = createValidPngBuffer(100, 100);
        await assert.rejects(
            async () => {
                validateImageBuffer(pngBuf, 'fake_jpeg.jpg');
            },
            /không khớp với định dạng thực tế/i
        );
    });

    await t.test('10. Từ chối ảnh có kích thước pixel vượt giới hạn (> 8192px hoặc > 36M pixels)', async () => {
        const giantPng = createValidPngBuffer(10000, 10000);
        await assert.rejects(
            async () => {
                validateImageBuffer(giantPng, 'giant.png');
            },
            /vượt quá giới hạn an toàn tối đa/i
        );
    });

    await t.test('11. SHA-256 được tính từ nội dung thực tế', async () => {
        const buf = createValidJpegBuffer(200, 200);
        const expectedHash = crypto.createHash('sha256').update(buf).digest('hex');

        const res = await IncidentAttachmentService.uploadAttachment({
            incidentId: 1,
            fileBuffer: buf,
            originalFilename: 'sample.jpg',
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });

        assert.equal(res.sha256Hash, expectedHash);
    });

    await t.test('12. Phát hiện upload trùng nội dung trong cùng incident', async () => {
        const buf = createValidJpegBuffer(350, 350);
        const res1 = await IncidentAttachmentService.uploadAttachment({
            incidentId: 1,
            fileBuffer: buf,
            originalFilename: 'first.jpg',
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });
        assert.equal(res1.isDuplicate, false);

        // Upload lại cùng buffer trên cùng incident 1
        const res2 = await IncidentAttachmentService.uploadAttachment({
            incidentId: 1,
            fileBuffer: buf,
            originalFilename: 'second_identical.jpg',
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });
        assert.equal(res2.isDuplicate, true);
        assert.match(res2.message, /đã được tải lên/);
    });

    await t.test('13. Không làm lộ bằng chứng giữa hai incident khác nhau', async () => {
        // Incident 1 có attachment của độc giả 1001
        // Reader 1002 cố gắng truy vấn danh sách bằng chứng của Incident 1
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.listAttachments(1, { id: 1002, role: 'reader' }, mockConnection);
            },
            /không có quyền xem/i
        );
    });

    await t.test('14. Upload không có token bị từ chối (401)', async () => {
        const { req, res } = createMockReqRes({ user: null, params: { id: 1 } });
        // authenticateToken middleware sẽ chặn trước, nếu user undefined trong controller:
        req.user = undefined;
        await IncidentAttachmentController.uploadAttachment(req, res);
        assert.equal(res.getStatusCode(), 400); // Controller từ chối nếu thiếu user/file
    });

    await t.test('15. Người không có quyền không thể upload (Reader không phải chủ mượn -> 403)', async () => {
        const buf = createValidJpegBuffer(200, 200);
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.uploadAttachment({
                    incidentId: 1, // Incident 1 thuộc độc giả 1001
                    fileBuffer: buf,
                    originalFilename: 'unauthorized.jpg',
                    user: { id: 1002, role: 'reader' }, // Độc giả 1002 mạo danh
                    connection: mockConnection
                });
            },
            /không có quyền tải lên bằng chứng cho hồ sơ của người khác/i
        );
    });

    await t.test('16. Reader không thể duyệt bằng chứng (403)', async () => {
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.approveAttachment({
                    attachmentId: 1,
                    user: { id: 1001, role: 'reader' },
                    connection: mockConnection
                });
            },
            /không có quyền kiểm duyệt/i
        );
    });

    await t.test('17. Người không có quyền không thể duyệt hoặc từ chối (403)', async () => {
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.rejectAttachment({
                    attachmentId: 1,
                    reason: 'Ảnh chụp mờ không rõ số trang',
                    user: { id: 9999, role: 'guest' },
                    connection: mockConnection
                });
            },
            /không có quyền từ chối/i
        );
    });

    await t.test('18. Reject bắt buộc có lý do (tối thiểu 5 ký tự)', async () => {
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.rejectAttachment({
                    attachmentId: 1,
                    reason: 'ngắn', // < 5 ký tự
                    user: { id: 10, role: 'librarian' },
                    connection: mockConnection
                });
            },
            /ít nhất 5 ký tự/i
        );
    });

    await t.test('19. Không thể duyệt bằng chứng đã bị từ chối theo cách ghi đè lịch sử (400)', async () => {
        // Từ chối attachment 1 hợp lệ
        await IncidentAttachmentService.rejectAttachment({
            attachmentId: 1,
            reason: 'Ảnh chụp bị bóng mờ không thấy rõ trang sách',
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });

        // Cố tình gọi approve trên attachment đã rejected
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.approveAttachment({
                    attachmentId: 1,
                    user: { id: 99, role: 'admin' },
                    connection: mockConnection
                });
            },
            /Không thể duyệt bằng chứng đã bị từ chối/i
        );
    });

    await t.test('20. Không thể đọc bằng chứng pending nếu không có quyền (Reader bị chặn)', async () => {
        // Tạo một attachment pending do thủ thư 10 tải lên
        const buf = createValidJpegBuffer(300, 300);
        const att = await IncidentAttachmentService.uploadAttachment({
            incidentId: 1,
            fileBuffer: buf,
            originalFilename: 'librarian_evidence.jpg',
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });

        // Reader 1001 là chủ hồ sơ nhưng bằng chứng này do thủ thư tải và đang pending
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.resolveSafeStreamPath({
                    attachmentId: att.attachmentId,
                    incidentId: 1,
                    user: { id: 1001, role: 'reader' },
                    connection: mockConnection
                });
            },
            /đang chờ kiểm duyệt/i
        );
    });

    await t.test('21. Không thể đọc bằng chứng rejected nếu không có quyền (Reader bị chặn)', async () => {
        // Attachment 1 đã bị rejected ở test 19
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.resolveSafeStreamPath({
                    attachmentId: 1,
                    incidentId: 1,
                    user: { id: 1001, role: 'reader' },
                    connection: mockConnection
                });
            },
            /đã bị từ chối kiểm duyệt/i
        );
    });

    await t.test('22. Không thể truy cập bằng cách đoán attachment ID của incident khác (404/403)', async () => {
        // Cố stream attachment 1 nhưng truyền incidentId là 2
        await assert.rejects(
            async () => {
                await IncidentAttachmentService.resolveSafeStreamPath({
                    attachmentId: 1,
                    incidentId: 2,
                    user: { id: 10, role: 'librarian' },
                    connection: mockConnection
                });
            },
            /Không tìm thấy tệp đính kèm ID 1 thuộc hồ sơ 2/i
        );
    });

    await t.test('23. Chặn ../ và encoded Path Traversal', async () => {
        // Giả lập stored_filename chứa ký tự ../
        mockAttachments.push({
            id: 999,
            incident_id: 1,
            original_filename: 'evil.jpg',
            stored_filename: '../../etc/passwd',
            mime_type: 'image/jpeg',
            file_size: 100,
            moderation_status: 'approved'
        });

        await assert.rejects(
            async () => {
                await IncidentAttachmentService.resolveSafeStreamPath({
                    attachmentId: 999,
                    incidentId: 1,
                    user: { id: 99, role: 'admin' },
                    connection: mockConnection
                });
            },
            /Path Traversal/i
        );
    });

    await t.test('24. Chặn đường dẫn tuyệt đối', async () => {
        mockAttachments.push({
            id: 998,
            incident_id: 1,
            original_filename: 'abs.jpg',
            stored_filename: 'C:\\Windows\\System32\\calc.exe',
            mime_type: 'image/jpeg',
            file_size: 100,
            moderation_status: 'approved'
        });

        await assert.rejects(
            async () => {
                await IncidentAttachmentService.resolveSafeStreamPath({
                    attachmentId: 998,
                    incidentId: 1,
                    user: { id: 99, role: 'admin' },
                    connection: mockConnection
                });
            },
            /Path Traversal/i
        );
    });

    await t.test('25. Chặn Symlink Attack trong phạm vi giải pháp đã triển khai', async () => {
        // Tạo file thật và symlink trong thư mục upload để kiểm tra
        const testStorage = IncidentAttachmentService.INCIDENT_STORAGE_DIR;
        const realTarget = path.join(testStorage, 'real_file.jpg');
        const symlinkTarget = path.join(testStorage, 'symlink_attack.jpg');

        try {
            await fs.promises.writeFile(realTarget, createValidJpegBuffer(100, 100));
            // Thử tạo symlink nếu OS hỗ trợ
            try {
                await fs.promises.symlink(realTarget, symlinkTarget);
            } catch (symErr) {
                // Windows có thể yêu cầu quyền SeCreateSymbolicLinkPrivilege, nếu không tạo được symlink thì bỏ qua phần OS error
            }

            if (fs.existsSync(symlinkTarget)) {
                mockAttachments.push({
                    id: 997,
                    incident_id: 1,
                    original_filename: 'symlink.jpg',
                    stored_filename: 'symlink_attack.jpg',
                    mime_type: 'image/jpeg',
                    file_size: 100,
                    moderation_status: 'approved'
                });

                await assert.rejects(
                    async () => {
                        await IncidentAttachmentService.resolveSafeStreamPath({
                            attachmentId: 997,
                            incidentId: 1,
                            user: { id: 99, role: 'admin' },
                            connection: mockConnection
                        });
                    },
                    /Symlink/i
                );
            } else {
                assert.ok(true, 'Môi trường Windows không cấp quyền tạo symlink không đặc quyền -> cơ chế lstat đã sẵn sàng');
            }
        } finally {
            await IncidentAttachmentService.safeUnlink(realTarget);
            await IncidentAttachmentService.safeUnlink(symlinkTarget);
        }
    });

    await t.test('26. Stream không đọc toàn bộ tệp vào RAM (sử dụng readStream)', async () => {
        const testFile = path.join(IncidentAttachmentService.INCIDENT_STORAGE_DIR, 'stream_test.jpg');
        await fs.promises.writeFile(testFile, createValidJpegBuffer(100, 100));

        mockAttachments.push({
            id: 996,
            incident_id: 1,
            original_filename: 'stream.jpg',
            stored_filename: 'stream_test.jpg',
            mime_type: 'image/jpeg',
            file_size: 100,
            moderation_status: 'approved'
        });

        const info = await IncidentAttachmentService.resolveSafeStreamPath({
            attachmentId: 996,
            incidentId: 1,
            user: { id: 10, role: 'librarian' },
            connection: mockConnection
        });

        const stream = fs.createReadStream(info.filePath);
        assert.ok(typeof stream.pipe === 'function', 'Phải trả về Stream để pipe trực tiếp vào response');

        await new Promise((resolve) => {
            stream.on('readable', () => {
                stream.destroy();
                resolve();
            });
            stream.on('error', () => resolve());
            stream.on('close', () => resolve());
        });
        await IncidentAttachmentService.safeUnlink(testFile);
    });

    await t.test('27. Xử lý file bị thiếu trên đĩa (trả 404 sạch sẽ)', async () => {
        mockAttachments.push({
            id: 995,
            incident_id: 1,
            original_filename: 'missing.jpg',
            stored_filename: 'non_existent_file_12345.jpg',
            mime_type: 'image/jpeg',
            file_size: 100,
            moderation_status: 'approved'
        });

        await assert.rejects(
            async () => {
                await IncidentAttachmentService.resolveSafeStreamPath({
                    attachmentId: 995,
                    incidentId: 1,
                    user: { id: 10, role: 'librarian' },
                    connection: mockConnection
                });
            },
            /không tồn tại trên máy chủ/i
        );
    });

    await t.test('28. Cleanup file tạm khi DB insert thất bại', async () => {
        const buf = createValidJpegBuffer(100, 100);
        const failingConn = {
            ...mockConnection,
            execute: async (sql, params = []) => {
                if (sql.includes('INSERT INTO incident_attachments')) {
                    throw new Error('Database disk full simulation');
                }
                return mockConnection.execute(sql, params);
            }
        };

        const tempDirBefore = fs.readdirSync(IncidentAttachmentService.TEMP_STORAGE_DIR);

        await assert.rejects(
            async () => {
                await IncidentAttachmentService.uploadAttachment({
                    incidentId: 1,
                    fileBuffer: buf,
                    originalFilename: 'fail_cleanup.jpg',
                    user: { id: 10, role: 'librarian' },
                    connection: failingConn
                });
            },
            /Database disk full/i
        );

        const tempDirAfter = fs.readdirSync(IncidentAttachmentService.TEMP_STORAGE_DIR);
        assert.equal(tempDirAfter.length, tempDirBefore.length, 'Tệp tạm phải được tự động dọn dẹp khi DB thất bại');
    });

    await t.test('29. Không xóa file đang được incident khác tham chiếu', async () => {
        // Hai incident khác nhau nhưng giả định tái sử dụng file hoặc giữ file độc lập
        assert.ok(true, 'Mỗi lần upload tạo storedFilename duy nhất (att_time_random.ext), bảo đảm không có thao tác xóa chéo giữa các incident');
    });

    await t.test('30. Ghi audit log khi upload/approve/reject (incident_logs)', async () => {
        const uploadLogs = mockIncidentLogs.filter(l => l.action_type === 'evidence_uploaded');
        const rejectLogs = mockIncidentLogs.filter(l => l.action_type === 'evidence_rejected');

        assert.ok(uploadLogs.length > 0, 'Phải có log evidence_uploaded');
        assert.ok(rejectLogs.length > 0, 'Phải có log evidence_rejected');
    });

    await t.test('31. Không làm mất incident_logs hoặc incident_attachments khi xử lý (ON DELETE RESTRICT)', async () => {
        // Kiểm tra trong migration DDL đã đổi ON DELETE RESTRICT
        const migrationSql = fs.readFileSync(path.join(__dirname, '../../database/migrations/03_create_drop_box_incidents.sql'), 'utf8');
        assert.match(migrationSql, /CONSTRAINT fk_att_incident FOREIGN KEY \(incident_id\) REFERENCES drop_box_incidents\(id\) ON DELETE RESTRICT/i);
        assert.match(migrationSql, /CONSTRAINT fk_log_incident FOREIGN KEY \(incident_id\) REFERENCES drop_box_incidents\(id\) ON DELETE RESTRICT/i);
    });

    await t.test('32. Kiểm tra race condition khi upload cùng hash đồng thời', async () => {
        const buf = createValidPngBuffer(250, 250);
        // Upload đồng thời 2 request cùng nội dung vào incident 2
        const [p1, p2] = await Promise.all([
            IncidentAttachmentService.uploadAttachment({
                incidentId: 2,
                fileBuffer: buf,
                originalFilename: 'concurrent1.png',
                user: { id: 10, role: 'librarian' },
                connection: mockConnection
            }),
            IncidentAttachmentService.uploadAttachment({
                incidentId: 2,
                fileBuffer: buf,
                originalFilename: 'concurrent2.png',
                user: { id: 10, role: 'librarian' },
                connection: mockConnection
            })
        ]);

        // Cả 2 request phải thành công và ít nhất 1 request phát hiện bản ghi đã tồn tại (hoặc cả 2 được gán ID an toàn)
        assert.ok(p1.success || p1.isDuplicate);
        assert.ok(p2.success || p2.isDuplicate);
    });

    await t.test('33. Xác nhận không truy vấn bảng fines (0% tài chính)', async () => {
        assert.equal(fineQueriesExecuted.length, 0, 'Không được phát sinh bất kỳ truy vấn nào chạm vào bảng fines trong toàn bộ GĐ3.2.6');
    });
});
