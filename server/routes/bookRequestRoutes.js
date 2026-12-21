const express = require('express');
const router = express.Router();
const bookRequestController = require('../controllers/bookRequestController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Người dùng đã đăng nhập được xem sơ đồ Phòng – Kệ – Ngăn đã được Chủ thư viện duyệt
router.get('/layout', authenticateToken, bookRequestController.getWarehouseLayout);

// Thủ thư (Người lập), Quản trị viên (Giám sát) và Chủ thư viện (Người duyệt) được xem danh sách đề xuất kho
router.get('/', authenticateToken, requireRole(['librarian', 'admin', 'owner']), bookRequestController.getBookRequests);

// Chỉ Thủ thư được lập phiếu đề xuất kho (Quản trị viên không can thiệp kho, Chủ thư viện duyệt)
router.post('/', authenticateToken, requireRole(['librarian']), bookRequestController.createBookRequest);

// Chỉ Chủ thư viện được duyệt/từ chối phiếu đề xuất kho (chặn tự duyệt trong controller)
router.patch('/:id/review', authenticateToken, requireRole(['owner']), bookRequestController.reviewBookRequest);

// Chỉ Thủ thư đã tạo phiếu mới được hủy phiếu đang chờ duyệt
router.patch('/:id/cancel', authenticateToken, requireRole(['librarian']), bookRequestController.cancelBookRequest);

module.exports = router;

