/**
 * Phân hệ Quản lý Sự cố Hòm trả sách 24/7 & Lưu thông Phi tài chính
 * Giai đoạn 3.2.5: Physical Remediation, Handover Protocol & 3-Entity Status Synchronization
 * 
 * Tuân thủ 100% Technical Contract VFINAL:
 * - 100% PHI TÀI CHÍNH: 0đ tiền phạt, không công nợ, không chạm bảng fines
 * - Đồng bộ nguyên tử 3 thực thể: borrow_records, book_copies, drop_box_incidents (& handover_protocols)
 * - Khóa bi quan SELECT ... FOR UPDATE chống race condition
 * - Bản sách cũ thất thoát/hư hại không bao giờ chuyển thành 'available'
 * - Phiếu mượn chưa thu hồi sách giữ nguyên return_date = NULL, status = 'closed_unreturned'
 * - Bản sao sách mới được cấp mã QR độc lập và chỉ 'available' khi tiếp nhận thực tế
 */

const db = require('../config/db');
const HandoverSequenceService = require('./handoverSequenceService');
const { dispatchReservationReadyNotification } = require('./notificationService');

class PhysicalRemediationService {
    /**
     * Kịch bản B: Độc giả bồi hoàn hiện vật sách thay thế mới tại quầy
     * Đồng bộ nguyên tử 3 thực thể + sinh biên bản bàn giao BB-DEN-YYYY-XXXX
     * 
     * @param {object} params
     * @param {number} params.incidentId
     * @param {string} params.replacementIsbn - Mã ISBN sách độc giả mang đến
     * @param {string} [params.conditionStatus='brand_new'] - Tình trạng hiện vật ('brand_new', 'like_new', 'very_good')
     * @param {string} [params.notes='']
     * @param {number} params.librarianUserId
     * @param {object} [params.connection=null]
     * @returns {Promise<object>}
     */
    static async resolveWithPhysicalReplacement({
        incidentId,
        replacementIsbn,
        conditionStatus = 'brand_new',
        notes = '',
        librarianUserId,
        connection = null
    }) {
        if (!incidentId || !librarianUserId) {
            throw new Error('incidentId và librarianUserId là bắt buộc.');
        }

        const validConditions = ['brand_new', 'like_new', 'very_good'];
        if (!validConditions.includes(conditionStatus)) {
            throw new Error(`Tình trạng sách thay thế không hợp lệ: '${conditionStatus}'. Cho phép: ${validConditions.join(', ')}`);
        }

        const cleanIsbn = String(replacementIsbn || '').trim();
        if (!cleanIsbn) {
            throw new Error('Mã ISBN của sách bồi hoàn là bắt buộc.');
        }

        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            // 1. Khóa bản ghi hồ sơ sự cố (Pessimistic Lock)
            const [incidents] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [Number(incidentId)]
            );
            if (incidents.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
            }
            const incident = incidents[0];

            if (incident.status === 'resolved') {
                throw new Error('Hồ sơ sự cố đã được đóng (resolved). Không thể khắc phục lại!');
            }

            // 2. Khóa phiếu mượn liên quan
            const [borrowRows] = await conn.execute(
                'SELECT * FROM borrow_records WHERE id = ? FOR UPDATE',
                [incident.borrow_record_id]
            );
            if (borrowRows.length === 0) {
                throw new Error(`Không tìm thấy phiếu mượn ID ${incident.borrow_record_id}`);
            }
            const borrowRecord = borrowRows[0];

            // 3. Khóa bản sao sách cũ
            const [copyRows] = await conn.execute(
                'SELECT * FROM book_copies WHERE id = ? FOR UPDATE',
                [incident.book_copy_id]
            );
            if (copyRows.length === 0) {
                throw new Error(`Không tìm thấy bản sao sách cũ ID ${incident.book_copy_id}`);
            }
            const oldCopy = copyRows[0];

            // 4. Xác minh ISBN sách thay thế đối chiếu với danh mục sách thực tế (catalog books)
            const [catalogBooks] = await conn.execute(
                'SELECT id, title, isbn, status, location FROM books WHERE isbn = ? AND status = ?',
                [cleanIsbn, 'active']
            );
            if (catalogBooks.length === 0) {
                throw new Error(`Mã ISBN '${cleanIsbn}' không tồn tại trong danh mục sách của thư viện hoặc không ở trạng thái hoạt động.`);
            }
            const catalogBook = catalogBooks[0];

            // 5. Cấp mã Biên bản bàn giao nguyên tử BB-DEN-YYYY-XXXX
            const { protocolCode } = await HandoverSequenceService.generateNextProtocolCode(conn);

            // 6. Tạo mã QR độc lập cho bản sao sách mới (Đảm bảo không trùng)
            const now = new Date();
            const uniqueQr = `QR-REMED-${catalogBook.id}-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-${String(Math.floor(100000 + Math.random() * 900000))}`;

            // 7. Tạo bản ghi bản sao mới trong book_copies (trạng thái 'available' vì đã tiếp nhận nhập kho)
            const newCopyNote = `Bản sao nhập kho thay thế theo biên bản ${protocolCode} (Sự cố: ${incident.incident_code})`;
            const [newCopyRes] = await conn.execute(
                `INSERT INTO book_copies (book_id, qr_code, status, condition_note, created_at)
                 VALUES (?, ?, 'available', ?, ?)`,
                [catalogBook.id, uniqueQr, newCopyNote, now]
            );
            const newBookCopyId = newCopyRes.insertId;

            // 8. Tạo bản ghi Biên bản bàn giao hiện vật (handover_protocols)
            await conn.execute(
                `INSERT INTO handover_protocols (
                    protocol_code, incident_id, giver_user_id, receiver_user_id, handover_date,
                    replacement_book_title, replacement_isbn, replacement_condition_status,
                    new_book_copy_id, notes, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)`,
                [
                    protocolCode,
                    incident.id,
                    borrowRecord.user_id,
                    librarianUserId,
                    now,
                    catalogBook.title,
                    catalogBook.isbn,
                    conditionStatus,
                    newBookCopyId,
                    notes || null,
                    now
                ]
            );

            // 9. Cập nhật bản sao sách cũ: chuyển status = 'lost', KHÔNG BAO GIỜ chuyển sang 'available'
            const oldCopyUpdatedNote = `${oldCopy.condition_note ? oldCopy.condition_note + ' | ' : ''}Đã bồi hoàn bằng bản sao mới ID ${newBookCopyId} theo biên bản ${protocolCode}`;
            await conn.execute(
                `UPDATE book_copies
                 SET status = 'lost',
                     condition_note = ?
                 WHERE id = ?`,
                [oldCopyUpdatedNote, oldCopy.id]
            );

            // 10. Cập nhật phiếu mượn cũ: chuyển closed_unreturned, return_date = NULL (không giả mạo ngày trả)
            await conn.execute(
                `UPDATE borrow_records
                 SET status = 'closed_unreturned',
                     return_date = NULL
                 WHERE id = ?`,
                [borrowRecord.id]
            );

            // 11. Cập nhật hồ sơ sự cố sang resolved
            const resolutionNotesText = `Độc giả bồi hoàn sách mới theo biên bản ${protocolCode}. Bản sao mới ID: ${newBookCopyId}. ${notes || ''}`.trim();
            await conn.execute(
                `UPDATE drop_box_incidents
                 SET status = 'resolved',
                     resolution_type = 'reader_physical_replacement',
                     resolution_notes = ?,
                     resolved_by = ?,
                     resolved_at = ?
                 WHERE id = ?`,
                [resolutionNotesText, librarianUserId, now, incident.id]
            );

            // 12. Ghi nhật ký kiểm toán bất biến theo Hợp đồng VFINAL (Append-Only)
            // 12a. physical_remediation_received
            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'physical_remediation_received',
                    'awaiting_reader',
                    'received',
                    `Tiếp nhận hiện vật sách bồi hoàn tại quầy theo biên bản ${protocolCode}`,
                    'user',
                    librarianUserId,
                    JSON.stringify({
                        protocol_code: protocolCode,
                        isbn: catalogBook.isbn,
                        title: catalogBook.title,
                        condition_status: conditionStatus,
                        giver_user_id: borrowRecord.user_id
                    })
                ]
            );

            // 12b. replacement_copy_created
            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'replacement_copy_created',
                    null,
                    'available',
                    `Tạo bản sao mới ID ${newBookCopyId} nhập kho từ sách bồi hoàn`,
                    'user',
                    librarianUserId,
                    JSON.stringify({
                        new_copy_id: newBookCopyId,
                        qr_code: uniqueQr,
                        book_id: catalogBook.id
                    })
                ]
            );

            // 12c. physical_book_status_updated
            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'physical_book_status_updated',
                    oldCopy.status,
                    'lost',
                    `Đổi trạng thái bản sao cũ ID ${oldCopy.id} sang lost`,
                    'user',
                    librarianUserId,
                    JSON.stringify({
                        copy_id: oldCopy.id,
                        old_status: oldCopy.status,
                        new_status: 'lost'
                    })
                ]
            );

            // 12d. resolved
            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'resolved',
                    incident.status,
                    'resolved',
                    `Đóng hồ sơ sự cố thành công theo phương án bồi hoàn hiện vật (Biên bản: ${protocolCode})`,
                    'user',
                    librarianUserId,
                    JSON.stringify({
                        resolution_type: 'reader_physical_replacement',
                        protocol_code: protocolCode,
                        new_copy_id: newBookCopyId
                    })
                ]
            );

            // 13. G-01: Kiểm tra hàng đợi đặt trước (Reservation Queue) cho catalogBook.id
            const reservationPromo = await PhysicalRemediationService._checkAndPromoteReservationQueue(
                conn,
                catalogBook.id,
                catalogBook.title,
                catalogBook.location
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                resolutionType: 'reader_physical_replacement',
                protocolCode,
                newBookCopyId,
                newQrCode: uniqueQr,
                oldBookCopyId: oldCopy.id,
                borrowRecordId: borrowRecord.id,
                incidentId: incident.id,
                reservationPromoted: reservationPromo.reserved || false
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Kịch bản A: Thư viện xác nhận thất thoát nội bộ (internal_library_loss)
     * Bảo đảm 0% tài chính, giải phóng hạn ngạch mượn, return_date giữ nguyên NULL
     * 
     * @param {object} params
     * @param {number} params.incidentId
     * @param {string} [params.reason='']
     * @param {number} params.librarianUserId
     * @param {object} [params.connection=null]
     * @returns {Promise<object>}
     */
    static async resolveWithInternalLoss({
        incidentId,
        reason = '',
        librarianUserId,
        connection = null
    }) {
        if (!incidentId || !librarianUserId) {
            throw new Error('incidentId và librarianUserId là bắt buộc.');
        }

        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            const [incidents] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [Number(incidentId)]
            );
            if (incidents.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
            }
            const incident = incidents[0];

            if (incident.status === 'resolved') {
                throw new Error('Hồ sơ sự cố đã được đóng (resolved). Không thể khắc phục lại!');
            }

            const [borrowRows] = await conn.execute(
                'SELECT * FROM borrow_records WHERE id = ? FOR UPDATE',
                [incident.borrow_record_id]
            );
            if (borrowRows.length === 0) {
                throw new Error(`Không tìm thấy phiếu mượn ID ${incident.borrow_record_id}`);
            }
            const borrowRecord = borrowRows[0];

            const [copyRows] = await conn.execute(
                'SELECT * FROM book_copies WHERE id = ? FOR UPDATE',
                [incident.book_copy_id]
            );
            if (copyRows.length === 0) {
                throw new Error(`Không tìm thấy bản sao sách cũ ID ${incident.book_copy_id}`);
            }
            const oldCopy = copyRows[0];

            const now = new Date();

            // 1. Cập nhật bản sao sách cũ sang lost (hoặc damaged), KHÔNG BAO GIỜ chuyển sang available
            const updatedNote = `${oldCopy.condition_note ? oldCopy.condition_note + ' | ' : ''}Thư viện ghi nhận tổn thất nội bộ theo Incident ${incident.incident_code}`;
            await conn.execute(
                `UPDATE book_copies
                 SET status = 'lost',
                     condition_note = ?
                 WHERE id = ?`,
                [updatedNote, oldCopy.id]
            );

            // 2. Cập nhật phiếu mượn cũ: chuyển sang closed_unreturned, return_date = NULL
            await conn.execute(
                `UPDATE borrow_records
                 SET status = 'closed_unreturned',
                     return_date = NULL
                 WHERE id = ?`,
                [borrowRecord.id]
            );

            // 3. Đóng hồ sơ sự cố
            const noteText = reason || 'Thư viện xác nhận hao mòn / tổn thất nội bộ, giải phóng trách nhiệm cho độc giả';
            await conn.execute(
                `UPDATE drop_box_incidents
                 SET status = 'resolved',
                     resolution_type = 'internal_library_loss',
                     resolution_notes = ?,
                     resolved_by = ?,
                     resolved_at = ?
                 WHERE id = ?`,
                [noteText, librarianUserId, now, incident.id]
            );

            // 4. Ghi nhật ký kiểm toán bất biến
            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'physical_book_status_updated',
                    oldCopy.status,
                    'lost',
                    `Đổi trạng thái bản sao cũ ID ${oldCopy.id} sang lost (tổn thất nội bộ)`,
                    'user',
                    librarianUserId,
                    JSON.stringify({ copy_id: oldCopy.id, old_status: oldCopy.status, new_status: 'lost' })
                ]
            );

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'resolved',
                    incident.status,
                    'resolved',
                    noteText,
                    'user',
                    librarianUserId,
                    JSON.stringify({ resolution_type: 'internal_library_loss', reason: noteText })
                ]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                resolutionType: 'internal_library_loss',
                incidentId: incident.id,
                borrowRecordId: borrowRecord.id,
                oldBookCopyId: oldCopy.id
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Kịch bản C1: Sách hư hỏng đã được tiếp nhận thực tế và sửa chữa phục hồi (damage_restored)
     * Chỉ chuyển phiếu mượn sang 'returned' khi bản sách thực tế đã được tiếp nhận và kiểm tra
     * 
     * @param {object} params
     * @param {number} params.incidentId
     * @param {string} [params.repairNotes='']
     * @param {number} params.librarianUserId
     * @param {object} [params.connection=null]
     * @returns {Promise<object>}
     */
    static async resolveWithRepairedBook({
        incidentId,
        repairNotes = '',
        librarianUserId,
        connection = null
    }) {
        if (!incidentId || !librarianUserId) {
            throw new Error('incidentId và librarianUserId là bắt buộc.');
        }

        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            const [incidents] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [Number(incidentId)]
            );
            if (incidents.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
            }
            const incident = incidents[0];

            if (incident.status === 'resolved') {
                throw new Error('Hồ sơ sự cố đã được đóng (resolved). Không thể khắc phục lại!');
            }

            const [borrowRows] = await conn.execute(
                'SELECT * FROM borrow_records WHERE id = ? FOR UPDATE',
                [incident.borrow_record_id]
            );
            if (borrowRows.length === 0) {
                throw new Error(`Không tìm thấy phiếu mượn ID ${incident.borrow_record_id}`);
            }
            const borrowRecord = borrowRows[0];

            const [copyRows] = await conn.execute(
                'SELECT * FROM book_copies WHERE id = ? FOR UPDATE',
                [incident.book_copy_id]
            );
            if (copyRows.length === 0) {
                throw new Error(`Không tìm thấy bản sao sách ID ${incident.book_copy_id}`);
            }
            const copy = copyRows[0];

            const now = new Date();

            // 1. Phục hồi bản sao sách cũ về available (vì đã sửa chữa hoàn tất thực tế)
            const updatedNote = `${copy.condition_note ? copy.condition_note + ' | ' : ''}Đã hoàn thành sửa chữa phục hồi gáy/trang (Incident ${incident.incident_code})`;
            await conn.execute(
                `UPDATE book_copies
                 SET status = 'available',
                     condition_note = ?
                 WHERE id = ?`,
                [updatedNote, copy.id]
            );

            // 2. Chuyển phiếu mượn sang returned vì sách đã thực sự hoàn trả và phục hồi vào kho
            await conn.execute(
                `UPDATE borrow_records
                 SET status = 'returned',
                     return_date = ?
                 WHERE id = ?`,
                [now, borrowRecord.id]
            );

            // 3. Đóng hồ sơ sự cố
            const resolutionText = repairNotes || 'Sách đã được tiếp nhận thực tế và sửa chữa phục hồi thành công đưa về kệ';
            await conn.execute(
                `UPDATE drop_box_incidents
                 SET status = 'resolved',
                     resolution_type = 'damage_restored',
                     resolution_notes = ?,
                     resolved_by = ?,
                     resolved_at = ?
                 WHERE id = ?`,
                [resolutionText, librarianUserId, now, incident.id]
            );

            // 4. Ghi nhật ký kiểm toán bất biến
            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'physical_book_status_updated',
                    copy.status,
                    'available',
                    'Đổi trạng thái bản sao cũ sang available sau khi phục hồi sửa chữa',
                    'user',
                    librarianUserId,
                    JSON.stringify({ copy_id: copy.id, old_status: copy.status, new_status: 'available' })
                ]
            );

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'resolved',
                    incident.status,
                    'resolved',
                    resolutionText,
                    'user',
                    librarianUserId,
                    JSON.stringify({ resolution_type: 'damage_restored' })
                ]
            );

            // 5. G-01: Kiểm tra hàng đợi đặt trước (Reservation Queue) cho copy.book_id
            const [bookRows] = await conn.execute(
                'SELECT title, location FROM books WHERE id = ?',
                [copy.book_id]
            );
            const bookTitle = bookRows && bookRows[0] ? bookRows[0].title : 'Tài liệu thư viện';
            const bookLocation = bookRows && bookRows[0] ? bookRows[0].location : null;

            const resvPromo = await PhysicalRemediationService._checkAndPromoteReservationQueue(
                conn,
                copy.book_id,
                bookTitle,
                bookLocation
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                resolutionType: 'damage_restored',
                incidentId: incident.id,
                bookCopyId: copy.id,
                borrowRecordId: borrowRecord.id,
                reservationPromoted: resvPromo.reserved || false
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Kịch bản C2: Sách hư hỏng nặng không thể phục hồi (unrepairable_written_off)
     * Bản sách cũ sang damaged, phiếu mượn sang closed_unreturned, return_date = NULL
     * 
     * @param {object} params
     * @param {number} params.incidentId
     * @param {string} [params.assessmentNotes='']
     * @param {number} params.librarianUserId
     * @param {object} [params.connection=null]
     * @returns {Promise<object>}
     */
    static async resolveWithUnrepairable({
        incidentId,
        assessmentNotes = '',
        librarianUserId,
        connection = null
    }) {
        if (!incidentId || !librarianUserId) {
            throw new Error('incidentId và librarianUserId là bắt buộc.');
        }

        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            const [incidents] = await conn.execute(
                'SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE',
                [Number(incidentId)]
            );
            if (incidents.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
            }
            const incident = incidents[0];

            if (incident.status === 'resolved') {
                throw new Error('Hồ sơ sự cố đã được đóng (resolved). Không thể khắc phục lại!');
            }

            const [borrowRows] = await conn.execute(
                'SELECT * FROM borrow_records WHERE id = ? FOR UPDATE',
                [incident.borrow_record_id]
            );
            if (borrowRows.length === 0) {
                throw new Error(`Không tìm thấy phiếu mượn ID ${incident.borrow_record_id}`);
            }
            const borrowRecord = borrowRows[0];

            const [copyRows] = await conn.execute(
                'SELECT * FROM book_copies WHERE id = ? FOR UPDATE',
                [incident.book_copy_id]
            );
            if (copyRows.length === 0) {
                throw new Error(`Không tìm thấy bản sao sách ID ${incident.book_copy_id}`);
            }
            const copy = copyRows[0];

            const now = new Date();

            // 1. Bản sao sách chuyển sang damaged (chờ thanh lý, KHÔNG BAO GIỜ sang available)
            const updatedNote = `${copy.condition_note ? copy.condition_note + ' | ' : ''}Hư hại nặng không thể phục hồi theo Incident ${incident.incident_code}`;
            await conn.execute(
                `UPDATE book_copies
                 SET status = 'damaged',
                     condition_note = ?
                 WHERE id = ?`,
                [updatedNote, copy.id]
            );

            // 2. Phiếu mượn chuyển sang closed_unreturned, return_date = NULL
            await conn.execute(
                `UPDATE borrow_records
                 SET status = 'closed_unreturned',
                     return_date = NULL
                 WHERE id = ?`,
                [borrowRecord.id]
            );

            // 3. Đóng hồ sơ sự cố
            const noteText = assessmentNotes || 'Kết quả thẩm định: Hư hỏng toàn bộ không thể phục hồi';
            await conn.execute(
                `UPDATE drop_box_incidents
                 SET status = 'resolved',
                     resolution_type = 'unrepairable_written_off',
                     resolution_notes = ?,
                     resolved_by = ?,
                     resolved_at = ?
                 WHERE id = ?`,
                [noteText, librarianUserId, now, incident.id]
            );

            // 4. Ghi nhật ký kiểm toán bất biến
            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'physical_book_status_updated',
                    copy.status,
                    'damaged',
                    'Đổi trạng thái bản sao cũ sang damaged (hư hại nặng)',
                    'user',
                    librarianUserId,
                    JSON.stringify({ copy_id: copy.id, old_status: copy.status, new_status: 'damaged' })
                ]
            );

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'resolved',
                    incident.status,
                    'resolved',
                    noteText,
                    'user',
                    librarianUserId,
                    JSON.stringify({ resolution_type: 'unrepairable_written_off' })
                ]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                resolutionType: 'unrepairable_written_off',
                incidentId: incident.id,
                bookCopyId: copy.id,
                borrowRecordId: borrowRecord.id
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Tạo biên bản bàn giao ở trạng thái đang chờ bàn giao (pending_handover)
     * Phân biệt rõ giữa 'biên bản được tạo' và 'hiện vật đã tiếp nhận thực tế'
     * 
     * @param {object} params
     * @returns {Promise<object>}
     */
    static async createHandoverProtocolDraft({
        incidentId,
        giverUserId,
        receiverUserId,
        replacementIsbn,
        replacementTitle,
        conditionStatus = 'brand_new',
        notes = '',
        connection = null
    }) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            const { protocolCode } = await HandoverSequenceService.generateNextProtocolCode(conn);
            const now = new Date();

            const [res] = await conn.execute(
                `INSERT INTO handover_protocols (
                    protocol_code, incident_id, giver_user_id, receiver_user_id, handover_date,
                    replacement_book_title, replacement_isbn, replacement_condition_status,
                    new_book_copy_id, notes, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_handover', ?)`,
                [
                    protocolCode,
                    Number(incidentId),
                    Number(giverUserId),
                    Number(receiverUserId),
                    now,
                    replacementTitle,
                    replacementIsbn,
                    conditionStatus,
                    null,
                    notes || null,
                    now
                ]
            );

            if (!isExternalConn) await conn.commit();

            return {
                id: res.insertId,
                protocolCode,
                status: 'pending_handover'
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Xác nhận hoàn tất biên bản bàn giao: Bắt buộc đã có hiện vật tiếp nhận thực tế
     * 
     * @param {number} protocolId
     * @param {object} [connection=null]
     * @returns {Promise<object>}
     */
    static async completeHandoverProtocol(protocolId, connection = null) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            const [rows] = await conn.execute(
                'SELECT * FROM handover_protocols WHERE id = ? FOR UPDATE',
                [Number(protocolId)]
            );
            if (rows.length === 0) {
                throw new Error(`Không tìm thấy biên bản ID ${protocolId}`);
            }
            const protocol = rows[0];

            if (!protocol.new_book_copy_id) {
                throw new Error('Không thể hoàn tất biên bản bàn giao khi chưa tiếp nhận hiện vật thực tế và chưa tạo bản sao sách mới!');
            }

            await conn.execute(
                `UPDATE handover_protocols
                 SET status = 'completed'
                 WHERE id = ?`,
                [protocol.id]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                protocolId: protocol.id,
                status: 'completed'
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * G-01: Kiểm tra hàng đợi đặt trước (Reservation Queue) và ưu tiên gán sách cho bạn đọc đang chờ
     * Tuân thủ quy tắc FIFO (reservation_date ASC, id ASC)
     * Thời hạn giữ sách ưu tiên: 48 giờ
     * 
     * @param {object} conn - MySQL connection
     * @param {number} bookId - ID sách danh mục
     * @param {string} bookTitle - Tựa sách
     * @param {string|null} location - Vị trí sách trên kệ
     * @returns {Promise<{reserved: boolean, reservationId?: number, userId?: number, error?: string}>}
     */
    static async _checkAndPromoteReservationQueue(conn, bookId, bookTitle, location = null) {
        try {
            const [nextWaiters] = await conn.execute(
                `SELECT r.id, r.user_id, u.full_name 
                 FROM reservations r 
                 JOIN users u ON r.user_id = u.id 
                 WHERE r.book_id = ? AND r.status IN ('waiting', 'pending') 
                 ORDER BY r.reservation_date ASC, r.id ASC 
                 LIMIT 1 FOR UPDATE`,
                [bookId]
            );

            if (nextWaiters && nextWaiters.length > 0) {
                const nextUser = nextWaiters[0];
                const expiresAt = new Date(Date.now() + 48 * 3600 * 1000);
                await conn.execute(
                    `UPDATE reservations 
                     SET status = 'accepted', 
                         notified_at = NOW(), 
                         expires_at = ? 
                     WHERE id = ?`,
                    [expiresAt, nextUser.id]
                );

                let draftCode = '';
                try {
                    const { ensureDraftForAcceptedReservation } = require('../controllers/reservationController');
                    const draftInfo = await ensureDraftForAcceptedReservation(
                        conn,
                        nextUser.user_id,
                        bookId,
                        `Tự động tạo từ Đặt trước sách #RES-${nextUser.id}`,
                        expiresAt
                    );
                    draftCode = draftInfo?.draftCode || '';
                } catch (draftErr) {
                    console.warn('ensureDraftForAcceptedReservation non-fatal error:', draftErr.message);
                }

                try {
                    await dispatchReservationReadyNotification({
                        userId: nextUser.user_id,
                        reservationId: nextUser.id,
                        bookTitle: bookTitle || 'Tài liệu thư viện',
                        location: location || null,
                        expiresAt: expiresAt,
                        inAppMessage: `Cuốn sách "${bookTitle || 'Tài liệu thư viện'}" bạn đặt trước đã có sẵn tại thư viện sau khi tiếp nhận hiện vật. Hệ thống đã tự động giữ suất ưu tiên 48 giờ${draftCode ? ` và cấp sẵn mã QR nhận sách (${draftCode})` : ''}. Hãy đến kệ lấy sách và mang ra quầy cho Thủ thư quét QR nhé!`
                    });
                } catch (notifErr) {
                    console.warn('dispatchReservationReadyNotification non-fatal error:', notifErr.message);
                }
                return { reserved: true, reservationId: nextUser.id, userId: nextUser.user_id };
            } else {
                // Không có bạn đọc chờ -> cộng số lượng sẵn sàng cho mượn
                await conn.execute(
                    'UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?',
                    [bookId]
                );
                return { reserved: false };
            }
        } catch (err) {
            console.warn('_checkAndPromoteReservationQueue non-fatal warning:', err.message);
            return { error: err.message, reserved: false };
        }
    }
}

module.exports = PhysicalRemediationService;
