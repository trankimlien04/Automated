const express = require('express');
const router = express.Router();
const categoryController = require('../controllers/categoryController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

router.get('/', categoryController.getAllCategories);
router.get('/:id', categoryController.getCategoryById);
router.post('/', authenticateToken, requireRole(['librarian']), categoryController.createCategory);
router.put('/:id', authenticateToken, requireRole(['librarian']), categoryController.updateCategory);
router.delete('/:id', authenticateToken, requireRole(['librarian']), categoryController.deleteCategory);

module.exports = router;
