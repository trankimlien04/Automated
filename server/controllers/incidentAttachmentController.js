/**
 * Controller Quản lý Bằng chứng Hiện trường Sự cố Hòm trả sách 24/7
 * Giai đoạn 3.2.6: incidentAttachmentController.js
 */

const fs = require('fs');
const path = require('path');
const IncidentAttachmentService = require('../services/incidentAttachmentService');
const db = require('../config/db');

class IncidentAttachmentController {
    /**
     * POST /api/incidents/:id/attachments
     * Tải lên tệp bằng chứng hình ảnh (hỗ trợ base64 JSON payload hoặc raw buffer)
     */
    static async uploadAttachment(req, res) {
        const incidentId = Number(req.params.id);
        if (!incidentId || isNaN(incidentId)) {
            return res.status(400).json({ success: false, message: 'incidentId không hợp lệ' });
        }

        try {
            const { file_data, file_name, original_filename, caption, mime_type } = req.body;
            let fileBuffer = null;

            if (req.file && req.file.buffer) {
                fileBuffer = req.file.buffer;
            } else if (typeof file_data === 'string' && file_data.trim()) {
                const trimmed = file_data.trim();
                const base64Index = trimmed.indexOf(';base64,');
                if (base64Index !== -1) {
                    fileBuffer = Buffer.from(trimmed.substring(base64Index + 8), 'base64');
                } else {
                    fileBuffer = Buffer.from(trimmed, 'base64');
                }
            } else if (Buffer.isBuffer(req.body)) {
                fileBuffer = req.body;
            }

            if (!fileBuffer || fileBuffer.length === 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Vui lòng cung cấp dữ liệu tệp tin hình ảnh (base64 data URI hoặc file upload)!'
                });
            }

            const rawFileName = file_name || original_filename || (req.file && req.file.originalname) || 'evidence.jpg';

            const result = await IncidentAttachmentService.uploadAttachment({
                incidentId,
                fileBuffer,
                originalFilename: rawFileName,
                declaredMimeType: mime_type || (req.file && req.file.mimetype) || '',
                caption: caption || '',
                user: req.user
            });

            const statusCode = result.isDuplicate ? 200 : 201;
            return res.status(statusCode).json({
                success: true,
                message: result.message || 'Tải lên bằng chứng hiện trường thành công',
                data: result
            });
        } catch (error) {
            console.error('Lỗi tải lên bằng chứng:', error.message);
            const status = error.statusCode || 400;
            return res.status(status).json({
                success: false,
                message: error.message || 'Lỗi khi xử lý tải lên bằng chứng'
            });
        }
    }

    /**
     * GET /api/incidents/:id/attachments
     * Liệt kê danh sách bằng chứng của một hồ sơ sự cố
     */
    static async listAttachments(req, res) {
        const incidentId = Number(req.params.id);
        if (!incidentId || isNaN(incidentId)) {
            return res.status(400).json({ success: false, message: 'incidentId không hợp lệ' });
        }

        try {
            const list = await IncidentAttachmentService.listAttachments(incidentId, req.user);
            return res.status(200).json({
                success: true,
                count: list.length,
                data: list
            });
        } catch (error) {
            console.error('Lỗi danh sách bằng chứng:', error.message);
            const status = error.statusCode || 500;
            return res.status(status).json({
                success: false,
                message: error.message || 'Lỗi khi lấy danh sách bằng chứng'
            });
        }
    }

    /**
     * GET /api/incidents/:id/attachments/:attachmentId
     * Xem thông tin chi tiết của một tệp bằng chứng
     */
    static async getAttachmentById(req, res) {
        const incidentId = Number(req.params.id);
        const attachmentId = Number(req.params.attachmentId);

        if (!incidentId || !attachmentId) {
            return res.status(400).json({ success: false, message: 'Tham số không hợp lệ' });
        }

        try {
            const list = await IncidentAttachmentService.listAttachments(incidentId, req.user);
            const found = list.find(a => a.id === attachmentId);

            if (!found) {
                return res.status(404).json({
                    success: false,
                    message: `Không tìm thấy bằng chứng ID ${attachmentId} hoặc bạn không có quyền xem!`
                });
            }

            return res.status(200).json({
                success: true,
                data: found
            });
        } catch (error) {
            const status = error.statusCode || 500;
            return res.status(status).json({ success: false, message: error.message });
        }
    }

    /**
     * PATCH /api/incidents/:id/attachments/:attachmentId/approve
     * Phê duyệt bằng chứng hiện trường
     */
    static async approveAttachment(req, res) {
        const attachmentId = Number(req.params.attachmentId);
        if (!attachmentId || isNaN(attachmentId)) {
            return res.status(400).json({ success: false, message: 'attachmentId không hợp lệ' });
        }

        try {
            const result = await IncidentAttachmentService.approveAttachment({
                attachmentId,
                user: req.user
            });

            return res.status(200).json({
                success: true,
                message: 'Phê duyệt bằng chứng hiện trường thành công',
                data: result
            });
        } catch (error) {
            console.error('Lỗi phê duyệt bằng chứng:', error.message);
            const status = error.statusCode || 400;
            return res.status(status).json({
                success: false,
                message: error.message || 'Lỗi khi phê duyệt bằng chứng'
            });
        }
    }

    /**
     * PATCH /api/incidents/:id/attachments/:attachmentId/reject
     * Từ chối bằng chứng hiện trường kèm lý do
     */
    static async rejectAttachment(req, res) {
        const attachmentId = Number(req.params.attachmentId);
        const { reason } = req.body;

        if (!attachmentId || isNaN(attachmentId)) {
            return res.status(400).json({ success: false, message: 'attachmentId không hợp lệ' });
        }

        try {
            const result = await IncidentAttachmentService.rejectAttachment({
                attachmentId,
                reason,
                user: req.user
            });

            return res.status(200).json({
                success: true,
                message: 'Đã từ chối bằng chứng hiện trường thành công',
                data: result
            });
        } catch (error) {
            console.error('Lỗi từ chối bằng chứng:', error.message);
            const status = error.statusCode || 400;
            return res.status(status).json({
                success: false,
                message: error.message || 'Lỗi khi từ chối bằng chứng'
            });
        }
    }

    /**
     * GET /api/incidents/:id/attachments/:attachmentId/stream
     * Truyền tải (Streaming) tệp ảnh bằng chứng an toàn chống Path Traversal và Symlink
     */
    static async streamAttachment(req, res) {
        const incidentId = Number(req.params.id);
        const attachmentId = Number(req.params.attachmentId);

        if (!incidentId || !attachmentId) {
            return res.status(400).json({ success: false, message: 'Tham số không hợp lệ' });
        }

        try {
            const fileInfo = await IncidentAttachmentService.resolveSafeStreamPath({
                attachmentId,
                incidentId,
                user: req.user
            });

            // Thiết lập Header bảo mật theo tiêu chuẩn
            const safeBasename = path.basename(fileInfo.originalFilename).replace(/[^a-zA-Z0-9._-]/g, '_');
            res.setHeader('Content-Type', fileInfo.mimeType);
            res.setHeader('Content-Length', fileInfo.fileSize);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Content-Disposition', `inline; filename="${safeBasename}"`);
            res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');

            const readStream = fs.createReadStream(fileInfo.filePath);

            readStream.on('error', (streamErr) => {
                console.error('Lỗi luồng đọc ảnh:', streamErr);
                if (!res.headersSent) {
                    res.status(500).json({ success: false, message: 'Lỗi khi truyền tải tệp tin' });
                }
            });

            req.on('close', () => {
                readStream.destroy();
            });

            readStream.pipe(res);
        } catch (error) {
            console.error('Lỗi stream ảnh bằng chứng:', error.message);
            const status = error.statusCode || 500;
            return res.status(status).json({
                success: false,
                message: error.message || 'Không thể truy cập tệp bằng chứng'
            });
        }
    }
}

module.exports = IncidentAttachmentController;

