const express = require('express');
const router = express.Router();
const fineController = require('../controllers/fineController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Lấy danh sách vi phạm & khắc phục hiện vật (nhân sự xem hết, độc giả xem của mình)
router.get('/', authenticateToken, fineController.getFines);

// Kiểm tra trạng thái quyền mượn hiện tại (Quá hạn / Tạm ngưng / Chờ khắc phục / Đủ điều kiện)
router.get('/circulation-status', authenticateToken, fineController.getCirculationStatus);

// Ghi nhận sách hư hỏng/mất chờ khắc phục bằng sách thay thế (chỉ Thủ thư tại quầy)
router.post('/incidents', authenticateToken, requireRole(['librarian']), fineController.reportBookIncident);

// Xác nhận hoàn tất khắc phục hiện vật & đánh giá lại quyền mượn (Thủ thư / Chủ thư viện)
router.put('/:id/resolve', authenticateToken, requireRole(['librarian', 'owner']), fineController.resolveViolation);

// Mở khóa sớm quyền mượn cho độc giả (Thủ thư / Chủ thư viện)
router.post('/readers/:id/early-unlock', authenticateToken, requireRole(['librarian', 'owner']), fineController.earlyUnlockReader);

module.exports = router;

