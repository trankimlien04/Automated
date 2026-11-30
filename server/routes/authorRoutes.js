const express = require('express');
const router = express.Router();
const authorController = require('../controllers/authorController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

router.get('/', authorController.getAllAuthors);
router.get('/:id', authorController.getAuthorById);
router.post('/', authenticateToken, requireRole(['librarian']), authorController.createAuthor);
router.put('/:id', authenticateToken, requireRole(['librarian']), authorController.updateAuthor);
router.delete('/:id', authenticateToken, requireRole(['librarian']), authorController.deleteAuthor);

module.exports = router;
