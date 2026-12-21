const express = require('express');
const router = express.Router();
const recommendationController = require('../controllers/recommendationController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Lấy danh sách gợi ý sách cá nhân hóa theo chế độ (kết hợp, nội dung, sở thích, thịnh hành, đánh giá cao)
router.get('/', authenticateToken, recommendationController.getRecommendations);

// Lấy sở thích đọc (thể loại & tác giả yêu thích) của độc giả
router.get('/preferences', authenticateToken, recommendationController.getUserPreferences);

// Lưu / cập nhật sở thích đọc (hỗ trợ bạn đọc mới chưa có lịch sử)
router.post('/preferences', authenticateToken, recommendationController.saveUserPreferences);

// Tìm các cuốn sách có nội dung tương tự bằng TF-IDF và Cosine Similarity
router.get('/similar/:bookId', authenticateToken, recommendationController.getSimilarBooks);

// Get co-borrowed books by bookId using Item-Based Collaborative Filtering ("Độc giả đọc sách này cũng thường đọc...")
router.get('/co-borrowed/:bookId', authenticateToken, recommendationController.getCoBorrowedBooks);

// Chạy đánh giá thực nghiệm thuật toán gợi ý (chỉ dành cho nhân sự quản lý)
router.get('/evaluation', authenticateToken, requireRole(['admin', 'librarian', 'owner']), recommendationController.getEvaluationMetrics);

// Lấy danh sách 8 nhóm tâm trạng & 3 mức thời lượng đọc
router.get('/moods', authenticateToken, recommendationController.getMoodOptions);

// Get reader personalized Reading DNA (Phase 5: DNA Đọc Sách)
router.get('/dna', authenticateToken, recommendationController.getUserReadingDNA);

// Lấy thống kê thể loại thịnh hành và xu hướng mượn thực tế của thư viện
router.get('/trending', authenticateToken, recommendationController.getTrendingInsights);

module.exports = router;
