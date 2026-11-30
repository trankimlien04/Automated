const express = require('express');
const router = express.Router();
const DropBoxIncidentController = require('../controllers/dropBoxIncidentController');
const IncidentAttachmentController = require('../controllers/incidentAttachmentController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// 1. Tạo hồ sơ sự cố mới (Thủ thư tác nghiệp đối soát / Chủ thư viện giám sát cấp cao)
router.post(
    '/',
    authenticateToken,
    requireRole(['librarian', 'owner']),
    DropBoxIncidentController.createIncident
);

// 2. Lấy danh sách hồ sơ sự cố (Tất cả authenticated user; reader chỉ thấy của chính mình)
router.get(
    '/',
    authenticateToken,
    DropBoxIncidentController.getIncidents
);

// 3. Xem chi tiết hồ sơ sự cố và nhật ký (Staff xem hết, reader xem của chính mình)
router.get(
    '/:id',
    authenticateToken,
    DropBoxIncidentController.getIncidentById
);

// 4. Phân công người thụ lý điều tra (Thủ thư / Chủ thư viện)
router.patch(
    '/:id/assign',
    authenticateToken,
    requireRole(['librarian', 'owner']),
    DropBoxIncidentController.assignIncident
);

// 5. Yêu cầu độc giả giải trình & Pause SLA nội bộ (Thủ thư / Chủ thư viện)
router.post(
    '/:id/request-reader-response',
    authenticateToken,
    requireRole(['librarian', 'owner']),
    DropBoxIncidentController.requestReaderResponse
);

// 6. Độc giả nộp giải trình & Resume SLA nội bộ (Độc giả chính chủ hoặc Thủ thư ghi nhận)
router.post(
    '/:id/reader-response',
    authenticateToken,
    DropBoxIncidentController.submitReaderResponse
);

// 7. Đóng hồ sơ sự cố / Kết luận xử lý phi tài chính (Thủ thư / Chủ thư viện)
router.post(
    '/:id/resolve',
    authenticateToken,
    requireRole(['librarian', 'owner']),
    DropBoxIncidentController.resolveIncident
);

// 8. Mở lại hồ sơ đã đóng (BẮT BUỘC CHỈ ADMIN HOẶC OWNER)
router.post(
    '/:id/reopen',
    authenticateToken,
    requireRole(['admin', 'owner']),
    DropBoxIncidentController.reopenIncident
);

// ============================================================================
// GIAI ĐOẠN 3.2.6: QUẢN LÝ BẰNG CHỨNG HIỆN TRƯỜNG & STREAMING AN TOÀN
// ============================================================================

// 9. Tải lên tệp bằng chứng hình ảnh (Staff hoặc Reader chính chủ)
router.post(
    '/:id/attachments',
    authenticateToken,
    IncidentAttachmentController.uploadAttachment
);

// 10. Liệt kê danh sách bằng chứng của một hồ sơ sự cố
router.get(
    '/:id/attachments',
    authenticateToken,
    IncidentAttachmentController.listAttachments
);

// 11. Xem chi tiết metadata của một tệp bằng chứng
router.get(
    '/:id/attachments/:attachmentId',
    authenticateToken,
    IncidentAttachmentController.getAttachmentById
);

// 12. Phê duyệt bằng chứng hiện trường (Thủ thư / Chủ thư viện)
router.patch(
    '/:id/attachments/:attachmentId/approve',
    authenticateToken,
    requireRole(['librarian', 'owner']),
    IncidentAttachmentController.approveAttachment
);

// 13. Từ chối bằng chứng hiện trường kèm lý do (Thủ thư / Chủ thư viện)
router.patch(
    '/:id/attachments/:attachmentId/reject',
    authenticateToken,
    requireRole(['librarian', 'owner']),
    IncidentAttachmentController.rejectAttachment
);

// 14. Truyền tải (Streaming) tệp ảnh bằng chứng an toàn
router.get(
    '/:id/attachments/:attachmentId/stream',
    authenticateToken,
    IncidentAttachmentController.streamAttachment
);

module.exports = router;

