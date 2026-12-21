const express = require('express');
const router = express.Router();
const reportController = require('../controllers/reportController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Lấy số liệu tổng quan Dashboard (Quản trị viên, Thủ thư và Chủ thư viện)
router.get('/dashboard', authenticateToken, requireRole(['admin', 'librarian', 'owner']), reportController.getDashboardStats);

// Lấy dữ liệu báo cáo thống kê theo ngày, tuần, tháng, năm
router.get('/analytics', authenticateToken, requireRole(['admin', 'librarian', 'owner']), reportController.getAnalytics);

// Smart Restock & Demand Forecasting (Dự báo nhu cầu & Cảnh báo nhập sách bằng AI)
router.get('/demand-forecast', authenticateToken, requireRole(['admin', 'librarian', 'owner']), reportController.getDemandForecast);

module.exports = router;
