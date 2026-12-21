const express = require('express');
const router = express.Router();
const activityController = require('../controllers/activityController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Quản trị viên và Chủ thư viện xem toàn bộ nhật ký; Thủ thư xem nhật ký của mình và kho sách
router.get('/', authenticateToken, requireRole(['admin', 'owner', 'librarian']), activityController.getActivityLogs);

module.exports = router;
