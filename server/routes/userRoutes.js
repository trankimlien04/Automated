const express = require('express');
const router = express.Router();
const userController = require('../controllers/userController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// 1. Đường dẫn hồ sơ cá nhân (tất cả 4 vai trò đã đăng nhập)
router.get('/profile/me', authenticateToken, userController.getMyProfile);
router.put('/profile/me', authenticateToken, userController.updateMyProfile);
router.put('/profile/change-password', authenticateToken, userController.changePassword);

// 2. Đường dẫn quản lý tài khoản người dùng
// Lấy danh sách tài khoản (Quản trị viên, Thủ thư và Chủ thư viện)
router.get('/', authenticateToken, requireRole(['admin', 'librarian', 'owner']), userController.getAllUsers);

// Tạo tài khoản mới (Admin/Chủ thư viện tạo nhân sự hoặc độc giả; Thủ thư chỉ tạo độc giả tại quầy)
router.post('/', authenticateToken, requireRole(['admin', 'owner', 'librarian']), userController.createUser);

// Xem chi tiết tài khoản theo ID
router.get('/:id', authenticateToken, userController.getUserProfile);

// Cập nhật trạng thái — khóa, mở khóa hoặc duyệt tài khoản
router.put('/:id/status', authenticateToken, requireRole(['admin', 'librarian', 'owner']), userController.updateUserStatus);

// Gia hạn thời hạn thẻ thư viện của độc giả (mặc định +4 năm)
router.put('/:id/renew-card', authenticateToken, requireRole(['admin', 'librarian', 'owner']), userController.renewReaderCard);

module.exports = router;
