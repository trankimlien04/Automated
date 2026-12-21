/**
 * Phân hệ Quản lý Sự cố Hòm trả sách 24/7 & Lưu thông Phi tài chính
 * Giai đoạn 3.2.6: Quản lý Bằng chứng Hiện trường, Streaming An toàn & Kiểm duyệt
 * 
 * Tuân thủ 100% Technical Contract VFINAL:
 * - 100% PHI TÀI CHÍNH: 0đ tiền phạt, không công nợ, không chạm bảng fines
 * - Kiểm định Magic Bytes (JPEG/PNG/WEBP), dung lượng tối đa 10 MB
 * - Băm SHA-256 từ nội dung thực tế, phát hiện và xử lý trùng lặp an toàn
 * - Phân quyền và Quy trình kiểm duyệt (pending -> approved / rejected) với Maker-Checker Guard
 * - Streaming an toàn chống Path Traversal (../, encoded, absolute) và Symlink Attack
 * - Tính toàn vẹn giữa Database và Filesystem: Staging temp upload và tự động cleanup khi rollback
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../config/db');
const { validateImageBuffer } = require('../utils/imageValidator');

// Đường dẫn lưu trữ bằng chứng và tệp tạm
const BASE_STORAGE_DIR = path.resolve(__dirname, '..', 'uploads');
const INCIDENT_STORAGE_DIR = path.resolve(BASE_STORAGE_DIR, 'incidents');
const TEMP_STORAGE_DIR = path.resolve(BASE_STORAGE_DIR, 'temp');

// Khởi tạo thư mục an toàn
function ensureStorageDirectories() {
    if (!fs.existsSync(INCIDENT_STORAGE_DIR)) {
        fs.mkdirSync(INCIDENT_STORAGE_DIR, { recursive: true });
    }
    if (!fs.existsSync(TEMP_STORAGE_DIR)) {
        fs.mkdirSync(TEMP_STORAGE_DIR, { recursive: true });
    }
}
ensureStorageDirectories();

class IncidentAttachmentService {
    static get BASE_STORAGE_DIR() {
        return BASE_STORAGE_DIR;
    }

    static get INCIDENT_STORAGE_DIR() {
        return INCIDENT_STORAGE_DIR;
    }

    static get TEMP_STORAGE_DIR() {
        return TEMP_STORAGE_DIR;
    }

    /**
     * Tải lên tệp bằng chứng hiện trường an toàn với Magic Bytes, SHA-256 và Staging
     * 
     * @param {object} params
     * @param {number} params.incidentId
     * @param {Buffer} params.fileBuffer - Nội dung nhị phân của ảnh
     * @param {string} params.originalFilename
     * @param {string} [params.declaredMimeType='']
     * @param {string} [params.caption='']
     * @param {object} params.user - Người dùng thực hiện { id, role }
     * @param {object} [params.connection=null]
     * @returns {Promise<object>}
     */
    static async uploadAttachment({
        incidentId,
        fileBuffer,
        originalFilename,
        declaredMimeType = '',
        caption = '',
        user,
        connection = null
    }) {
        if (!incidentId || !user || !user.id) {
            throw new Error('incidentId và user đăng nhập là bắt buộc.');
        }

        // 1. Xác thực toàn diện Magic Bytes, dung lượng <= 10MB, kích thước pixel
        const validation = validateImageBuffer(fileBuffer, originalFilename, declaredMimeType);

        // 2. Tính mã băm SHA-256 từ nội dung tệp thực tế
        const sha256Hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

        // 3. Staging file tạm thời trước khi vào Database
        ensureStorageDirectories();
        const tempFilename = `temp_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.tmp`;
        const tempFilePath = path.join(TEMP_STORAGE_DIR, tempFilename);

        let finalFilePath = null;
        let finalFilename = null;

        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            await fs.promises.writeFile(tempFilePath, fileBuffer);

            if (!isExternalConn) await conn.beginTransaction();

            // 4. Khóa và kiểm tra sự tồn tại của hồ sơ sự cố
            const [incidents] = await conn.execute(
                `SELECT dbi.*, br.user_id AS borrower_user_id
                 FROM drop_box_incidents dbi
                 JOIN borrow_records br ON dbi.borrow_record_id = br.id
                 WHERE dbi.id = ? FOR UPDATE`,
                [Number(incidentId)]
            );

            if (incidents.length === 0) {
                throw new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
            }
            const incident = incidents[0];

            // 5. Kiểm tra quyền truy cập hồ sơ
            if (user.role === 'reader') {
                if (incident.borrower_user_id !== user.id) {
                    const err = new Error('Bạn không có quyền tải lên bằng chứng cho hồ sơ của người khác!');
                    err.statusCode = 403;
                    throw err;
                }
            } else if (!['librarian', 'admin', 'owner'].includes(user.role)) {
                const err = new Error('Vai trò người dùng không có quyền tải lên bằng chứng sự cố!');
                err.statusCode = 403;
                throw err;
            }

            // 6. Kiểm tra chống trùng lặp trong cùng hồ sơ sự cố
            const [existingInIncident] = await conn.execute(
                `SELECT id, incident_id, original_filename, stored_filename, mime_type, file_size, sha256_hash, moderation_status
                 FROM incident_attachments
                 WHERE incident_id = ? AND sha256_hash = ?`,
                [Number(incidentId), sha256Hash]
            );

            if (existingInIncident.length > 0) {
                // Tệp trùng lặp đã tồn tại trong cùng hồ sơ -> Xóa file tạm và trả về tệp đã có
                if (!isExternalConn) await conn.commit();
                await this.safeUnlink(tempFilePath);
                return {
                    isDuplicate: true,
                    message: 'Tệp bằng chứng này đã được tải lên cho hồ sơ trước đó.',
                    attachment: existingInIncident[0]
                };
            }

            // 7. Sinh tên tệp lưu trữ vật lý duy nhất, chống ghi đè
            finalFilename = `att_${Date.now()}_${crypto.randomBytes(8).toString('hex')}${validation.extension}`;
            finalFilePath = path.join(INCIDENT_STORAGE_DIR, finalFilename);

            // Chuyển từ temp sang thư mục chính thức (Atomic Move)
            await fs.promises.rename(tempFilePath, finalFilePath);

            // 8. Lưu bản ghi vào bảng incident_attachments (trạng thái khởi tạo: pending)
            const cleanCaption = typeof caption === 'string' ? caption.trim() : '';
            const safeOriginalName = path.basename(originalFilename || `evidence${validation.extension}`);

            const [insertRes] = await conn.execute(
                `INSERT INTO incident_attachments (
                    incident_id, original_filename, stored_filename, mime_type, file_size,
                    sha256_hash, caption, uploaded_by, moderation_status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NOW())`,
                [
                    incident.id,
                    safeOriginalName,
                    finalFilename,
                    validation.mimeType,
                    validation.size,
                    sha256Hash,
                    cleanCaption || null,
                    user.id
                ]
            );

            const attachmentId = insertRes.insertId;

            // 9. Ghi nhật ký kiểm toán bất biến incident_logs
            const logMetadata = JSON.stringify({
                attachment_id: attachmentId,
                original_filename: safeOriginalName,
                mime_type: validation.mimeType,
                file_size: validation.size,
                sha256_hash: sha256Hash,
                width: validation.width,
                height: validation.height,
                uploaded_by: user.id
            });

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    incident.id,
                    'evidence_uploaded',
                    null,
                    'pending',
                    `Tải lên tệp bằng chứng: ${safeOriginalName} (${(validation.size / 1024).toFixed(1)} KB)`,
                    'user',
                    user.id,
                    logMetadata
                ]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                isDuplicate: false,
                attachmentId,
                incidentId: incident.id,
                originalFilename: safeOriginalName,
                storedFilename: finalFilename,
                mimeType: validation.mimeType,
                fileSize: validation.size,
                sha256Hash,
                moderationStatus: 'pending'
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();

            // Dọn dẹp an toàn khi thất bại (Rollback Filesystem)
            await this.safeUnlink(tempFilePath);
            if (finalFilePath) {
                await this.safeUnlink(finalFilePath);
            }
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Phê duyệt bằng chứng hiện trường (Chuyển pending -> approved)
     * Kèm Maker-Checker Guard: Người tải lên không được tự duyệt bằng chứng của chính mình (trừ Admin/Owner)
     * 
     * @param {object} params
     * @param {number} params.attachmentId
     * @param {object} params.user - Người duyệt { id, role }
     * @param {object} [params.connection=null]
     * @returns {Promise<object>}
     */
    static async approveAttachment({ attachmentId, user, connection = null }) {
        if (!attachmentId || !user || !user.id) {
            throw new Error('attachmentId và thông tin user duyệt là bắt buộc.');
        }

        if (!['librarian', 'admin', 'owner'].includes(user.role)) {
            const err = new Error('Bạn không có quyền kiểm duyệt bằng chứng hiện trường!');
            err.statusCode = 403;
            throw err;
        }

        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            const [attachments] = await conn.execute(
                'SELECT * FROM incident_attachments WHERE id = ? FOR UPDATE',
                [Number(attachmentId)]
            );

            if (attachments.length === 0) {
                const err = new Error(`Không tìm thấy bằng chứng ID ${attachmentId}`);
                err.statusCode = 404;
                throw err;
            }
            const att = attachments[0];

            // Bảo vệ phê duyệt 2 cấp / Chống duyệt trùng
            if (att.uploaded_by === user.id && !['admin', 'owner'].includes(user.role)) {
                const err = new Error('Nguyên tắc kiểm soát kép: Người tải lên không được tự phê duyệt bằng chứng của chính mình!');
                err.statusCode = 403;
                throw err;
            }

            // Chặn duyệt bằng chứng đã bị từ chối
            if (att.moderation_status === 'rejected') {
                const err = new Error('Không thể duyệt bằng chứng đã bị từ chối trước đó! Cần tải lên bản mới để kiểm duyệt lại.');
                err.statusCode = 400;
                throw err;
            }

            if (att.moderation_status === 'approved') {
                if (!isExternalConn) await conn.commit();
                return { success: true, message: 'Bằng chứng đã được duyệt trước đó.', attachmentId: att.id, status: 'approved' };
            }

            const now = new Date();
            await conn.execute(
                `UPDATE incident_attachments
                 SET moderation_status = 'approved',
                     moderated_by = ?,
                     moderated_at = ?,
                     moderation_reason = NULL
                 WHERE id = ?`,
                [user.id, now, att.id]
            );

            // Ghi nhật ký kiểm toán bất biến
            const logMetadata = JSON.stringify({
                attachment_id: att.id,
                original_filename: att.original_filename,
                moderated_by: user.id,
                action: 'approve'
            });

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    att.incident_id,
                    'evidence_approved',
                    'pending',
                    'approved',
                    `Phê duyệt hợp lệ tệp bằng chứng ID ${att.id} (${att.original_filename})`,
                    'user',
                    user.id,
                    logMetadata
                ]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                attachmentId: att.id,
                incidentId: att.incident_id,
                moderationStatus: 'approved',
                moderatedBy: user.id,
                moderatedAt: now
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Từ chối bằng chứng hiện trường (Chuyển pending -> rejected) kèm lý do bắt buộc
     * 
     * @param {object} params
     * @param {number} params.attachmentId
     * @param {string} params.reason - Lý do từ chối (bắt buộc, tối thiểu 5 ký tự)
     * @param {object} params.user - Người từ chối { id, role }
     * @param {object} [params.connection=null]
     * @returns {Promise<object>}
     */
    static async rejectAttachment({ attachmentId, reason, user, connection = null }) {
        if (!attachmentId || !user || !user.id) {
            throw new Error('attachmentId và user là bắt buộc.');
        }

        if (!['librarian', 'admin', 'owner'].includes(user.role)) {
            const err = new Error('Bạn không có quyền từ chối bằng chứng hiện trường!');
            err.statusCode = 403;
            throw err;
        }

        const cleanReason = typeof reason === 'string' ? reason.trim() : '';
        if (cleanReason.length < 5) {
            const err = new Error('Lý do từ chối bằng chứng là bắt buộc và phải có ít nhất 5 ký tự!');
            err.statusCode = 400;
            throw err;
        }

        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            if (!isExternalConn) await conn.beginTransaction();

            const [attachments] = await conn.execute(
                'SELECT * FROM incident_attachments WHERE id = ? FOR UPDATE',
                [Number(attachmentId)]
            );

            if (attachments.length === 0) {
                const err = new Error(`Không tìm thấy bằng chứng ID ${attachmentId}`);
                err.statusCode = 404;
                throw err;
            }
            const att = attachments[0];

            if (att.moderation_status !== 'pending') {
                const err = new Error(`Chỉ có thể từ chối bằng chứng đang ở trạng thái 'pending'. Trạng thái hiện tại: '${att.moderation_status}'`);
                err.statusCode = 400;
                throw err;
            }

            const now = new Date();
            await conn.execute(
                `UPDATE incident_attachments
                 SET moderation_status = 'rejected',
                     moderated_by = ?,
                     moderated_at = ?,
                     moderation_reason = ?
                 WHERE id = ?`,
                [user.id, now, cleanReason, att.id]
            );

            // Ghi nhật ký kiểm toán bất biến
            const logMetadata = JSON.stringify({
                attachment_id: att.id,
                original_filename: att.original_filename,
                moderated_by: user.id,
                action: 'reject',
                reason: cleanReason
            });

            await conn.execute(
                `INSERT INTO incident_logs (incident_id, action_type, old_state, new_state, reason, actor_type, actor_id, metadata)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    att.incident_id,
                    'evidence_rejected',
                    'pending',
                    'rejected',
                    `Từ chối bằng chứng ID ${att.id}: ${cleanReason}`,
                    'user',
                    user.id,
                    logMetadata
                ]
            );

            if (!isExternalConn) await conn.commit();

            return {
                success: true,
                attachmentId: att.id,
                incidentId: att.incident_id,
                moderationStatus: 'rejected',
                moderatedBy: user.id,
                moderatedAt: now,
                reason: cleanReason
            };
        } catch (error) {
            if (!isExternalConn) await conn.rollback();
            throw error;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Xác định và kiểm tra đường dẫn tệp an toàn trước khi Streaming
     * Phòng chống Path Traversal (../, encoded, absolute) và Symlink Attack
     * 
     * @param {object} params
     * @param {number} params.attachmentId
     * @param {number} params.incidentId
     * @param {object} params.user
     * @param {object} [params.connection=null]
     * @returns {Promise<{filePath: string, mimeType: string, originalFilename: string, fileSize: number}>}
     */
    static async resolveSafeStreamPath({ attachmentId, incidentId, user, connection = null }) {
        if (!attachmentId || !incidentId || !user) {
            throw new Error('attachmentId, incidentId và user là bắt buộc.');
        }

        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            // 1. Kiểm tra quyền truy cập hồ sơ
            const [incidents] = await conn.execute(
                `SELECT dbi.*, br.user_id AS borrower_user_id
                 FROM drop_box_incidents dbi
                 JOIN borrow_records br ON dbi.borrow_record_id = br.id
                 WHERE dbi.id = ?`,
                [Number(incidentId)]
            );

            if (incidents.length === 0) {
                const err = new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
                err.statusCode = 404;
                throw err;
            }
            const incident = incidents[0];

            if (user.role === 'reader' && incident.borrower_user_id !== user.id) {
                const err = new Error('Bạn không có quyền truy cập bằng chứng của hồ sơ này!');
                err.statusCode = 403;
                throw err;
            }

            // 2. Lấy thông tin bản ghi bằng chứng gắn đúng hồ sơ
            const [attachments] = await conn.execute(
                'SELECT * FROM incident_attachments WHERE id = ? AND incident_id = ?',
                [Number(attachmentId), Number(incidentId)]
            );

            if (attachments.length === 0) {
                const err = new Error(`Không tìm thấy tệp đính kèm ID ${attachmentId} thuộc hồ sơ ${incidentId}`);
                err.statusCode = 404;
                throw err;
            }
            const att = attachments[0];

            // 3. Chính sách hiển thị theo vai trò (Moderation Access Control)
            if (user.role === 'reader') {
                if (att.moderation_status === 'rejected') {
                    const err = new Error('Bằng chứng này đã bị từ chối kiểm duyệt và không khả dụng!');
                    err.statusCode = 403;
                    throw err;
                }
                if (att.moderation_status === 'pending' && att.uploaded_by !== user.id) {
                    const err = new Error('Bằng chứng đang chờ kiểm duyệt!');
                    err.statusCode = 403;
                    throw err;
                }
            }

            // 4. Phòng thủ Path Traversal nghiêm ngặt
            const storedKey = att.stored_filename;
            if (!storedKey || typeof storedKey !== 'string') {
                const err = new Error('Tên tệp lưu trữ không hợp lệ!');
                err.statusCode = 500;
                throw err;
            }

            // Chặn ký tự traversal: ../, ..\, null bytes, ký tự tuyệt đối
            if (storedKey.includes('..') || storedKey.includes('/') || storedKey.includes('\\') || storedKey.includes('\0')) {
                const err = new Error('Cảnh báo an ninh: Phát hiện dấu hiệu Path Traversal trong tên tệp lưu trữ!');
                err.statusCode = 400;
                throw err;
            }

            const targetFilePath = path.resolve(INCIDENT_STORAGE_DIR, storedKey);
            const baseDir = path.resolve(INCIDENT_STORAGE_DIR);

            // Kiểm tra đường dẫn chuẩn hóa phải nằm trọn trong thư mục INCIDENT_STORAGE_DIR
            if (!targetFilePath.startsWith(baseDir + path.sep)) {
                const err = new Error('Cảnh báo an ninh: Tệp nằm ngoài phân vùng lưu trữ cho phép!');
                err.statusCode = 403;
                throw err;
            }

            // 5. Phòng thủ Symlink Attack
            let lstat;
            try {
                lstat = await fs.promises.lstat(targetFilePath);
            } catch (err) {
                if (err.code === 'ENOENT') {
                    const missingErr = new Error('Tệp bằng chứng vật lý không tồn tại trên máy chủ.');
                    missingErr.statusCode = 404;
                    throw missingErr;
                }
                throw err;
            }

            if (lstat.isSymbolicLink()) {
                const err = new Error('Cảnh báo an ninh: Tệp là liên kết tượng trưng (Symlink). Từ chối truy cập!');
                err.statusCode = 403;
                throw err;
            }

            // Xác minh đường dẫn thực tế sau khi giải phóng symlink
            const realPath = await fs.promises.realpath(targetFilePath);
            if (!realPath.startsWith(baseDir + path.sep) && realPath !== baseDir) {
                const err = new Error('Cảnh báo an ninh: Đường dẫn thực tế (Realpath) vi phạm phân vùng lưu trữ!');
                err.statusCode = 403;
                throw err;
            }

            return {
                filePath: realPath,
                mimeType: att.mime_type,
                originalFilename: att.original_filename,
                fileSize: att.file_size
            };
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Danh sách bằng chứng của một hồ sơ sự cố (áp dụng phân quyền hiển thị)
     * 
     * @param {number} incidentId
     * @param {object} user
     * @param {object} [connection=null]
     * @returns {Promise<Array<object>>}
     */
    static async listAttachments(incidentId, user, connection = null) {
        const isExternalConn = Boolean(connection);
        const conn = isExternalConn ? connection : await db.getConnection();

        try {
            const [incidents] = await conn.execute(
                `SELECT dbi.*, br.user_id AS borrower_user_id
                 FROM drop_box_incidents dbi
                 JOIN borrow_records br ON dbi.borrow_record_id = br.id
                 WHERE dbi.id = ?`,
                [Number(incidentId)]
            );

            if (incidents.length === 0) {
                const err = new Error(`Không tìm thấy hồ sơ sự cố ID ${incidentId}`);
                err.statusCode = 404;
                throw err;
            }
            const incident = incidents[0];

            if (user.role === 'reader' && incident.borrower_user_id !== user.id) {
                const err = new Error('Bạn không có quyền xem bằng chứng của hồ sơ này!');
                err.statusCode = 403;
                throw err;
            }

            const [rows] = await conn.execute(
                `SELECT id, incident_id, original_filename, stored_filename, mime_type, file_size,
                        sha256_hash, caption, uploaded_by, moderation_status, moderation_reason,
                        moderated_by, moderated_at, created_at
                 FROM incident_attachments
                 WHERE incident_id = ?
                 ORDER BY id ASC`,
                [Number(incidentId)]
            );

            // Nếu là Reader: Lọc chỉ xem approved (hoặc pending do chính mình tải lên)
            if (user.role === 'reader') {
                return rows.filter(r => r.moderation_status === 'approved' || (r.moderation_status === 'pending' && r.uploaded_by === user.id));
            }

            return rows;
        } finally {
            if (!isExternalConn) conn.release();
        }
    }

    /**
     * Xóa tệp an toàn (không ném lỗi nếu tệp không tồn tại)
     * @param {string} filePath
     */
    static async safeUnlink(filePath) {
        if (!filePath) return;
        try {
            if (fs.existsSync(filePath)) {
                await fs.promises.unlink(filePath);
            }
        } catch (e) {
            // Bỏ qua lỗi xóa tệp
        }
    }
}

module.exports = IncidentAttachmentService;
