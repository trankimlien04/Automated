const express = require('express');
const router = express.Router();
const borrowController = require('../controllers/borrowController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Get borrow records / history (available to everyone, but readers only see theirs)
router.get('/records', authenticateToken, borrowController.getBorrowRecords);

// Borrow a book (Librarian/Admin or Reader Self-Service)
router.post('/borrow', authenticateToken, borrowController.borrowBook);

// Borrow Requests (Đăng ký mượn online / Giỏ mượn sách có sẵn)
router.get('/requests', authenticateToken, borrowController.getBorrowRequests);
router.post('/requests', authenticateToken, borrowController.createBorrowRequest);
router.delete('/requests/:id', authenticateToken, borrowController.cancelBorrowRequest);
router.post('/requests/:id/fulfill', authenticateToken, requireRole(['librarian']), borrowController.fulfillBorrowRequest);

// Return a book (Only Librarian at counter) & Counter Return Session
router.post('/return', authenticateToken, requireRole(['librarian']), borrowController.returnBook);
router.post('/return-session', authenticateToken, requireRole(['librarian']), borrowController.returnCounterSession);

// Electronic Return Slips (Phiếu trả sách điện tử)
router.get('/return-slips/my-history', authenticateToken, borrowController.getMyReturnSlipsHistory);
router.get('/return-slips/list', authenticateToken, requireRole(['admin', 'librarian', 'owner']), borrowController.getReturnSlipsList);
router.get('/return-slips/:code', authenticateToken, borrowController.getReturnSlipByCode);

// Smart Book Drop 24/7 (Hòm trả sách tự động ngoài giờ: Kiosk Admin/Reader thả sách; Thủ thư kiểm kê đối soát)
router.post('/drop-box-return', authenticateToken, borrowController.dropBoxReturn);
router.post('/drop-box-scan', authenticateToken, requireRole(['librarian']), borrowController.scanDropBoxItem);
router.get('/drop-box-items', authenticateToken, requireRole(['librarian']), borrowController.getDropBoxItems);
router.post('/drop-box-audit', authenticateToken, requireRole(['librarian']), borrowController.auditDropBoxItem);
router.get('/drop-box-missing', authenticateToken, requireRole(['admin', 'librarian', 'owner']), borrowController.getDropBoxMissingIncidents);
router.post('/drop-box-missing/resolve', authenticateToken, requireRole(['librarian']), borrowController.resolveDropBoxMissingIncident);

// Official Borrow Slips & Verification Proofs (Phiếu mượn chính thức & Đối soát chứng từ)
router.get('/exit-passes/my-active', authenticateToken, borrowController.getMyActiveExitPass);
router.get('/exit-passes/my-history', authenticateToken, borrowController.getMyExitPassesHistory);
router.get('/exit-passes/active-list', authenticateToken, requireRole(['admin', 'librarian', 'owner']), borrowController.getActiveExitPassesList);
router.post('/exit-passes/verify', authenticateToken, requireRole(['admin', 'librarian', 'owner']), borrowController.verifyExitPass);
router.post('/exit-passes/clear', authenticateToken, requireRole(['librarian']), borrowController.clearExitPass);

// Batch Return Books (Librarian receives multiple books in 1 scan / 1 click)
router.post('/batch-return-preview', authenticateToken, requireRole(['librarian']), borrowController.previewBatchReturn);
router.post('/batch-return', authenticateToken, requireRole(['librarian']), borrowController.batchReturnBooks);


// Renew a book borrow record
router.post('/renew', authenticateToken, borrowController.renewBook);

// Get reader checkout info and pending requests when scanning Reader Card QR (Only Librarian)
router.get('/reader-checkout-info/:cardNumber', authenticateToken, requireRole(['librarian']), borrowController.getReaderCheckoutInfo);

// Approve and fulfill reservation into borrow record (Only Librarian)
router.post('/approve-reservation', authenticateToken, requireRole(['librarian']), borrowController.approveReservation);

// Check book copy information by QR code
router.get('/check-copy/:qrCode', authenticateToken, borrowController.checkBookCopy);

// Draft Borrow Bundle (Phiếu mượn nháp nhiều quyển & Mã QR duyệt nhanh)
router.post('/drafts', authenticateToken, borrowController.createBorrowDraft);
router.post('/drafts/scan-direct', authenticateToken, borrowController.addDirectCopyScan);
router.get('/drafts/my-active', authenticateToken, borrowController.getMyActiveDraft);
router.get('/drafts/pending-list', authenticateToken, requireRole(['librarian']), borrowController.getPendingDraftsList);
router.delete('/drafts/items/:itemId', authenticateToken, borrowController.removeDraftItem);
router.post('/drafts/items/:itemId/unverify', authenticateToken, borrowController.unverifyDraftItem);
router.get('/drafts/:code', authenticateToken, borrowController.getBorrowDraftByCode);
router.post('/drafts/:code/verify-copy', authenticateToken, borrowController.verifyDraftItemCopy);
router.post('/drafts/:code/approve', authenticateToken, requireRole(['librarian']), borrowController.approveBorrowDraft);
router.delete('/drafts/:id', authenticateToken, borrowController.cancelBorrowDraft);

module.exports = router;
