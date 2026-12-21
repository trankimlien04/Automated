const express = require('express');
const router = express.Router();
const reservationController = require('../controllers/reservationController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Lấy danh sách đặt trước sách (độc giả chỉ xem được đơn của chính mình)
router.get('/', authenticateToken, reservationController.getReservations);

// Tạo đơn đặt trước sách mới (độc giả, quản trị viên, thủ thư)
router.post('/', authenticateToken, reservationController.createReservation);

// Hủy đơn đặt trước sách
router.put('/:id/cancel', authenticateToken, reservationController.cancelReservation);
router.delete('/:id', authenticateToken, reservationController.cancelReservation);
router.delete('/:id/cancel', authenticateToken, reservationController.cancelReservation);

// Độc giả phản hồi nhận hoặc từ chối suất đặt trước khi sách đã về kho
router.post('/:id/respond', authenticateToken, reservationController.respondReservation);

// Hoàn tất giao sách đặt trước tại quầy (chỉ Thủ thư)
router.put('/:id/complete', authenticateToken, requireRole(['librarian']), reservationController.completeReservation);

module.exports = router;

