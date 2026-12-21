const express = require('express');
const router = express.Router();
const configController = require('../controllers/configController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Lấy nội quy thư viện công khai cho độc giả (dùng ở trang đăng nhập & hướng dẫn)
router.get('/public-rules', configController.getPublicReaderRules);

// Lấy toàn bộ cấu hình hệ thống (người dùng đã đăng nhập)
router.get('/', authenticateToken, configController.getConfigs);

// Lấy danh sách đề xuất thay đổi quy chế (Quản trị viên & Chủ thư viện)
router.get('/requests', authenticateToken, requireRole(['admin', 'owner']), configController.getConfigRequests);

// Gửi đề xuất thay đổi quy chế (chỉ Quản trị viên — Người lập)
router.post('/propose', authenticateToken, requireRole(['admin']), configController.proposeConfigChange);

// Duyệt / Từ chối đề xuất quy chế (chỉ Chủ thư viện — Người duyệt)
router.patch('/requests/:id/review', authenticateToken, requireRole(['owner']), configController.reviewConfigRequest);

// Tắt sửa trực tiếp để bắt buộc đi qua phê duyệt 2 cấp (Admin đề xuất -> Chủ thư viện duyệt)
router.put('/', authenticateToken, configController.updateConfigs);

module.exports = router;
