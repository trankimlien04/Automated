const express = require('express');
const router = express.Router();
const fineController = require('../controllers/fineController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Get violation & remediation ledger (all for staff, own for readers)
router.get('/', authenticateToken, fineController.getFines);

// Get evaluated circulation discipline status (OVERDUE / SUSPENDED / PENDING_REMEDIATION / ELIGIBLE)
router.get('/circulation-status', authenticateToken, fineController.getCirculationStatus);

// Report damaged/lost book incident awaiting physical remediation (Only Librarian at counter)
router.post('/incidents', authenticateToken, requireRole(['librarian']), fineController.reportBookIncident);

// Confirm physical remediation & re-evaluate reader circulation eligibility (Librarian / Owner)
router.put('/:id/resolve', authenticateToken, requireRole(['librarian', 'owner']), fineController.resolveViolation);

// Early unlock reader borrow rights by authorized staff (Librarian / Owner)
router.post('/readers/:id/early-unlock', authenticateToken, requireRole(['librarian', 'owner']), fineController.earlyUnlockReader);

module.exports = router;

