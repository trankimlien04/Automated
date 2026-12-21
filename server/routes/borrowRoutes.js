const express = require('express');
const router = express.Router();
const borrowController = require('../controllers/borrowController');
const { authenticateToken, requireRole } = require('../middlewares/authMiddleware');

// Lấy danh sách / lịch sử mượn trả (độc giả chỉ xem được phiếu của chính mình)
router.get('/records', authenticateToken, borrowController.getBorrowRecords);

// Cho mượn sách (Thủ thư tại quầy hoặc Độc giả tự phục vụ)
router.post('/borrow', authenticateToken, borrowController.borrowBook);

// Borrow Requests (Đăng ký mượn online / Giỏ mượn sách có sẵn)
router.get('/requests', authenticateToken, borrowController.getBorrowRequests);
router.post('/requests', authenticateToken, borrowController.createBorrowRequest);
router.delete('/requests/:id', authenticateToken, borrowController.cancelBorrowRequest);
router.post('/requests/:id/fulfill', authenticateToken, requireRole(['librarian']), borrowController.fulfillBorrowRequest);

// Trả sách tại quầy (chỉ Thủ thư thực hiện)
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

// Trả nhiều sách cùng lúc trong 1 phiên tại quầy Thủ thư
router.post('/batch-return-preview', authenticateToken, requireRole(['librarian']), borrowController.previewBatchReturn);
router.post('/batch-return', authenticateToken, requireRole(['librarian']), borrowController.batchReturnBooks);


// Gia hạn thời gian mượn sách
router.post('/renew', authenticateToken, borrowController.renewBook);

// Lấy thông tin độc giả & phiếu nháp khi quét mã QR thẻ tại quầy (chỉ Thủ thư)
router.get('/reader-checkout-info/:cardNumber', authenticateToken, requireRole(['librarian']), borrowController.getReaderCheckoutInfo);

// Duyệt và chuyển đơn đặt trước thành phiếu mượn chính thức (chỉ Thủ thư)
router.post('/approve-reservation', authenticateToken, requireRole(['librarian']), borrowController.approveReservation);

// Tra cứu thông tin bản sao sách theo mã QR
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
