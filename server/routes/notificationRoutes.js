const express = require('express');
const router = express.Router();
const notificationController = require('../controllers/notificationController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Lấy toàn bộ thông báo của tài khoản đang đăng nhập
router.get('/', authenticateToken, notificationController.getNotifications);

// Đếm số thông báo chưa đọc
router.get('/unread-count', authenticateToken, notificationController.getUnreadCount);

// Đánh dấu tất cả thông báo là đã đọc
router.put('/read-all', authenticateToken, notificationController.markAllRead);

// Đánh dấu đã đọc nhiều thông báo cùng lúc
router.put('/batch-read', authenticateToken, notificationController.batchMarkRead);

// Xóa toàn bộ thông báo đã đọc
router.delete('/clear-read', authenticateToken, notificationController.clearReadNotifications);

// Xóa nhiều thông báo đã chọn cùng lúc
router.delete('/batch-delete', authenticateToken, notificationController.batchDelete);

// Xóa toàn bộ thông báo
router.delete('/delete-all', authenticateToken, notificationController.deleteAllNotifications);

// Chạy thủ công lượt quét nhắc hạn trả sách (Nhân sự / Chủ thư viện)
router.post('/trigger-reminders', authenticateToken, requireRole(['admin', 'librarian', 'owner']), notificationController.triggerManualReminders);

// Xem lịch sử gửi thông báo & Email đa kênh
router.get('/dispatch-history', authenticateToken, notificationController.getDispatchHistory);

// Cài đặt tùy chọn nhận biên lai mượn/trả qua Email của độc giả
router.get('/preferences', authenticateToken, notificationController.getNotificationPreferences);
router.put('/preferences', authenticateToken, notificationController.updateNotificationPreferences);

// Xem hoặc kiểm tra kết nối máy chủ gửi Email SMTP (chỉ Quản trị viên & Chủ thư viện)
router.get('/smtp-status', authenticateToken, requireRole(['admin', 'owner']), notificationController.getSmtpStatus);
router.post('/smtp-verify', authenticateToken, requireRole(['admin', 'owner']), notificationController.verifySmtpConnection);
router.put('/smtp-config', authenticateToken, requireRole(['admin', 'owner']), notificationController.updateSmtpConfig);
router.delete('/smtp-config', authenticateToken, requireRole(['admin', 'owner']), notificationController.resetSmtpConfig);

// Gửi thử 1 Email kiểm tra (chỉ Quản trị viên & Chủ thư viện)
router.post('/test-email', authenticateToken, requireRole(['admin', 'owner']), notificationController.testSendEmail);

// Phát thông báo chung hoặc gửi trực tiếp (Nhân sự / Chủ thư viện)
router.post('/broadcast', authenticateToken, requireRole(['admin', 'librarian', 'owner']), notificationController.broadcastNotification);

// Đánh dấu 1 thông báo cụ thể là đã đọc
router.put('/:id/read', authenticateToken, notificationController.markAsRead);

// Xóa 1 thông báo cụ thể
router.delete('/:id', authenticateToken, notificationController.deleteNotification);

module.exports = router;
