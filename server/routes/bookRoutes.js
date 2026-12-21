const express = require('express');
const router = express.Router();
const bookController = require('../controllers/bookController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Lấy danh mục sách — mở cho mọi người dùng đã đăng nhập
router.get('/', authenticateToken, bookController.getAllBooks);

// Smart Shelf Inventory Audit (Kiểm kê kho sách nhanh bằng quét QR hàng loạt)
router.get('/shelf-audit/location', authenticateToken, requireRole(['librarian', 'admin', 'owner']), bookController.getShelfAuditData);
router.post('/shelf-audit/scan', authenticateToken, requireRole(['librarian']), bookController.scanCopyForShelfAudit);

router.get('/:id', authenticateToken, bookController.getBookById);

// Option 4 Risk-Based Warehouse Control:
// - Thủ thư được sửa trực tiếp thông tin cơ bản/vị trí sách (có ghi nhật ký)
// - Các thay đổi liên quan tài sản/số lượng bản sao sẽ tạo phiếu đề xuất chờ Chủ thư viện duyệt
// - Quản trị viên và Chủ thư viện không trực tiếp thay đổi tồn kho (trả về lỗi 403)
router.post('/import-batch', authenticateToken, requireRole(['librarian']), bookController.importBooksBatch);
router.post('/:id/restock', authenticateToken, requireRole(['librarian']), bookController.restockBookCopies);
router.post('/', authenticateToken, requireRole(['librarian']), bookController.createBook);
router.put('/:id', authenticateToken, requireRole(['librarian']), bookController.updateBook);
router.delete('/:id', authenticateToken, requireRole(['librarian']), bookController.deleteBook);

module.exports = router;
