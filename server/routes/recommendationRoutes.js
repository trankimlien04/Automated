const express = require('express');
const router = express.Router();
const recommendationController = require('../controllers/recommendationController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Get personalized recommendations with mode filter (hybrid, cbf, preferences, trending, top_rated)
router.get('/', authenticateToken, recommendationController.getRecommendations);

// Get reader preferences (favorite categories & authors) + all options for modal
router.get('/preferences', authenticateToken, recommendationController.getUserPreferences);

// Save / update reader preferences (Cold start & explicit user personalization)
router.post('/preferences', authenticateToken, recommendationController.saveUserPreferences);

// Get similar books by bookId using Content-Based TF-IDF Cosine Similarity
router.get('/similar/:bookId', authenticateToken, recommendationController.getSimilarBooks);

// Get co-borrowed books by bookId using Item-Based Collaborative Filtering ("Độc giả đọc sách này cũng thường đọc...")
router.get('/co-borrowed/:bookId', authenticateToken, recommendationController.getCoBorrowedBooks);

// Get offline algorithm evaluation metrics (Precision@K, Recall@K, Diversity, Coverage) - Staff/Management only
router.get('/evaluation', authenticateToken, requireRole(['admin', 'librarian', 'owner']), recommendationController.getEvaluationMetrics);

// Get available reading moods & duration options (Phase 5: Mood & Context)
router.get('/moods', authenticateToken, recommendationController.getMoodOptions);

// Get reader personalized Reading DNA (Phase 5: DNA Đọc Sách)
router.get('/dna', authenticateToken, recommendationController.getUserReadingDNA);

// Get real library trending genres and circulation analytics
router.get('/trending', authenticateToken, recommendationController.getTrendingInsights);

module.exports = router;
