const db = require('../config/db');
const CirculationQuotaService = require('../services/circulationQuotaService');
const {
    notifyUser,
    notifyRoles,
    notifyAllStaff,
    getUserNotificationPreferences,
    dispatchReservationReadyNotification,
    dispatchSuspensionTransitionNotification,
} = require('../services/notificationService');
const {
    syncOverdueFines,
    calculateOverdue,
    applyLateReturnSuspension,
    getReaderCirculationStatus
} = require('../services/fineSyncService');
const { toLocalDateString } = require('../utils/dateUtils');
const { saveBase64ToDisk } = require('../utils/fileStorage');
const collaborativeEngine = require('../services/collaborativeEngine');

const isOperationalStaff = (role) => role === 'librarian';
const isDropBoxKioskStaff = (role) => role === 'admin' || role === 'librarian';
const isOwnerRole = (role) => role === 'owner';
const isNonCirculationRole = (role) => role === 'owner' || role === 'admin';

const assertCanMutateForReader = (user, ownerUserId, res, actionLabel = 'thực hiện thao tác này') => {
    if (isNonCirculationRole(user.role)) {
        const actorLabel = isOwnerRole(user.role) ? 'Chủ thư viện' : 'Quản trị viên IT';
        res.status(403).json({ message: `${actorLabel} chỉ giám sát/quản trị hệ thống, không ${actionLabel}.` });
        return false;
    }
    if (!isOperationalStaff(user.role) && Number(ownerUserId) !== Number(user.id)) {
        res.status(403).json({ message: `Bạn không có quyền ${actionLabel} cho độc giả khác.` });
        return false;
    }
    return true;
};

const extractBookCopyQr = (rawValue) => {
    let targetQr = (rawValue || '').toString().trim();
    if (targetQr.startsWith('{') && targetQr.endsWith('}')) {
        try {
            const parsed = JSON.parse(targetQr);
            targetQr = (parsed.bookQrCode || parsed.qrCode || parsed.copyQr || parsed.code || targetQr).toString().trim();
        } catch (e) {}
    }
    return targetQr;
};

const getCallerActiveBorrowCopies = async (userId) => {
    if (!userId) return [];
    const [rows] = await db.execute(
        `SELECT bc.qr_code, bc.book_id, b.title
         FROM borrow_records br
         JOIN book_copies bc ON br.book_copy_id = bc.id
         JOIN books b ON bc.book_id = b.id
         WHERE br.user_id = ? AND br.status = 'borrowing'`,
        [userId]
    );
    return rows || [];
};

const evaluateDropBoxEligibility = ({ copy, callerUser, ownActiveCopies = [] }) => {
    if (isOwnerRole(callerUser.role)) {
        return {
            eligible: false,
            httpStatus: 403,
            reason_code: 'FORBIDDEN_OWNER',
            reason: 'Chủ thư viện chỉ giám sát hệ thống, không thao tác trả sách qua Hòm 24/7.',
            suggested_qr_codes: [],
            same_book_qr_code: null,
        };
    }

    const title = copy.book_title || copy.title || 'Ấn phẩm';
    const bookId = Number(copy.book_real_id || copy.book_id);
    const isStaff = isDropBoxKioskStaff(callerUser.role);
    const ownQrs = ownActiveCopies.map((o) => o.qr_code);
    const sameBookOwn = ownActiveCopies.find((o) => Number(o.book_id) === bookId) || null;

    if (!copy.active_borrow_id) {
        let reason;
        if (!isStaff && sameBookOwn) {
            const copyStateLabel = copy.status === 'available' ? 'sẵn có trên kệ' : copy.status;
            reason = `Mã [${copy.qr_code}] là một bản sao khác của cuốn «${title}» (hiện đang "${copyStateLabel}"), không khớp với bản sao bạn đã mượn! Bản sao bạn đang giữ là: ${sameBookOwn.qr_code}.`;
        } else if (!isStaff && ownQrs.length > 0) {
            reason = `Bản sao sách [${copy.qr_code}] («${title}») hiện không có giao dịch mượn đang hoạt động. Sách bạn đang mượn gồm: ${ownQrs.join(', ')}.`;
        } else if (copy.status === 'available') {
            reason = `Bản sao sách [${copy.qr_code}] («${title}») hiện đang có sẵn trên kệ, không nằm trong giao dịch mượn nào.`;
        } else {
            reason = `Bản sao sách [${copy.qr_code}] («${title}») hiện ở trạng thái "${copy.status}", không hợp lệ để ghi nhận trả qua Hòm 24/7.`;
        }
        return {
            eligible: false,
            httpStatus: 400,
            reason_code: 'NOT_BORROWED',
            reason,
            suggested_qr_codes: isStaff ? [] : ownQrs,
            same_book_qr_code: isStaff ? null : (sameBookOwn?.qr_code || null),
        };
    }

    const borrowerId = Number(copy.borrower_user_id ?? copy.borrower_id);
    const isOwnLoan = borrowerId === Number(callerUser.id);
    if (!isStaff && !isOwnLoan) {
        let reason;
        if (sameBookOwn) {
            reason = `Mã bản sao [${copy.qr_code}] («${title}») đang thuộc giao dịch của độc giả khác, không phải bản sao bạn đang mượn! Bản sao của bạn là: ${sameBookOwn.qr_code}.`;
        } else if (ownQrs.length > 0) {
            reason = `Mã bản sao [${copy.qr_code}] («${title}») không thuộc danh sách sách bạn đang mượn. Sách bạn đang mượn gồm: ${ownQrs.join(', ')}.`;
        } else {
            reason = `Mã bản sao [${copy.qr_code}] («${title}») không thuộc danh sách sách bạn đang mượn.`;
        }
        return {
            eligible: false,
            httpStatus: 403,
            reason_code: 'NOT_OWN_LOAN',
            reason,
            suggested_qr_codes: ownQrs,
            same_book_qr_code: sameBookOwn?.qr_code || null,
        };
    }

    const alreadyPending = Boolean(
        copy.is_drop_box_pending ||
        copy.borrow_status === 'returned_drop_box' ||
        copy.active_borrow_status === 'returned_drop_box' ||
        copy.drop_box_status === 'pending_audit'
    );
    if (alreadyPending) {
        const droppedTimeText = copy.drop_box_at
            ? ` lúc ${new Date(copy.drop_box_at).toLocaleString('vi-VN')}`
            : '';
        return {
            eligible: false,
            httpStatus: 400,
            reason_code: 'ALREADY_IN_DROP_BOX',
            reason: `Cuốn sách «${title}» (${copy.qr_code}) đã được ghi nhận thả vào Hòm trả 24/7${droppedTimeText} và đang chờ thủ thư đối soát!`,
            suggested_qr_codes: [],
            same_book_qr_code: null,
        };
    }

    return {
        eligible: true,
        httpStatus: 200,
        reason_code: 'OK',
        reason: isStaff
            ? 'Bản sao đang được mượn — Sẵn sàng ghi nhận trả Hòm 24/7.'
            : 'Khớp bản sao sách bạn đang mượn — Hợp lệ để trả qua Hòm 24/7.',
        suggested_qr_codes: [],
        same_book_qr_code: null,
    };
};

// Hàm hỗ trợ tìm độc giả theo mọi định dạng: mã QR / mã thẻ / ID / Email / số điện thoại
const findUserByAnyCode = async (code) => {
    let raw = (code || '').toString().trim();
    if (!raw) return null;

    // 0. Nếu rõ ràng là mã sách thì từ chối ngay
    if (raw.startsWith('QR-BK-') || raw.startsWith('BK-') || raw.startsWith('BOOK-') || raw.startsWith('LIB-BK-') || raw.includes('-BK-')) {
        return null;
    }

    // 1. Nếu chuỗi có định dạng JSON
    if (raw.startsWith('{') && raw.endsWith('}')) {
        try {
            const p = JSON.parse(raw);
            raw = (p.cardNumber || p.card_number || p.ticketCode || p.ticket_code || p.ticketQrCode || p.code || p.qrCode || raw).toString().trim();
        } catch (e) {}
    }

    // Kiểm tra lại sau khi giải mã JSON
    if (raw.startsWith('QR-BK-') || raw.startsWith('BK-') || raw.startsWith('BOOK-') || raw.startsWith('LIB-BK-') || raw.includes('-BK-')) {
        return null;
    }

    // 2. Tìm trực tiếp theo mã thẻ, email hoặc số điện thoại
    let [users] = await db.execute(
        'SELECT * FROM users WHERE card_number = ? OR email = ? OR phone = ?',
        [raw, raw, raw]
    );
    if (users.length > 0) return { user: users[0], targetResId: null, rawCode: raw };

    // 3. Pure numeric string -> search by id
    if (/^\d+$/.test(raw)) {
        [users] = await db.execute('SELECT * FROM users WHERE id = ?', [parseInt(raw, 10)]);
        if (users.length > 0) return { user: users[0], targetResId: null, rawCode: raw };
    }

    // 4. Định dạng mã phiếu đặt trước: TICKET-RES-123, TICKET-123, RESV-123, RES-123
    const ticketMatch = raw.match(/^(?:TICKET-RES-|TICKET-|RESV-|RES-)(\d+)$/i);
    if (ticketMatch) {
        const resId = parseInt(ticketMatch[1], 10);
        const [resvs] = await db.execute('SELECT user_id, id FROM reservations WHERE id = ?', [resId]);
        if (resvs.length > 0) {
            [users] = await db.execute('SELECT * FROM users WHERE id = ?', [resvs[0].user_id]);
            if (users.length > 0) return { user: users[0], targetResId: resvs[0].id, rawCode: raw };
        }
    }

    // 5. Mã thẻ có tiền tố (LIB-RD-000005, LIB-RD-5, RD-5, USER-5, UID-5)
    const cardMatch = raw.match(/^(?:LIB-RD-|LIB-AD-|LIB-LB-|LIB-OW-|RD-|USER-|UID-)(\d+)$/i);
    if (cardMatch) {
        const uid = parseInt(cardMatch[1], 10);
        [users] = await db.execute('SELECT * FROM users WHERE id = ? OR card_number = ?', [uid, raw]);
        if (users.length > 0) {
            // Tự động điền bổ sung mã thẻ nếu còn trống
            if (!users[0].card_number) {
                await db.execute('UPDATE users SET card_number = ? WHERE id = ?', [raw, users[0].id]);
                users[0].card_number = raw;
            }
            return { user: users[0], targetResId: null, rawCode: raw };
        }
    }

    // 6. Định dạng Phiếu mượn nháp hoặc Phiếu mượn chính thức (DRAFT-BRW-..., PM-BRW-...)
    if (raw.startsWith('DRAFT-BRW-') || raw.startsWith('DRAFT-') || raw.startsWith('PM-BRW-') || raw.startsWith('PASS-EXP-')) {
        const draftLookup = raw.replace(/^PM-BRW-/i, 'DRAFT-BRW-');
        const [drafts] = await db.execute('SELECT user_id, draft_code, id FROM borrow_drafts WHERE draft_code = ? OR draft_code = ?', [raw, draftLookup]);
        if (drafts.length > 0) {
            [users] = await db.execute('SELECT * FROM users WHERE id = ?', [drafts[0].user_id]);
            if (users.length > 0) return { user: users[0], targetResId: null, targetDraftCode: drafts[0].draft_code, draftId: drafts[0].id, rawCode: raw };
        }
        const [passes] = await db.execute('SELECT user_id, pass_code FROM exit_passes WHERE pass_code = ?', [raw]);
        if (passes.length > 0) {
            [users] = await db.execute('SELECT * FROM users WHERE id = ?', [passes[0].user_id]);
            if (users.length > 0) return { user: users[0], targetResId: null, rawCode: raw };
        }
    }

    return null;
};

// Hàm kiểm tra toàn bộ quy chế mượn sách (kỷ luật đa nguyên nhân không thu tiền phạt)
const checkBorrowEligibility = async (userId, additionalCount = 1, connection = null) => {
    return CirculationQuotaService.checkBorrowEligibility(userId, additionalCount, connection);
};

// Dọn dẹp toàn bộ suất giữ chỗ đã hết hạn (phiếu nháp, yêu cầu mượn, đặt trước)
const cleanupAllExpiredHolds = async () => {
    try {
        // 1. Dọn yêu cầu mượn online đã quá hạn 24 giờ
        const [expiredReqs] = await db.execute(`
            SELECT brq.id, brq.user_id, brq.book_id, b.title as book_title
            FROM borrow_requests brq
            JOIN books b ON brq.book_id = b.id
            WHERE brq.status = 'pending' AND brq.expires_at IS NOT NULL AND brq.expires_at < NOW()
        `);
        for (const reqItem of expiredReqs) {
            const [updReq] = await db.execute('UPDATE borrow_requests SET status = "expired" WHERE id = ? AND status = "pending"', [reqItem.id]);
            if (!updReq || updReq.affectedRows === 0) continue;
            await db.execute('UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?', [reqItem.book_id]);
            await db.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "warning")',
                [
                    reqItem.user_id,
                    'Hết hạn giữ chỗ mượn sách online',
                    `Thời hạn giữ chỗ 24 giờ cho cuốn sách "${reqItem.book_title}" đã hết. Bản sao sách đã được đưa trở lại kho thư viện cho các bạn đọc khác.`
                ]
            );
        }

        // 2. Dọn phiếu mượn nháp đã quá hạn 24 giờ
        const [expiredDrafts] = await db.execute(`
            SELECT d.id, d.user_id, d.draft_code
            FROM borrow_drafts d
            WHERE d.status = 'pending' AND d.expires_at < NOW()
        `);
        for (const draft of expiredDrafts) {
            const [updDraft] = await db.execute('UPDATE borrow_drafts SET status = "expired" WHERE id = ? AND status = "pending"', [draft.id]);
            if (!updDraft || updDraft.affectedRows === 0) continue;
            const [items] = await db.execute('SELECT book_id FROM borrow_draft_items WHERE draft_id = ? AND status = "pending"', [draft.id]);
            await db.execute('UPDATE borrow_draft_items SET status = "unavailable" WHERE draft_id = ? AND status = "pending"', [draft.id]);
            for (const it of items) {
                // Hủy / hết hạn phiếu đặt trước liên kết nếu có (tránh bước 3 xử lý lặp và cộng 2 lần)
                await db.execute('UPDATE reservations SET status = "expired" WHERE user_id = ? AND book_id = ? AND status IN ("accepted", "ready")', [draft.user_id, it.book_id]);

                // Chuyển quyền ưu tiên cho bạn đọc tiếp theo trong hàng đợi nếu có
                const [nextWaiters] = await db.execute(
                    'SELECT r.id, r.user_id, u.full_name FROM reservations r JOIN users u ON r.user_id = u.id WHERE r.book_id = ? AND r.status IN ("waiting", "pending") ORDER BY r.reservation_date ASC LIMIT 1',
                    [it.book_id]
                );
                if (nextWaiters.length > 0) {
                    const nextUser = nextWaiters[0];
                    const holdExpiresAt = new Date(Date.now() + 48 * 3600 * 1000);
                    await db.execute(
                        'UPDATE reservations SET status = "accepted", notified_at = NOW(), expires_at = ? WHERE id = ?',
                        [holdExpiresAt, nextUser.id]
                    );
                    const { ensureDraftForAcceptedReservation } = require('./reservationController');
                    const { draftCode } = await ensureDraftForAcceptedReservation(
                        db,
                        nextUser.user_id,
                        it.book_id,
                        `Tự động tạo từ Đặt trước sách #RES-${nextUser.id}`,
                        holdExpiresAt
                    );
                    const [bkRows] = await db.execute('SELECT title, location FROM books WHERE id = ? LIMIT 1', [it.book_id]);
                    await dispatchReservationReadyNotification({
                        userId: nextUser.user_id,
                        reservationId: nextUser.id,
                        bookTitle: bkRows[0]?.title || 'Tài liệu thư viện',
                        location: bkRows[0]?.location || null,
                        expiresAt: holdExpiresAt,
                        inAppMessage: `Người giữ chỗ trước đã hết hạn lấy sách. Hệ thống đã tự động giữ suất ưu tiên 48 giờ và cấp sẵn mã QR nhận sách (${draftCode}) cho bạn. Hãy đến đúng kệ lấy sách và mang ra quầy cho Thủ thư quét QR nhận sách nhé!`,
                    });
                } else {
                    await db.execute('UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?', [it.book_id]);
                }
            }
            await db.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "warning")',
                [
                    draft.user_id,
                    'Phiếu mượn online đã hết hạn 24h',
                    `Thời hạn 24 giờ cho phiếu mượn online ${draft.draft_code} đã hết. Suất giữ sách đã được giải phóng cho bạn đọc khác.`
                ]
            );
        }

        // 3. Cleanup expired reservations (cả notified 48h và accepted/ready 24h)
        const [expiredResvs] = await db.execute(`
            SELECT r.id, r.user_id, r.book_id, r.status, b.title as book_title
            FROM reservations r
            JOIN books b ON r.book_id = b.id
            WHERE r.status IN ('notified', 'accepted', 'ready') AND r.expires_at IS NOT NULL AND r.expires_at < NOW()
        `);
        for (const resv of expiredResvs) {
            const [updResv] = await db.execute(
                'UPDATE reservations SET status = "expired" WHERE id = ? AND status IN ("notified", "accepted", "ready")',
                [resv.id]
            );
            if (!updResv || updResv.affectedRows === 0) continue;

            // Hủy item trong phiếu nháp nếu có
            await db.execute(`
                UPDATE borrow_draft_items di
                JOIN borrow_drafts d ON di.draft_id = d.id
                SET di.status = "unavailable"
                WHERE d.user_id = ? AND di.book_id = ? AND di.status = "pending"
            `, [resv.user_id, resv.book_id]);

            const [nextWaiters] = await db.execute(
                'SELECT r.id, r.user_id, u.full_name FROM reservations r JOIN users u ON r.user_id = u.id WHERE r.book_id = ? AND r.status IN ("waiting", "pending") ORDER BY r.reservation_date ASC LIMIT 1',
                [resv.book_id]
            );
            if (nextWaiters.length > 0) {
                const nextUser = nextWaiters[0];
                const holdExpiresAt = new Date(Date.now() + 48 * 3600 * 1000);
                await db.execute(
                    'UPDATE reservations SET status = "accepted", notified_at = NOW(), expires_at = ? WHERE id = ?',
                    [holdExpiresAt, nextUser.id]
                );
                const { ensureDraftForAcceptedReservation } = require('./reservationController');
                const { draftCode } = await ensureDraftForAcceptedReservation(
                    db,
                    nextUser.user_id,
                    resv.book_id,
                    `Tự động tạo từ Đặt trước sách #RES-${nextUser.id}`,
                    holdExpiresAt
                );
                await dispatchReservationReadyNotification({
                    userId: nextUser.user_id,
                    reservationId: nextUser.id,
                    bookTitle: resv.book_title,
                    expiresAt: holdExpiresAt,
                    inAppMessage: `Cuốn sách "${resv.book_title}" bạn đặt trước đã có sẵn tại thư viện (người giữ chỗ trước đã hết hạn). Hệ thống đã tự động giữ suất 48 giờ và cấp sẵn mã QR nhận sách (${draftCode}). Hãy đến kệ lấy sách và mang ra quầy cho Thủ thư quét QR nhé!`,
                });
            } else {
                await db.execute('UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?', [resv.book_id]);
            }
        }
    } catch (e) {
        console.error('Lỗi khi dọn dẹp các yêu cầu/phiếu giữ chỗ hết hạn:', e);
    }
};

const cleanupExpiredBorrowRequests = cleanupAllExpiredHolds;

// Helper: Giữ nguyên trạng thái book_copy_id = NULL khi mới đăng ký online để độc giả tự đến kệ lấy sách và Quét Tem Sách Tại Kệ (Bước 2)
const autoLockCopiesForPendingDrafts = async (_targetDraftId = null) => {
    return;
};

// Central Helper: Lấy danh sách bạn đọc đang giữ chỗ hợp lệ cho 1 đầu sách (từ drafts, requests, reservations)
const getActiveHoldsForBook = async (bookId) => {
    await cleanupAllExpiredHolds();
    await autoLockCopiesForPendingDrafts();

    // 1. Holds từ borrow_drafts (Mượn Online - Giữ chỗ 24h & QR code)
    const [draftHolds] = await db.execute(`
        SELECT d.id as hold_id, 'draft' as hold_type, d.draft_code, d.user_id,
               di.id as item_id, di.book_copy_id, bc.qr_code as copy_qr_code,
               d.created_at, d.expires_at,
               GREATEST(1, TIMESTAMPDIFF(HOUR, NOW(), d.expires_at)) as time_left_hours,
               u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.email as reader_email
        FROM borrow_draft_items di
        JOIN borrow_drafts d ON di.draft_id = d.id
        JOIN users u ON d.user_id = u.id
        LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
        WHERE di.book_id = ? AND d.status = 'pending' AND di.status = 'pending' AND d.expires_at > NOW()
        ORDER BY d.created_at ASC
    `, [bookId]);

    // 2. Holds từ borrow_requests (Yêu cầu giữ chỗ mượn online)
    const [reqHolds] = await db.execute(`
        SELECT brq.id as hold_id, 'request' as hold_type, NULL as draft_code, brq.user_id,
               NULL as item_id, NULL as book_copy_id, NULL as copy_qr_code,
               brq.request_date as created_at, brq.expires_at,
               GREATEST(1, IFNULL(TIMESTAMPDIFF(HOUR, NOW(), IFNULL(brq.expires_at, DATE_ADD(brq.request_date, INTERVAL 24 HOUR))), 24)) as time_left_hours,
               u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.email as reader_email
        FROM borrow_requests brq
        JOIN users u ON brq.user_id = u.id
        WHERE brq.book_id = ? AND brq.status = 'pending' AND (brq.expires_at IS NULL OR brq.expires_at > NOW())
        ORDER BY brq.request_date ASC
    `, [bookId]);

    // 3. Holds từ reservations (Đặt trước đã có thông báo nhận sách)
    const [resvHolds] = await db.execute(`
        SELECT r.id as hold_id, 'reservation' as hold_type, CONCAT('TICKET-RES-', r.id) as draft_code, r.user_id,
               NULL as item_id, NULL as book_copy_id, NULL as copy_qr_code,
               r.reservation_date as created_at, r.expires_at,
               GREATEST(1, IFNULL(TIMESTAMPDIFF(HOUR, NOW(), IFNULL(r.expires_at, DATE_ADD(r.notified_at, INTERVAL 48 HOUR))), 48)) as time_left_hours,
               u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.email as reader_email
        FROM reservations r
        JOIN users u ON r.user_id = u.id
        WHERE r.book_id = ? AND r.status IN ('notified', 'ready', 'accepted') AND (r.expires_at IS NULL OR r.expires_at > NOW())
        ORDER BY r.reservation_date ASC
    `, [bookId]);

    // Hợp nhất và deduplicate theo user_id
    const userMap = new Map();
    for (const h of [...draftHolds, ...reqHolds, ...resvHolds]) {
        if (!userMap.has(h.user_id)) {
            userMap.set(h.user_id, h);
        } else {
            const existing = userMap.get(h.user_id);
            if (!existing.book_copy_id && h.book_copy_id) {
                userMap.set(h.user_id, h);
            }
        }
    }

    return Array.from(userMap.values());
};

exports.borrowBook = async (req, res) => {
    let { readerCardNumber, bookQrCode, ticketCode, qrCode } = req.body;
    const callerId = req.user.id;
    const callerRole = req.user.role;

    if (isNonCirculationRole(callerRole)) {
        const actorLabel = isOwnerRole(callerRole) ? 'Chủ thư viện' : 'Quản trị viên IT';
        return res.status(403).json({
            message: `${actorLabel} chỉ giám sát/quản trị hệ thống, không trực tiếp thực hiện giao dịch mượn sách tại quầy.`
        });
    }

    try {
        // Nếu truyền vào 1 mã QR tổng hợp duy nhất
        const singleCode = ticketCode || qrCode || readerCardNumber || bookQrCode;
        
        // -------------------------------------------------------------
        // TRƯỜNG HỢP 1: QUÉT 1 CHẠM MÃ PHIẾU ĐẶT TRƯỚC ONLINE (TICKET-RES-123 hoặc TICKET-123)
        // -------------------------------------------------------------
        if (typeof singleCode === 'string' && (singleCode.startsWith('TICKET-RES-') || singleCode.startsWith('TICKET-'))) {
            if (!isOperationalStaff(callerRole)) {
                return res.status(403).json({
                    message: 'Chỉ Thủ thư hoặc Quản trị viên mới có quyền quét duyệt phiếu nhận sách đặt trước tại quầy!'
                });
            }
            const resId = parseInt(singleCode.replace('TICKET-RES-', '').replace('TICKET-', ''));
            if (!resId) {
                return res.status(400).json({ message: 'Mã phiếu nhận sách không hợp lệ' });
            }

            const [reservations] = await db.execute(`
                SELECT r.*, u.id as u_id, u.full_name, u.card_number, u.status as user_status,
                       b.id as book_id, b.title, b.available_copies
                FROM reservations r
                JOIN users u ON r.user_id = u.id
                JOIN books b ON r.book_id = b.id
                WHERE r.id = ?
            `, [resId]);

            if (reservations.length === 0) {
                return res.status(404).json({ message: 'Không tìm thấy phiếu đặt mượn sách này' });
            }
            const resv = reservations[0];

            if (resv.status === 'completed' || resv.status === 'fulfilled') {
                return res.status(400).json({ message: 'Phiếu mượn này đã được xử lý nhận sách trước đó' });
            }
            if (resv.status === 'cancelled') {
                return res.status(400).json({ message: 'Phiếu mượn này đã bị hủy' });
            }
            if (!['accepted', 'ready'].includes(resv.status)) {
                return res.status(400).json({
                    message: `Phiếu đặt trước #${resv.id} đang ở trạng thái "${resv.status}", chưa ở trạng thái hợp lệ để giao sách (chỉ chấp nhận accepted hoặc ready)!`
                });
            }
            if (resv.expires_at && new Date(resv.expires_at).getTime() <= Date.now()) {
                return res.status(400).json({
                    message: `Phiếu đặt trước #${resv.id} đã hết thời hạn giữ sách (${new Date(resv.expires_at).toLocaleString('vi-VN')}), không thể giao sách!`
                });
            }

            // Kiểm tra quy chế mượn (Eligibility)
            const eligibility = await checkBorrowEligibility(resv.u_id);
            if (!eligibility.allowed) {
                return res.status(400).json({ message: eligibility.message });
            }

            // Tìm một bản sao đang sẵn sàng của đầu sách này
            const [availableCopies] = await db.execute(
                'SELECT * FROM book_copies WHERE book_id = ? AND status = "available" LIMIT 1',
                [resv.book_id]
            );

            if (availableCopies.length === 0) {
                return res.status(400).json({ message: `Đầu sách "${resv.title}" hiện tại không còn bản sao nào sẵn có trong kho` });
            }
            const copy = availableCopies[0];
            const maxBorrowDays = eligibility.maxBorrowDays;

            const dueDate = new Date();
            dueDate.setDate(dueDate.getDate() + maxBorrowDays);

            const connection = await db.getConnection();
            await connection.beginTransaction();
            try {
                // Khóa bi quan độc giả và kiểm tra lại hạn ngạch trong transaction (GĐ3.3 Quota Concurrency Guard)
                await connection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [resv.u_id]);
                const quotaCheck = await CirculationQuotaService.validateBorrowEligibility(resv.u_id, 1, eligibility.maxBooks || 5, connection);
                if (!quotaCheck.eligible) {
                    await connection.rollback();
                    return res.status(400).json({ message: quotaCheck.reason });
                }

                // Tạo bản ghi phiếu mượn
                await connection.execute(
                    'INSERT INTO borrow_records (user_id, book_copy_id, due_date, status, processed_by) VALUES (?, ?, ?, "borrowing", ?)',
                    [resv.u_id, copy.id, toLocalDateString(dueDate), callerId]
                );

                // Cập nhật trạng thái bản sao sách
                await connection.execute(
                    'UPDATE book_copies SET status = "borrowed" WHERE id = ?',
                    [copy.id]
                );

                // Không trừ lại books.available_copies cho phiếu đặt trước (đã trừ tạm giữ khi chuyển lượt notified)

                // Cập nhật đơn đặt trước sang trạng thái đã hoàn tất
                await connection.execute(
                    'UPDATE reservations SET status = "completed" WHERE id = ?',
                    [resv.id]
                );
                // Đồng bộ đóng mọi yêu cầu mượn online, phiếu nháp liên kết và đặt trước cùng đầu sách của độc giả này
                await connection.execute(
                    'UPDATE borrow_requests SET status = "borrowed" WHERE user_id = ? AND book_id = ? AND status = "pending"',
                    [resv.u_id, resv.book_id]
                );
                await connection.execute(
                    `UPDATE borrow_draft_items di
                     JOIN borrow_drafts d ON di.draft_id = d.id
                     SET di.status = 'borrowed', di.book_copy_id = COALESCE(di.book_copy_id, ?)
                     WHERE d.user_id = ? AND di.book_id = ? AND d.status = 'pending' AND di.status = 'pending'`,
                    [copy.id, resv.u_id, resv.book_id]
                );
                await connection.execute(
                    'UPDATE reservations SET status = "completed" WHERE user_id = ? AND book_id = ? AND status IN ("pending", "accepted", "ready")',
                    [resv.u_id, resv.book_id]
                );

                // Ghi nhật ký hoạt động
                await connection.execute(
                    'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
                    [callerId, 'BORROW', 'borrow_records', copy.id, `Xử lý phiếu QR Online #${resv.id}: Độc giả ${resv.full_name} nhận sách ${resv.title}`]
                );

                // Gửi thông báo cho độc giả
                await connection.execute(
                    'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                    [
                        resv.u_id,
                        'Đã nhận sách tại quầy',
                        `Bạn đã nhận thành công cuốn sách "${resv.title}" (Mã bản sao: ${copy.qr_code}). Hạn trả sách: ${dueDate.toLocaleDateString('vi-VN')}. Vui lòng hoàn trả đúng hạn.`
                    ]
                );

                // Gửi thông báo cho toàn bộ nhân sự (Thủ thư, Quản trị viên, Chủ thư viện)
                await notifyAllStaff(
                    'Độc giả nhận sách qua mã QR',
                    `Độc giả ${resv.full_name} (${resv.card_number || 'ID: #' + resv.u_id}) vừa nhận cuốn "${resv.title}" (Mã bản sao: ${copy.qr_code}). Hạn trả: ${dueDate.toLocaleDateString('vi-VN')}.`,
                    'info'
                );

                await connection.commit();
                return res.status(200).json({
                    message: `Xác nhận trao sách thành công cho độc giả ${resv.full_name}!`,
                    data: {
                        readerName: resv.full_name,
                        cardNumber: resv.card_number,
                        bookTitle: resv.title,
                        copyQr: copy.qr_code,
                        dueDate: dueDate.toLocaleDateString('vi-VN')
                    }
                });
            } catch (err) {
                await connection.rollback();
                throw err;
            } finally {
                connection.release();
            }
        }

        // -------------------------------------------------------------
        // TRƯỜNG HỢP 2: ĐỘC GIẢ TỰ QUÉT MÃ QR BẢN SAO SÁCH
        // -------------------------------------------------------------
        if (callerRole === 'reader') {
            const targetQr = bookQrCode || singleCode;
            if (!targetQr) {
                return res.status(400).json({ message: 'Vui lòng quét mã QR trên cuốn sách để tự mượn' });
            }

            // Kiểm tra quy chế mượn (Eligibility)
            const eligibility = await checkBorrowEligibility(callerId);
            if (!eligibility.allowed) {
                return res.status(400).json({ message: eligibility.message });
            }
            const user = eligibility.user;
            const maxBorrowDays = eligibility.maxBorrowDays;

            // Tìm bản sao sách kèm kiểm tra xem có đang được mượn không
            const [copies] = await db.execute(`
                SELECT bc.*, b.title, b.id as book_real_id, b.available_copies,
                       br.id as active_borrow_id, br.user_id as borrower_user_id, br.due_date,
                       u.full_name as borrower_name, u.card_number as borrower_card_number
                FROM book_copies bc 
                JOIN books b ON bc.book_id = b.id 
                LEFT JOIN borrow_records br ON bc.id = br.book_copy_id AND br.status = 'borrowing'
                LEFT JOIN users u ON br.user_id = u.id
                WHERE bc.qr_code = ? AND COALESCE(b.status, 'active') = 'active'
            `, [targetQr]);
            if (copies.length === 0) {
                return res.status(404).json({ message: 'Không tìm thấy mã sách này trong hệ thống' });
            }
            const copy = copies[0];

            if (copy.status !== 'available' || copy.active_borrow_id) {
                const statusLabel = copy.active_borrow_id || copy.status === 'borrowed'
                    ? 'ĐANG ĐƯỢC MƯỢN'
                    : copy.status === 'damaged'
                        ? 'ĐANG BỊ HƯ HỎNG'
                        : copy.status === 'lost'
                            ? 'ĐÃ BÁO MẤT'
                            : `KHÔNG KHẢ DỤNG (${copy.status})`;
                const bText = (copy.active_borrow_id && copy.borrower_name) ? `bởi bạn đọc "${copy.borrower_name}" (${copy.borrower_card_number || '---'})` : '';
                const dDate = (copy.active_borrow_id && copy.due_date) ? ` (Hạn trả: ${new Date(copy.due_date).toLocaleDateString('vi-VN')})` : '';
                return res.status(400).json({ 
                    message: `Bản sao sách [${copy.qr_code}] của cuốn «${copy.title}» hiện ${statusLabel} ${bText}${dDate}! Bạn vui lòng chọn cuốn sách khác trên kệ.` 
                });
            }

            // KIỂM TRA ĐẦU SÁCH CÓ ĐANG BỊ GIỮ CHỖ ONLINE 24H KHÔNG:
            const activeHolds = await getActiveHoldsForBook(copy.book_real_id);
            const myHold = activeHolds.find(h => h.user_id === user.id);
            const isCurrentUserHolding = Boolean(myHold);
            const otherHolds = activeHolds.filter(h => h.user_id !== user.id);

            // Nếu chính độc giả này đang có Phiếu mượn nháp khóa riêng 1 bản sao khác (VD: khóa QR-BK-11-2 nhưng lại quét QR-BK-11-1)
            if (myHold && myHold.book_copy_id && myHold.book_copy_id !== copy.id) {
                return res.status(400).json({
                    message: `⛔ SAI BẢN SAO ĐÃ KHÓA 24H: Phiếu mượn nháp của bạn đang khóa giữ riêng cố định bản sao [${myHold.copy_qr_code || '#' + myHold.book_copy_id}] cho cuốn «${copy.title}», không phải mã [${copy.qr_code}]. Vui lòng lấy đúng bản sao [${myHold.copy_qr_code || '#' + myHold.book_copy_id}]!`
                });
            }

            // Kiểm tra xem bản sao này có đang bị bạn đọc khác giữ riêng không
            const specificHold = otherHolds.find(h => h.book_copy_id === copy.id);
            if (specificHold) {
                return res.status(400).json({
                    message: `Bản sao sách [${copy.qr_code}] của cuốn «${copy.title}» hiện đã được bạn đọc "${specificHold.reader_name}" chọn và giữ chỗ online (thời hạn giữ chỗ còn ${specificHold.time_left_hours} giờ). Vui lòng để lại sách trên kệ cho bạn đọc đó!`,
                    isHeld: true,
                    isSpecificCopyHeld: true,
                    bookTitle: copy.title,
                    bookId: copy.book_real_id,
                    copyQr: copy.qr_code,
                    holdCount: 1,
                    holds: [specificHold]
                });
            }

            if (otherHolds.length > 0 && !isCurrentUserHolding) {
                // Đếm số bản sao available hiện có trên kệ
                const [availCountRows] = await db.execute(
                    'SELECT COUNT(*) as count FROM book_copies WHERE book_id = ? AND status = "available"',
                    [copy.book_real_id]
                );
                const availCount = availCountRows[0]?.count || 0;
                const freeCopies = Math.max(0, availCount - otherHolds.length);

                if (availCount <= otherHolds.length || freeCopies === 0) {
                    return res.status(400).json({
                        message: `Cuốn sách "${copy.title}" hiện đã có ${otherHolds.length} bạn đọc đăng ký giữ chỗ online 24h trước đó (${otherHolds.map(h => `${h.reader_name} - Còn ${h.time_left_hours}h`).join(', ')})! Toàn bộ bản sao trên kệ hiện đã có người giữ chỗ chờ đến nhận.`,
                        isHeld: true,
                        allCopiesHeld: true,
                        holdCount: otherHolds.length,
                        holds: otherHolds,
                        bookTitle: copy.title,
                        bookId: copy.book_real_id,
                        copyQr: copy.qr_code
                    });
                }
            }

            const dueDate = new Date();
            dueDate.setDate(dueDate.getDate() + maxBorrowDays);

            const connection = await db.getConnection();
            await connection.beginTransaction();
            try {
                // Khóa bi quan độc giả và kiểm tra lại hạn ngạch trong transaction (GĐ3.3 Quota Concurrency Guard)
                await connection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
                const quotaCheck = await CirculationQuotaService.validateBorrowEligibility(user.id, 1, eligibility.maxBooks || 5, connection);
                if (!quotaCheck.eligible) {
                    await connection.rollback();
                    return res.status(400).json({ message: quotaCheck.reason });
                }

                await connection.execute(
                    'INSERT INTO borrow_records (user_id, book_copy_id, due_date, status, processed_by) VALUES (?, ?, ?, "borrowing", ?)',
                    [user.id, copy.id, toLocalDateString(dueDate), user.id]
                );

                await connection.execute(
                    'UPDATE book_copies SET status = "borrowed" WHERE id = ?',
                    [copy.id]
                );

                if (isCurrentUserHolding) {
                    const userHold = activeHolds.find(h => h.user_id === user.id);
                    if (userHold && userHold.hold_type === 'request') {
                        await connection.execute(
                            'UPDATE borrow_requests SET status = "borrowed" WHERE id = ?',
                            [userHold.hold_id]
                        );
                    }
                } else {
                    await connection.execute(
                        'UPDATE books SET available_copies = GREATEST(0, available_copies - 1) WHERE id = ?',
                        [copy.book_real_id]
                    );
                }

                // Đồng bộ đóng mọi yêu cầu mượn online, phiếu mượn nháp và đặt trước cùng đầu sách của độc giả này
                await connection.execute(
                    'UPDATE borrow_requests SET status = "borrowed" WHERE user_id = ? AND book_id = ? AND status = "pending"',
                    [user.id, copy.book_real_id]
                );
                await connection.execute(`
                    UPDATE borrow_draft_items di 
                    JOIN borrow_drafts d ON di.draft_id = d.id 
                    SET di.status = 'borrowed', di.book_copy_id = ? 
                    WHERE d.user_id = ? AND di.book_id = ? AND di.status = 'pending'
                `, [copy.id, user.id, copy.book_real_id]);
                await connection.execute(
                    'UPDATE reservations SET status = "completed" WHERE user_id = ? AND book_id = ? AND status IN ("pending", "accepted", "ready")',
                    [user.id, copy.book_real_id]
                );

                await connection.execute(
                    'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
                    [user.id, 'BORROW', 'borrow_records', copy.id, `Độc giả tự quét mượn sách: ${copy.title}`]
                );

                // Gửi thông báo cho độc giả
                await connection.execute(
                    'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                    [
                        user.id,
                        'Tự mượn sách thành công',
                        `Bạn đã mượn thành công cuốn sách "${copy.title}" (Mã: ${copy.qr_code}). Hạn trả sách: ${dueDate.toLocaleDateString('vi-VN')}. Chúc bạn đọc sách vui vẻ!`
                    ]
                );

                // Gửi thông báo cho toàn bộ nhân sự
                await notifyAllStaff(
                    'Độc giả tự mượn sách qua QR',
                    `Độc giả ${user.full_name} (${user.card_number || 'ID: #' + user.id}) vừa tự quét mượn cuốn "${copy.title}" (Mã: ${copy.qr_code}). Hạn trả: ${dueDate.toLocaleDateString('vi-VN')}.`,
                    'info',
                    user.id
                );

                await connection.commit();
                const exitPass = await issueExitPass(user.id, [{
                    book_id: copy.book_real_id,
                    title: copy.title,
                    qr_code: copy.qr_code,
                    cover_image: copy.cover_image
                }]);

                return res.status(200).json({
                    message: `Bạn đã mượn thành công cuốn sách "${copy.title}"!`,
                    data: {
                        readerName: user.full_name,
                        bookTitle: copy.title,
                        dueDate: dueDate.toLocaleDateString('vi-VN'),
                        exitPass
                    },
                    exitPass
                });
            } catch (err) {
                await connection.rollback();
                throw err;
            } finally {
                connection.release();
            }
        }

        // -------------------------------------------------------------
        // TRƯỜNG HỢP 3: CHO MƯỢN TẠI QUẦY (Thủ thư quét Thẻ độc giả + Mã QR sách)
        // -------------------------------------------------------------
        if (!readerCardNumber || !bookQrCode) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã thẻ độc giả và mã QR sách' });
        }

        // 1. Tìm độc giả theo mã thẻ, ID, email hoặc tiền tố
        const foundData = await findUserByAnyCode(readerCardNumber);
        if (!foundData || !foundData.user) {
            return res.status(404).json({ message: `Không tìm thấy thẻ độc giả với mã [${readerCardNumber}]` });
        }
        const user = foundData.user;

        // 2. Kiểm tra quy chế mượn (Eligibility)
        const eligibility = await checkBorrowEligibility(user.id);
        if (!eligibility.allowed) {
            return res.status(400).json({ message: eligibility.message });
        }
        const maxBorrowDays = eligibility.maxBorrowDays;

        // 3. Tìm bản sao sách theo mã QR kèm kiểm tra trạng thái đang mượn
        const [copies] = await db.execute(`
            SELECT bc.*, b.title, b.id as book_real_id, b.available_copies, COALESCE(b.status, 'active') as book_status,
                   br.id as active_borrow_id, br.user_id as borrower_user_id, br.due_date,
                   u.full_name as borrower_name, u.card_number as borrower_card_number
            FROM book_copies bc 
            JOIN books b ON bc.book_id = b.id 
            LEFT JOIN borrow_records br ON bc.id = br.book_copy_id AND br.status = 'borrowing'
            LEFT JOIN users u ON br.user_id = u.id
            WHERE bc.qr_code = ? AND COALESCE(b.status, 'active') = 'active'
        `, [bookQrCode]);
        if (copies.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy mã sách này trong hệ thống' });
        }
        const copy = copies[0];

        if (copy.status !== 'available' || copy.active_borrow_id) {
            const statusLabel = copy.active_borrow_id || copy.status === 'borrowed'
                ? 'ĐANG ĐƯỢC MƯỢN'
                : copy.status === 'damaged'
                    ? 'ĐANG BỊ HƯ HỎNG'
                    : copy.status === 'lost'
                        ? 'ĐÃ BÁO MẤT'
                        : `KHÔNG KHẢ DỤNG (${copy.status})`;
            const bName = (copy.active_borrow_id && copy.borrower_name) ? `bởi độc giả "${copy.borrower_name}" (${copy.borrower_card_number || '---'})` : '';
            const dDate = (copy.active_borrow_id && copy.due_date) ? ` (Hạn trả: ${new Date(copy.due_date).toLocaleDateString('vi-VN')})` : '';
            return res.status(400).json({ 
                message: `Bản sao sách [${copy.qr_code}] của cuốn «${copy.title}» hiện ${statusLabel} ${bName}${dDate}! Vui lòng nhận trả sách trước hoặc nhập mã bản sao khác.` 
            });
        }

        // KIỂM TRA ĐẦU SÁCH CÓ ĐANG BỊ GIỮ CHỖ ONLINE 24H KHÔNG:
        const activeHolds = await getActiveHoldsForBook(copy.book_real_id);
        const myHold = activeHolds.find(h => h.user_id === user.id);
        const isCurrentUserHolding = Boolean(myHold);
        const otherHolds = activeHolds.filter(h => h.user_id !== user.id);

        // Nếu chính độc giả này đang có Phiếu mượn nháp khóa riêng 1 bản sao khác (VD: khóa QR-BK-11-2 nhưng lại quét QR-BK-11-1)
        if (myHold && myHold.book_copy_id && myHold.book_copy_id !== copy.id) {
            return res.status(400).json({
                message: `⛔ SAI BẢN SAO ĐÃ KHÓA 24H: Phiếu mượn nháp của độc giả "${user.full_name}" đang khóa giữ riêng cố định bản sao [${myHold.copy_qr_code || '#' + myHold.book_copy_id}] cho cuốn «${copy.title}», nhưng mã vừa quét là [${copy.qr_code}]. Vui lòng quét đúng bản sao [${myHold.copy_qr_code || '#' + myHold.book_copy_id}]!`
            });
        }

        // Kiểm tra xem bản sao này có đang bị bạn đọc khác giữ riêng không
        const specificHold = otherHolds.find(h => h.book_copy_id === copy.id);
        if (specificHold) {
            return res.status(400).json({
                message: `Bản sao sách [${copy.qr_code}] của cuốn «${copy.title}» hiện đã được bạn đọc "${specificHold.reader_name}" chọn và giữ chỗ online (thời hạn giữ chỗ còn ${specificHold.time_left_hours} giờ). Vui lòng để lại sách trên kệ cho bạn đọc đó!`,
                isHeld: true,
                isSpecificCopyHeld: true,
                bookTitle: copy.title,
                bookId: copy.book_real_id,
                copyQr: copy.qr_code,
                holdCount: 1,
                holds: [specificHold]
            });
        }

        if (otherHolds.length > 0 && !isCurrentUserHolding) {
            // Đếm số bản sao available hiện có trên kệ
            const [availCountRows] = await db.execute(
                'SELECT COUNT(*) as count FROM book_copies WHERE book_id = ? AND status = "available"',
                [copy.book_real_id]
            );
            const availCount = availCountRows[0]?.count || 0;
            const freeCopies = Math.max(0, availCount - otherHolds.length);

            if (availCount <= otherHolds.length || freeCopies === 0) {
                // Toàn bộ bản sao trên kệ hiện đã có người giữ chỗ trước!
                return res.status(400).json({
                    message: `Cuốn sách "${copy.title}" hiện đã có ${otherHolds.length} bạn đọc đăng ký giữ chỗ online 24h trước đó (${otherHolds.map(h => `${h.reader_name} - Còn ${h.time_left_hours}h`).join(', ')})! Toàn bộ bản sao trên kệ hiện đã có chủ giữ chỗ chờ đến lấy.`,
                    isHeld: true,
                    allCopiesHeld: true,
                    holdCount: otherHolds.length,
                    holds: otherHolds,
                    bookTitle: copy.title,
                    bookId: copy.book_real_id,
                    copyQr: copy.qr_code
                });
            }
        }

        // 4. Tính ngày hạn trả sách
        const dueDate = new Date();
        dueDate.setDate(dueDate.getDate() + maxBorrowDays);

        // Bắt đầu giao dịch cơ sở dữ liệu (Transaction)
        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            // Khóa bi quan độc giả và kiểm tra lại hạn ngạch trong transaction (GĐ3.3 Quota Concurrency Guard)
            await connection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
            const quotaCheck = await CirculationQuotaService.validateBorrowEligibility(user.id, 1, eligibility.maxBooks || 5, connection);
            if (!quotaCheck.eligible) {
                await connection.rollback();
                return res.status(400).json({ message: quotaCheck.reason });
            }

            // Tạo bản ghi phiếu mượn
            await connection.execute(
                'INSERT INTO borrow_records (user_id, book_copy_id, due_date, status, processed_by) VALUES (?, ?, ?, "borrowing", ?)',
                [user.id, copy.id, toLocalDateString(dueDate), callerId]
            );

            // Cập nhật trạng thái bản sao sách
            await connection.execute(
                'UPDATE book_copies SET status = "borrowed" WHERE id = ?',
                [copy.id]
            );

            // Nếu chính độc giả này đã giữ chỗ trước đó: hoàn tất yêu cầu mượn đó (không trừ thêm available_copies vì lúc đăng ký đã trừ)
            if (isCurrentUserHolding) {
                const userHold = activeHolds.find(h => h.user_id === user.id);
                if (userHold && userHold.hold_type === 'request') {
                    await connection.execute(
                        'UPDATE borrow_requests SET status = "borrowed" WHERE id = ?',
                        [userHold.hold_id]
                    );
                }
            } else {
                // Trừ số lượng bản sao khả dụng nếu là mượn trực tiếp tự do
                await connection.execute(
                    'UPDATE books SET available_copies = GREATEST(0, available_copies - 1) WHERE id = ?',
                    [copy.book_real_id]
                );
            }

            // Đồng bộ đóng mọi yêu cầu mượn online, phiếu mượn nháp và đặt trước cùng đầu sách của độc giả này
            await connection.execute(
                'UPDATE borrow_requests SET status = "borrowed" WHERE user_id = ? AND book_id = ? AND status = "pending"',
                [user.id, copy.book_real_id]
            );
            await connection.execute(`
                UPDATE borrow_draft_items di 
                JOIN borrow_drafts d ON di.draft_id = d.id 
                SET di.status = 'borrowed', di.book_copy_id = ? 
                WHERE d.user_id = ? AND di.book_id = ? AND di.status = 'pending'
            `, [copy.id, user.id, copy.book_real_id]);
            await connection.execute(
                'UPDATE reservations SET status = "completed" WHERE user_id = ? AND book_id = ? AND status IN ("pending", "accepted", "ready")',
                [user.id, copy.book_real_id]
            );

            // Lưu nhật ký hoạt động
            await connection.execute(
                'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
                [callerId, 'BORROW', 'borrow_records', copy.id, `Mượn sách: ${copy.title} cho độc giả: ${user.full_name}`]
            );

            // Gửi thông báo cho độc giả
            await connection.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                [
                    user.id,
                    'Xác nhận mượn sách tại quầy',
                    `Thủ thư đã xác nhận cho bạn mượn cuốn sách "${copy.title}" (Mã: ${copy.qr_code}). Hạn hoàn trả: ${dueDate.toLocaleDateString('vi-VN')}.`
                ]
            );

            // Gửi thông báo cho toàn bộ nhân sự
            await notifyAllStaff(
                'Độc giả mượn sách tại quầy',
                `Độc giả ${user.full_name} (${user.card_number || 'ID: #' + user.id}) vừa mượn cuốn "${copy.title}" (Mã bản sao: ${copy.qr_code}). Hạn trả: ${dueDate.toLocaleDateString('vi-VN')}.`,
                'info'
            );

            await connection.commit();
            const exitPass = await issueExitPass(user.id, [{
                book_id: copy.book_real_id,
                title: copy.title,
                qr_code: copy.qr_code,
                cover_image: copy.cover_image
            }], callerId);

            res.status(200).json({
                message: 'Đã xác nhận cho mượn sách thành công!',
                data: {
                    readerName: user.full_name,
                    bookTitle: copy.title,
                    dueDate: dueDate.toLocaleDateString('vi-VN'),
                    exitPass
                },
                exitPass
            });
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi mượn sách:', error);
        res.status(500).json({ message: 'Lỗi server khi mượn sách' });
    }
};

let isReturnSlipsSchemaEnsured = false;
async function ensureReturnSlipsSchema() {
    if (isReturnSlipsSchemaEnsured) return;
    try {
        await db.execute(`
            CREATE TABLE IF NOT EXISTS return_slips (
                id INT AUTO_INCREMENT PRIMARY KEY,
                return_code VARCHAR(60) UNIQUE NOT NULL,
                user_id INT NOT NULL,
                processed_by INT NULL,
                return_method ENUM('counter', 'drop_box') DEFAULT 'counter',
                status ENUM('confirmed', 'partial_incident') DEFAULT 'confirmed',
                book_count INT NOT NULL DEFAULT 1,
                borrow_slip_codes JSON NULL,
                items_summary JSON NULL,
                drop_box_received_at DATETIME NULL,
                returned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                notes TEXT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY (processed_by) REFERENCES users(id) ON DELETE SET NULL
            )
        `);

        const [returnSlipIdCol] = await db.execute("SHOW COLUMNS FROM borrow_records LIKE 'return_slip_id'");
        if (returnSlipIdCol.length === 0) {
            await db.execute("ALTER TABLE borrow_records ADD COLUMN return_slip_id INT NULL");
        }
        const [returnCondCol] = await db.execute("SHOW COLUMNS FROM borrow_records LIKE 'return_condition'");
        if (returnCondCol.length === 0) {
            await db.execute("ALTER TABLE borrow_records ADD COLUMN return_condition ENUM('normal', 'damaged', 'lost') DEFAULT 'normal'");
        }
        const [returnCondNoteCol] = await db.execute("SHOW COLUMNS FROM borrow_records LIKE 'return_condition_note'");
        if (returnCondNoteCol.length === 0) {
            await db.execute("ALTER TABLE borrow_records ADD COLUMN return_condition_note TEXT NULL");
        }

        // Bổ sung phiếu trả cho các bản ghi đã trả cũ chưa có return_slip_id
        const [legacyRows] = await db.execute(`
            SELECT br.id, br.user_id, br.borrow_date, br.due_date, br.return_date, br.status,
                   br.is_drop_box, br.drop_box_at, br.drop_box_status, br.drop_box_audit_note,
                   br.drop_box_audited_by, br.drop_box_audited_at, br.processed_by,
                   br.return_condition, br.return_condition_note,
                   bc.qr_code, bc.book_id, b.title as book_title, b.cover_image,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            WHERE br.status = 'returned' AND br.return_slip_id IS NULL
            ORDER BY COALESCE(br.drop_box_audited_at, br.return_date, br.borrow_date) ASC, br.id ASC
        `);

        if (legacyRows.length > 0) {
            const [allPasses] = await db.execute('SELECT id, user_id, pass_code, items_summary, created_at FROM exit_passes');
            const parsedPasses = parsePassesWithItems(allPasses);

            const groups = new Map();
            for (const row of legacyRows) {
                const isDropBox = Boolean(row.is_drop_box === 1 || row.drop_box_at);
                const method = isDropBox ? 'drop_box' : 'counter';
                const confirmedDate = row.drop_box_audited_at || row.return_date || new Date();
                const dayKey = new Date(confirmedDate).toISOString().slice(0, 10);
                const key = `${row.user_id}|${method}|${dayKey}`;
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push(row);
            }

            const [maxRow] = await db.execute('SELECT COALESCE(MAX(id), 0) as max_id FROM return_slips');
            let nextSeq = Number(maxRow[0]?.max_id || 0) + 1;

            for (const groupRows of groups.values()) {
                const first = groupRows[0];
                const isDropBox = Boolean(first.is_drop_box === 1 || first.drop_box_at);
                const method = isDropBox ? 'drop_box' : 'counter';
                const returnedAt = first.drop_box_audited_at || first.return_date || new Date();
                const year = new Date(returnedAt).getFullYear() || new Date().getFullYear();
                const returnCode = `RT-${year}-${String(nextSeq).padStart(4, '0')}`;
                nextSeq += 1;

                const slipItems = groupRows.map(r => {
                    const borrowSlipCode = resolveBorrowSlipCodeForRecord(parsedPasses, {
                        userId: r.user_id,
                        qrCode: r.qr_code,
                        borrowDate: r.borrow_date,
                        recordId: r.id,
                    });
                    const cond = r.return_condition || (r.drop_box_status === 'damaged' ? 'damaged' : 'normal');
                    return {
                        borrowRecordId: r.id,
                        borrowSlipCode,
                        bookId: r.book_id,
                        bookTitle: r.book_title,
                        copyQr: r.qr_code,
                        coverImage: r.cover_image || null,
                        location: r.location,
                        borrowDate: r.borrow_date,
                        dueDate: r.due_date,
                        condition: cond,
                        conditionNote: r.return_condition_note || r.drop_box_audit_note || null,
                        dropBoxReceivedAt: r.drop_box_at || null,
                        confirmedAt: r.drop_box_audited_at || r.return_date || returnedAt,
                        statusLabel: cond === 'normal' ? 'Đã trả' : (cond === 'lost' ? 'Mất sách (Chờ khắc phục)' : 'Hư hỏng (Chờ khắc phục)'),
                    };
                });

                const borrowSlipCodes = Array.from(new Set(slipItems.map(i => i.borrowSlipCode).filter(Boolean)));
                const hasIncident = slipItems.some(i => i.condition !== 'normal');
                const processedBy = first.drop_box_audited_by || first.processed_by || null;

                const [ins] = await db.execute(
                    `INSERT IGNORE INTO return_slips (
                        return_code, user_id, processed_by, return_method, status,
                        book_count, borrow_slip_codes, items_summary, drop_box_received_at, returned_at, notes
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        returnCode,
                        first.user_id,
                        processedBy,
                        method,
                        hasIncident ? 'partial_incident' : 'confirmed',
                        slipItems.length,
                        JSON.stringify(borrowSlipCodes),
                        JSON.stringify(slipItems),
                        isDropBox ? (first.drop_box_at || null) : null,
                        returnedAt,
                        isDropBox ? 'Phiếu trả đối soát Hòm trả sách 24/7' : 'Phiếu trả sách tại quầy thư viện'
                    ]
                );

                if (ins.insertId) {
                    const ids = groupRows.map(r => r.id);
                    const placeholders = ids.map(() => '?').join(',');
                    await db.execute(
                        `UPDATE borrow_records SET return_slip_id = ? WHERE id IN (${placeholders})`,
                        [ins.insertId, ...ids]
                    );
                }
            }
        }

        isReturnSlipsSchemaEnsured = true;
    } catch (e) {
        console.error('Error ensuring return_slips schema:', e.message);
    }
}

function normalizeReturnSlipRow(row) {
    if (!row) return null;
    let items = [];
    let borrowSlipCodes = [];
    try {
        items = typeof row.items_summary === 'string' ? JSON.parse(row.items_summary) : (row.items_summary || []);
    } catch (e) {}
    try {
        borrowSlipCodes = typeof row.borrow_slip_codes === 'string' ? JSON.parse(row.borrow_slip_codes) : (row.borrow_slip_codes || []);
    } catch (e) {}

    if (!Array.isArray(items)) items = [];
    if (!Array.isArray(borrowSlipCodes)) borrowSlipCodes = [];
    if (borrowSlipCodes.length === 0 && items.length > 0) {
        borrowSlipCodes = Array.from(new Set(items.map(it => it.borrowSlipCode).filter(Boolean)));
    }

    return {
        ...row,
        returnCode: row.return_code,
        return_code: row.return_code,
        borrowSlipCodes,
        borrow_slip_codes: borrowSlipCodes,
        items,
        librarianName: row.librarian_name || row.processed_by_name || 'Thủ thư trực quầy',
        readerName: row.reader_name,
        cardNumber: row.card_number,
        returnMethod: row.return_method || 'counter',
        dropBoxReceivedAt: row.drop_box_received_at || null,
        returnedAt: row.returned_at || row.created_at,
    };
}

async function generateUniqueReturnCode(executor) {
    const year = new Date().getFullYear();
    const [maxRows] = await executor.execute('SELECT COALESCE(MAX(id), 0) as max_id FROM return_slips');
    const baseSeq = Number(maxRows[0]?.max_id || 0) + 1;
    for (let attempt = 0; attempt < 5; attempt++) {
        const seq = baseSeq + attempt;
        const candidate = attempt === 0
            ? `RT-${year}-${String(seq).padStart(4, '0')}`
            : `RT-${year}-${String(seq).padStart(4, '0')}-${Math.random().toString(36).substring(2, 4).toUpperCase()}`;
        const [exists] = await executor.execute('SELECT id FROM return_slips WHERE return_code = ? LIMIT 1', [candidate]);
        if (exists.length === 0) return candidate;
    }
    return `RT-${year}-${Date.now().toString().slice(-6)}`;
}

async function issueReturnSlip(connection, {
    userId,
    processedBy = null,
    returnMethod = 'counter',
    items = [],
    dropBoxReceivedAt = null,
    returnedAt = null,
    notes = null,
    sendEmail = true
}) {
    if (!userId || !Array.isArray(items) || items.length === 0) return null;

    await ensureReturnSlipsSchema();
    const executor = connection || db;

    const finalReturnedAt = returnedAt ? new Date(returnedAt) : new Date();
    const finalDropBoxAt = dropBoxReceivedAt ? new Date(dropBoxReceivedAt) : null;
    const returnCode = await generateUniqueReturnCode(executor);

    const borrowSlipCodes = Array.from(
        new Set(items.map(it => it.borrowSlipCode).filter(Boolean))
    );
    const hasIncident = items.some(it => it.condition && it.condition !== 'normal');
    const status = hasIncident ? 'partial_incident' : 'confirmed';

    const normalizedItems = items.map(it => ({
        borrowRecordId: it.borrowRecordId,
        borrowSlipCode: it.borrowSlipCode || null,
        bookId: it.bookId || null,
        bookTitle: it.bookTitle || it.title || 'Ấn phẩm thư viện',
        copyQr: it.copyQr || it.qrCode || 'N/A',
        coverImage: it.coverImage || null,
        location: it.location || null,
        borrowDate: it.borrowDate || null,
        dueDate: it.dueDate || null,
        condition: it.condition || 'normal',
        conditionNote: it.conditionNote || null,
        overdueDays: Number(it.overdueDays || 0),
        dropBoxReceivedAt: finalDropBoxAt ? finalDropBoxAt.toISOString() : (it.dropBoxReceivedAt || null),
        confirmedAt: finalReturnedAt.toISOString(),
        statusLabel: it.condition === 'lost'
            ? 'Mất sách (Chờ khắc phục)'
            : it.condition === 'damaged'
            ? 'Hư hỏng (Chờ khắc phục)'
            : 'Đã trả'
    }));

    const finalNotes = notes || (
        returnMethod === 'drop_box'
            ? 'Xác nhận hoàn trả sách qua Hòm trả sách 24/7'
            : 'Xác nhận hoàn trả sách tại quầy thủ thư'
    );

    const [ins] = await executor.execute(
        `INSERT INTO return_slips (
            return_code, user_id, processed_by, return_method, status,
            book_count, borrow_slip_codes, items_summary, drop_box_received_at, returned_at, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            returnCode,
            userId,
            processedBy,
            returnMethod,
            status,
            normalizedItems.length,
            JSON.stringify(borrowSlipCodes),
            JSON.stringify(normalizedItems),
            finalDropBoxAt,
            finalReturnedAt,
            finalNotes
        ]
    );
    const slipId = ins.insertId;

    for (const it of normalizedItems) {
        if (it.borrowRecordId) {
            await executor.execute(
                'UPDATE borrow_records SET return_slip_id = ?, return_condition = ?, return_condition_note = ? WHERE id = ?',
                [slipId, it.condition || 'normal', it.conditionNote || null, it.borrowRecordId]
            );
        }
    }

    const [readerRows] = await executor.execute(
        'SELECT full_name, email, card_number, phone, status FROM users WHERE id = ?',
        [userId]
    );
    const readerUser = readerRows[0] || {};

    let librarianName = 'Thủ thư trực quầy';
    if (processedBy) {
        const [libRows] = await executor.execute('SELECT full_name FROM users WHERE id = ?', [processedBy]);
        if (libRows.length > 0 && libRows[0].full_name) {
            librarianName = libRows[0].full_name;
        }
    }

    const slipObj = normalizeReturnSlipRow({
        id: slipId,
        return_code: returnCode,
        user_id: userId,
        processed_by: processedBy,
        librarian_name: librarianName,
        reader_name: readerUser.full_name || 'Độc giả thư viện',
        card_number: readerUser.card_number || 'Đang cập nhật',
        reader_phone: readerUser.phone || null,
        reader_status: readerUser.status || 'active',
        return_method: returnMethod,
        status,
        book_count: normalizedItems.length,
        borrow_slip_codes: borrowSlipCodes,
        items_summary: normalizedItems,
        drop_box_received_at: finalDropBoxAt ? finalDropBoxAt.toISOString() : null,
        returned_at: finalReturnedAt.toISOString(),
        notes: finalNotes,
        created_at: finalReturnedAt.toISOString()
    });

    if (sendEmail && readerUser.email) {
        const shouldSendOptionalEmail = returnMethod === 'counter'
            ? (await getUserNotificationPreferences(userId)).emailReceipts
            : true;
        if (shouldSendOptionalEmail) {
            const emailService = require('../services/emailService');
            emailService.sendReturnSlipEmail({
                to: readerUser.email,
                userId,
                fullName: readerUser.full_name,
                cardNumber: readerUser.card_number,
                returnCode,
                borrowSlipCodes,
                returnMethod,
                droppedAt: finalDropBoxAt,
                returnedAt: finalReturnedAt,
                librarianName,
                items: normalizedItems,
                dedupKey: `return_slip:${returnCode}`,
            }).catch(e => console.error('Lỗi khi gửi email Phiếu trả sách:', e.message));
        }
    }

    return slipObj;
}

async function processSingleReturnRecord(connection, {
    copy,
    record,
    processedBy,
    condition = 'normal',
    conditionNote = '',
    parsedPasses = []
}) {
    // Bảo vệ phiếu mượn có hồ sơ sự cố (GĐ3.2.7)
    await CirculationQuotaService.assertBorrowRecordNotIncidentProtected(record.id, connection);

    const normalizedCondition = (condition || 'normal').toString().trim().toLowerCase();
    const trimmedConditionNote = (conditionNote || '').toString().trim();
    const { overdueDays } = calculateOverdue(record.due_date);

    const [existingFines] = await connection.execute(
        "SELECT * FROM fines WHERE borrow_record_id = ? AND (violation_type = 'overdue' OR violation_type IS NULL) ORDER BY id DESC LIMIT 1",
        [record.id]
    );

    const isIncidentReturn = normalizedCondition === 'damaged' || normalizedCondition === 'lost';
    const conditionLabel = normalizedCondition === 'lost'
        ? 'Mất sách'
        : normalizedCondition === 'damaged'
        ? 'Hư hỏng'
        : 'Bình thường';

    const defaultIncidentNote = normalizedCondition === 'lost'
        ? 'Độc giả báo làm mất sách khi trả tại quầy'
        : 'Thủ thư ghi nhận sách hư hỏng khi tiếp nhận trả tại quầy';
    const finalConditionNote = isIncidentReturn ? (trimmedConditionNote || defaultIncidentNote) : (trimmedConditionNote || null);

    // Cập nhật bản ghi mượn (trả tại quầy kèm ngày trả thực tế và tình trạng sách)
    await connection.execute(
        'UPDATE borrow_records SET return_date = NOW(), status = "returned", is_drop_box = 0, return_condition = ?, return_condition_note = ? WHERE id = ?',
        [normalizedCondition, finalConditionNote, record.id]
    );

    if (isIncidentReturn) {
        await connection.execute(
            'UPDATE book_copies SET status = ?, condition_note = ? WHERE id = ?',
            [normalizedCondition, finalConditionNote, copy.id]
        );

        const remediationAction = normalizedCondition === 'lost'
            ? 'Mua/nộp lại bản sao sách tương đương để khôi phục kho'
            : 'Khắc phục hoặc nộp bản sao sách nguyên vẹn thay thế';
        await connection.execute(
            `INSERT INTO fines (
                borrow_record_id, user_id, amount, reason, status,
                violation_type, severity, remediation_status, remediation_action, created_at
            ) VALUES (?, ?, 0, ?, 'unpaid', ?, ?, 'pending_remediation', ?, NOW())`,
            [
                record.id,
                record.u_id,
                `Biên bản ${normalizedCondition === 'lost' ? 'mất sách' : 'hư hại sách'} tại quầy («${copy.title}»): ${finalConditionNote}`,
                normalizedCondition,
                normalizedCondition === 'lost' ? 'lost' : 'moderate',
                remediationAction
            ]
        );
    } else {
        await connection.execute(
            'UPDATE book_copies SET status = "available" WHERE id = ?',
            [copy.id]
        );
        await connection.execute(
            'UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?',
            [copy.book_real_id]
        );
    }

    let suspensionResult = { overdueDays, effectiveLateDays: 0, suspendedDaysAdded: 0, suspendedUntil: null };
    let previousSuspendedUntil = null;
    if (overdueDays > 0) {
        try {
            const [prevRows] = await connection.execute('SELECT suspended_until FROM users WHERE id = ? LIMIT 1', [record.u_id]);
            previousSuspendedUntil = prevRows?.[0]?.suspended_until || null;
        } catch {
            previousSuspendedUntil = null;
        }
        suspensionResult = await applyLateReturnSuspension(connection, record.u_id, record.due_date, new Date());
        const suspSuffix = suspensionResult.suspendedDaysAdded > 0 && suspensionResult.suspendedUntil
            ? ` • Tạm ngưng mượn ${suspensionResult.suspendedDaysAdded} ngày (đến ${new Date(suspensionResult.suspendedUntil).toLocaleDateString('vi-VN')})`
            : '';
        const resolvedReason = `Đã hoàn trả sách tại quầy [${conditionLabel}] (Trễ hạn ${overdueDays} ngày • Hạn: ${new Date(record.due_date).toLocaleDateString('vi-VN')}${suspSuffix})`;
        if (existingFines.length > 0) {
            await connection.execute(
                "UPDATE fines SET amount = 0, reason = ?, status = 'paid', violation_type = 'overdue', remediation_status = 'resolved', resolved_by = ?, resolved_at = NOW(), paid_at = NOW() WHERE id = ?",
                [resolvedReason, processedBy, existingFines[0].id]
            );
        } else {
            await connection.execute(
                "INSERT INTO fines (borrow_record_id, user_id, amount, reason, status, violation_type, severity, remediation_status, resolved_by, resolved_at, paid_at) VALUES (?, ?, 0, ?, 'paid', 'overdue', 'none', 'resolved', ?, NOW(), NOW())",
                [record.id, record.u_id, resolvedReason, processedBy]
            );
        }
    } else {
        await connection.execute(
            "DELETE FROM fines WHERE borrow_record_id = ? AND (violation_type = 'overdue' OR violation_type IS NULL) AND remediation_status <> 'pending_remediation'",
            [record.id]
        );
    }

    const circulationAfterReturn = await getReaderCirculationStatus(record.u_id, connection);

    await connection.execute(
        'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
        [
            processedBy,
            'RETURN',
            'borrow_records',
            record.id,
            `Trả sách tại quầy [${conditionLabel}]: ${copy.title}. Độc giả: ${record.full_name}. ${overdueDays > 0 ? `Trả trễ hạn ${overdueDays} ngày${suspensionResult.suspendedDaysAdded > 0 ? ` (Tạm ngưng mượn ${suspensionResult.suspendedDaysAdded} ngày)` : ''}` : 'Trả đúng hạn'}${finalConditionNote ? ` • Ghi chú: ${finalConditionNote}` : ''}`
        ]
    );

    if (isIncidentReturn) {
        await connection.execute(
            'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, ?)',
            [
                record.u_id,
                `⚠️ Ghi nhận trả sách [${conditionLabel}] — Chờ khắc phục`,
                `Thủ thư đã tiếp nhận trả cuốn "${copy.title}" (${copy.qr_code}) tại quầy với tình trạng ${conditionLabel}${finalConditionNote ? ` (${finalConditionNote})` : ''}. Quyền mượn mới tạm khóa cho đến khi hoàn tất khắc phục theo quy chế.`,
                'warning'
            ]
        );
    } else if (overdueDays > 0) {
        const suspNote = suspensionResult.suspendedDaysAdded > 0 && suspensionResult.suspendedUntil
            ? ` Theo quy chế, thẻ tạm ngưng quyền mượn ${suspensionResult.suspendedDaysAdded} ngày đến hết ${new Date(suspensionResult.suspendedUntil).toLocaleDateString('vi-VN')}.`
            : '';
        const remainingNote = circulationAfterReturn?.eligibleToBorrow
            ? ' Không còn vi phạm khác, quyền mượn sách đã được mở lại.'
            : ` Trạng thái quyền mượn hiện tại: ${circulationAfterReturn?.blockReason || 'Đang tạm ngưng theo quy chế'}.`;

        await connection.execute(
            'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, ?)',
            [
                record.u_id,
                suspensionResult.suspendedDaysAdded > 0 ? 'Đã nhận trả sách trễ hạn & Áp dụng tạm ngưng mượn' : 'Hoàn tất trả sách trễ hạn',
                `Bạn đã hoàn trả cuốn sách "${copy.title}" tại quầy (trễ hạn ${overdueDays} ngày).${suspNote}${remainingNote}`,
                circulationAfterReturn?.eligibleToBorrow ? 'info' : 'warning'
            ]
        );
    } else {
        const extraHold = !circulationAfterReturn?.eligibleToBorrow && circulationAfterReturn?.blockReason
            ? ` Lưu ý: thẻ hiện vẫn tạm khóa/đình chỉ do ${circulationAfterReturn.blockReason}.`
            : '';
        await connection.execute(
            'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
            [
                record.u_id,
                'Hoàn tất trả sách thành công',
                `Cảm ơn bạn đã hoàn trả đúng hạn cuốn sách "${copy.title}" tại quầy!${extraHold}`
            ]
        );
    }

    await notifyAllStaff(
        isIncidentReturn ? `Ghi nhận trả sách [${conditionLabel}]` : 'Độc giả hoàn trả sách tại quầy',
        `Độc giả ${record.full_name} (${record.card_number}) vừa trả cuốn "${copy.title}" tại quầy [${conditionLabel}]. ${overdueDays > 0 ? `Trả trễ hạn ${overdueDays} ngày${suspensionResult.suspendedDaysAdded > 0 ? ` — Tạm ngưng ${suspensionResult.suspendedDaysAdded} ngày` : ''}.` : 'Trả đúng hạn.'}`,
        isIncidentReturn || overdueDays > 0 ? 'warning' : 'info'
    );

    const [pendingReservations] = !isIncidentReturn
        ? await connection.execute(
            'SELECT r.id, r.user_id, b.title, u.full_name, u.card_number FROM reservations r JOIN books b ON r.book_id = b.id JOIN users u ON r.user_id = u.id WHERE r.book_id = ? AND r.status IN ("waiting", "pending") ORDER BY r.reservation_date ASC LIMIT 1',
            [copy.book_real_id]
        )
        : [[]];
    let promotedReservation = null;
    if (pendingReservations.length > 0) {
        const nextRes = pendingReservations[0];
        const nextExpiresAt = new Date(Date.now() + 48 * 3600 * 1000);
        await connection.execute(
            'UPDATE reservations SET status = "accepted", notified_at = NOW(), expires_at = ? WHERE id = ?',
            [nextExpiresAt, nextRes.id]
        );
        await connection.execute(
            'UPDATE books SET available_copies = GREATEST(0, available_copies - 1) WHERE id = ?',
            [copy.book_real_id]
        );
        const { ensureDraftForAcceptedReservation } = require('./reservationController');
        const { draftCode } = await ensureDraftForAcceptedReservation(
            connection,
            nextRes.user_id,
            copy.book_real_id,
            `Tự động tạo từ Đặt trước sách #RES-${nextRes.id}`,
            nextExpiresAt
        );
        await connection.execute(
            'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "reminder")',
            [
                nextRes.user_id,
                '🎉 Sách bạn đặt trước đã có mặt tại thư viện!',
                `Cuốn sách "${nextRes.title}" bạn đặt trước vừa được hoàn trả về thư viện! Hệ thống đã tự động giữ suất ưu tiên 48 giờ và cấp sẵn mã QR nhận sách (${draftCode}). Bạn chỉ cần đến đúng kệ lấy sách và mang ra quầy cho Thủ thư quét QR nhận sách (hoặc bấm Hủy / Nhường lượt nếu đổi ý).`
            ]
        );
        await notifyRoles(
            ['librarian', 'admin'],
            'Sách đặt trước đã có mặt - Đã cấp mã QR giữ chỗ 48h',
            `Sách "${nextRes.title}" vừa trả về kho đã được tự động giữ chỗ 48h và cấp mã QR (${draftCode}) cho độc giả ${nextRes.full_name} (${nextRes.card_number}) trong hàng đợi.`,
            'reminder'
        );
        promotedReservation = {
            userId: nextRes.user_id,
            reservationId: nextRes.id,
            bookTitle: nextRes.title,
            location: copy.book_location || null,
            expiresAt: nextExpiresAt,
        };
    }

    const borrowSlipCode = resolveBorrowSlipCodeForRecord(parsedPasses, {
        userId: record.u_id,
        qrCode: copy.qr_code,
        borrowDate: record.borrow_date,
        recordId: record.id
    });

    return {
        userId: record.u_id,
        borrowRecordId: record.id,
        borrowSlipCode,
        bookId: copy.book_real_id,
        bookTitle: copy.title,
        copyQr: copy.qr_code,
        coverImage: copy.cover_image || null,
        location: copy.book_location || 'Phòng 01 - Kệ 01 - Ngăn 01',
        borrowDate: record.borrow_date,
        dueDate: record.due_date,
        condition: normalizedCondition,
        conditionLabel,
        conditionNote: finalConditionNote,
        isIncidentReturn,
        overdueDays,
        previousSuspendedUntil,
        suspendedDaysAdded: suspensionResult.suspendedDaysAdded,
        suspendedUntil: circulationAfterReturn?.suspendedUntil || suspensionResult.suspendedUntil || null,
        promotedReservation,
        circulationAfterReturn
    };
}

exports.returnBook = async (req, res) => {
    let { bookQrCode, qrCode, copyQr, readerCardNumber, borrowRecordId, condition, conditionNote } = req.body;
    const processedBy = req.user.id;

    try {
        await ensureReturnSlipsSchema();
        await ensureExitPassesForAllBorrowRecords();

        const normalizedCondition = (condition || 'normal').toString().trim().toLowerCase();
        if (!['normal', 'damaged', 'lost'].includes(normalizedCondition)) {
            return res.status(400).json({ message: 'Tình trạng sách không hợp lệ (chỉ chấp nhận normal, damaged hoặc lost)' });
        }
        let targetQr = extractBookCopyQr(bookQrCode || qrCode || copyQr || '');

        if (!targetQr) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã QR sách để trả' });
        }

        // Kiểm tra xem người dùng có quét nhầm mã thẻ độc giả thay vì mã QR sách không
        const foundReader = await findUserByAnyCode(targetQr);
        if (foundReader && foundReader.user && !targetQr.startsWith('QR-BK-') && !targetQr.startsWith('BK-') && !targetQr.startsWith('BOOK-')) {
            const [userBorrows] = await db.execute(`
                SELECT br.id, br.book_copy_id, bc.qr_code, b.title
                FROM borrow_records br
                JOIN book_copies bc ON br.book_copy_id = bc.id
                JOIN books b ON bc.book_id = b.id
                WHERE br.user_id = ? AND br.status = 'borrowing'
            `, [foundReader.user.id]);

            if (userBorrows.length === 0) {
                return res.status(400).json({
                    message: `[${targetQr}] là mã thẻ của độc giả "${foundReader.user.full_name}", hiện tại độc giả này không có sách nào đang mượn.`
                });
            }
            if (userBorrows.length === 1) {
                targetQr = userBorrows[0].qr_code;
            } else {
                return res.status(400).json({
                    message: `[${targetQr}] là mã thẻ độc giả "${foundReader.user.full_name}" (đang mượn ${userBorrows.length} cuốn). Vui lòng chọn cuốn cụ thể cần trả từ danh sách.`
                });
            }
        }

        // 1. Tìm bản sao sách
        const [copies] = await db.execute(
            'SELECT bc.*, b.title, b.cover_image, b.id as book_real_id, COALESCE(b.location, "Phòng 01 - Kệ 01 - Ngăn 01") as book_location FROM book_copies bc JOIN books b ON bc.book_id = b.id WHERE bc.qr_code = ?',
            [targetQr]
        );
        if (copies.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy bản sao sách này' });
        }
        const copy = copies[0];

        if (copy.status !== 'borrowed') {
            return res.status(400).json({ message: 'Bản sao sách này hiện không ở trạng thái đang được mượn' });
        }

        // 2. Tìm phiếu mượn đang hoạt động
        let recordQuery = 'SELECT br.*, u.full_name, u.email, u.card_number, u.id as u_id FROM borrow_records br JOIN users u ON br.user_id = u.id WHERE br.book_copy_id = ? AND br.status = "borrowing"';
        const queryParams = [copy.id];
        if (borrowRecordId) {
            recordQuery += ' AND br.id = ?';
            queryParams.push(borrowRecordId);
        }
        const [records] = await db.execute(recordQuery, queryParams);
        if (records.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy phiếu mượn hoạt động cho bản sao sách này' });
        }
        const record = records[0];

        // Bảo vệ phiếu mượn có hồ sơ sự cố (GĐ3.2.7)
        await CirculationQuotaService.assertBorrowRecordNotIncidentProtected(record.id);

        if (isOwnerRole(req.user.role)) {
            return res.status(403).json({
                message: 'Chủ thư viện chỉ giám sát số liệu, không trực tiếp thực hiện thao tác trả sách.'
            });
        }
        if (!isOperationalStaff(req.user.role)) {
            return res.status(403).json({
                message: 'Chỉ Thủ thư hoặc Quản trị viên tại quầy mới có quyền xác nhận trả sách. Độc giả vui lòng mang sách đến quầy hoặc sử dụng Hòm trả sách 24/7!'
            });
        }

        if (readerCardNumber) {
            const rawReaderCode = readerCardNumber.toString().trim();
            const verifiedReader = await findUserByAnyCode(rawReaderCode);
            if (verifiedReader && verifiedReader.user && verifiedReader.user.id !== record.u_id) {
                return res.status(400).json({
                    message: `SAI ĐỘC GIẢ: Thẻ vừa xác thực là của độc giả "${verifiedReader.user.full_name}" (${verifiedReader.user.card_number || rawReaderCode}), KHÔNG PHẢI độc giả "${record.full_name}" (${record.card_number}) đã mượn cuốn «${copy.title}»!`
                });
            }
        }

        const [passRows] = await db.execute(
            'SELECT id, user_id, pass_code, items_summary, created_at FROM exit_passes WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
            [record.u_id]
        );
        const parsedPasses = parsePassesWithItems(passRows);

        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            const result = await processSingleReturnRecord(connection, {
                copy,
                record,
                processedBy,
                condition: normalizedCondition,
                conditionNote,
                parsedPasses
            });

            const returnSlip = await issueReturnSlip(connection, {
                userId: record.u_id,
                processedBy,
                returnMethod: 'counter',
                items: [result],
                returnedAt: new Date()
            });

            await connection.commit();

            if (result.promotedReservation) {
                dispatchReservationReadyNotification({
                    ...result.promotedReservation,
                    skipInApp: true,
                }).catch(() => {});
            }
            if (result.suspendedDaysAdded > 0 && result.suspendedUntil) {
                dispatchSuspensionTransitionNotification({
                    userId: record.u_id,
                    previousSuspendedUntil: result.previousSuspendedUntil,
                    newSuspendedUntil: result.suspendedUntil,
                    suspendedDaysAdded: result.suspendedDaysAdded,
                    overdueDays: result.overdueDays,
                    bookTitle: copy.title,
                    skipInApp: true,
                }).catch(() => {});
            }

            const returnLocation = result.location;
            const suspSummary = result.suspendedDaysAdded > 0 && result.suspendedUntil
                ? ` Ghi nhận trả trễ ${result.overdueDays} ngày — tạm ngưng mượn ${result.suspendedDaysAdded} ngày (đến ${new Date(result.suspendedUntil).toLocaleDateString('vi-VN')}).`
                : '';

            res.status(200).json({
                message: result.isIncidentReturn
                    ? `Đã tiếp nhận trả cuốn "${copy.title}" [${result.conditionLabel}] và lập Phiếu trả ${returnSlip?.returnCode || ''}!`
                    : result.overdueDays > 0
                    ? `Đã nhận trả sách "${copy.title}" thành công!${suspSummary} Vui lòng xếp về: ${returnLocation}`
                    : `Đã nhận trả sách "${copy.title}" thành công! Vui lòng xếp về: ${returnLocation}`,
                data: {
                    borrowRecordId: record.id,
                    borrowSlipCode: result.borrowSlipCode,
                    returnCode: returnSlip?.returnCode || null,
                    returnSlipId: returnSlip?.id || null,
                    returnSlip,
                    readerName: record.full_name,
                    bookTitle: copy.title,
                    returnLocation,
                    returnDate: returnSlip?.returnedAt || new Date().toISOString(),
                    returnMethod: 'counter',
                    condition: normalizedCondition,
                    overdueDays: result.overdueDays,
                    suspendedDaysAdded: result.suspendedDaysAdded,
                    suspendedUntil: result.suspendedUntil,
                    circulationStatus: result.circulationAfterReturn
                }
            });
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi trả sách:', error);
        res.status(500).json({ message: 'Lỗi server khi trả sách' });
    }
};

// POST /api/borrow/return-session
// Trả nhiều sách tại quầy trong 1 phiên -> gộp vào 1 Phiếu trả sách điện tử (có thể liên kết nhiều Phiếu mượn gốc)
exports.returnCounterSession = async (req, res) => {
    const { items, readerCardNumber, notes } = req.body;
    const processedBy = req.user.id;

    try {
        if (isOwnerRole(req.user.role)) {
            return res.status(403).json({ message: 'Chủ thư viện chỉ giám sát số liệu, không trực tiếp thực hiện thao tác trả sách.' });
        }
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: 'Vui lòng cung cấp danh sách sách cần trả trong phiên' });
        }

        await ensureReturnSlipsSchema();
        await ensureExitPassesForAllBorrowRecords();

        let expectedReaderId = null;
        if (readerCardNumber) {
            const verifiedReader = await findUserByAnyCode(readerCardNumber.toString().trim());
            if (verifiedReader && verifiedReader.user) {
                expectedReaderId = verifiedReader.user.id;
            }
        }

        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            const processedByReader = new Map();
            const allProcessedItems = [];
            const passCacheByUser = new Map();

            for (const rawItem of items) {
                const normalizedCondition = (rawItem.condition || 'normal').toString().trim().toLowerCase();
                if (!['normal', 'damaged', 'lost'].includes(normalizedCondition)) {
                    throw Object.assign(new Error('Tình trạng sách không hợp lệ (chỉ chấp nhận normal, damaged hoặc lost)'), { statusCode: 400 });
                }

                const targetQr = extractBookCopyQr(rawItem.bookQrCode || rawItem.qrCode || rawItem.copyQr || '');
                if (!targetQr && !rawItem.borrowRecordId) {
                    throw Object.assign(new Error('Thiếu mã bản sao QR hoặc mã giao dịch mượn'), { statusCode: 400 });
                }

                let recordRows;
                if (rawItem.borrowRecordId) {
                    [recordRows] = await connection.execute(
                        `SELECT br.*, u.full_name, u.email, u.card_number, u.id as u_id,
                                bc.id as copy_id, bc.qr_code, bc.status as copy_status, bc.book_id as book_real_id,
                                b.title, b.cover_image, COALESCE(b.location, "Phòng 01 - Kệ 01 - Ngăn 01") as book_location
                         FROM borrow_records br
                         JOIN users u ON br.user_id = u.id
                         JOIN book_copies bc ON br.book_copy_id = bc.id
                         JOIN books b ON bc.book_id = b.id
                         WHERE br.id = ? AND br.status = 'borrowing'
                         LIMIT 1`,
                        [rawItem.borrowRecordId]
                    );
                } else {
                    [recordRows] = await connection.execute(
                        `SELECT br.*, u.full_name, u.email, u.card_number, u.id as u_id,
                                bc.id as copy_id, bc.qr_code, bc.status as copy_status, bc.book_id as book_real_id,
                                b.title, b.cover_image, COALESCE(b.location, "Phòng 01 - Kệ 01 - Ngăn 01") as book_location
                         FROM borrow_records br
                         JOIN users u ON br.user_id = u.id
                         JOIN book_copies bc ON br.book_copy_id = bc.id
                         JOIN books b ON bc.book_id = b.id
                         WHERE bc.qr_code = ? AND br.status = 'borrowing'
                         LIMIT 1`,
                        [targetQr]
                    );
                }

                if (!recordRows || recordRows.length === 0) {
                    throw Object.assign(
                        new Error(`Không tìm thấy giao dịch đang mượn cho bản sao [${targetQr || rawItem.borrowRecordId}]`),
                        { statusCode: 404 }
                    );
                }

                const rec = recordRows[0];
                if (!isOperationalStaff(req.user.role) && Number(rec.u_id) !== Number(req.user.id)) {
                    throw Object.assign(
                        new Error(`Bạn không có quyền trả cuốn "${rec.title}" đang được mượn bởi ${rec.full_name}`),
                        { statusCode: 403 }
                    );
                }
                if (expectedReaderId && Number(rec.u_id) !== Number(expectedReaderId)) {
                    throw Object.assign(
                        new Error(`Cuốn "${rec.title}" (${rec.qr_code}) thuộc độc giả ${rec.full_name}, không khớp thẻ đang thao tác`),
                        { statusCode: 400 }
                    );
                }

                if (!passCacheByUser.has(rec.u_id)) {
                    const [pRows] = await connection.execute(
                        'SELECT id, user_id, pass_code, items_summary, created_at FROM exit_passes WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
                        [rec.u_id]
                    );
                    passCacheByUser.set(rec.u_id, parsePassesWithItems(pRows));
                }

                const copyObj = {
                    id: rec.copy_id,
                    qr_code: rec.qr_code,
                    book_real_id: rec.book_real_id,
                    title: rec.title,
                    cover_image: rec.cover_image,
                    book_location: rec.book_location
                };

                const processed = await processSingleReturnRecord(connection, {
                    copy: copyObj,
                    record: rec,
                    processedBy,
                    condition: normalizedCondition,
                    conditionNote: rawItem.conditionNote || '',
                    parsedPasses: passCacheByUser.get(rec.u_id)
                });

                if (!processedByReader.has(rec.u_id)) processedByReader.set(rec.u_id, []);
                processedByReader.get(rec.u_id).push(processed);
                allProcessedItems.push(processed);
            }

            const returnSlips = [];
            const now = new Date();
            for (const [readerUserId, readerItems] of processedByReader.entries()) {
                const slip = await issueReturnSlip(connection, {
                    userId: readerUserId,
                    processedBy,
                    returnMethod: 'counter',
                    items: readerItems,
                    returnedAt: now,
                    notes
                });
                if (slip) returnSlips.push(slip);
            }

            const primarySlip = returnSlips[0] || null;
            const lastStatus = allProcessedItems[allProcessedItems.length - 1]?.circulationAfterReturn || null;

            await connection.commit();

            for (const item of allProcessedItems) {
                if (item.promotedReservation) {
                    dispatchReservationReadyNotification({
                        ...item.promotedReservation,
                        skipInApp: true,
                    }).catch(() => {});
                }
                if (item.suspendedDaysAdded > 0 && item.suspendedUntil) {
                    dispatchSuspensionTransitionNotification({
                        userId: item.userId,
                        previousSuspendedUntil: item.previousSuspendedUntil,
                        newSuspendedUntil: item.suspendedUntil,
                        suspendedDaysAdded: item.suspendedDaysAdded,
                        overdueDays: item.overdueDays,
                        bookTitle: item.bookTitle,
                        skipInApp: true,
                    }).catch(() => {});
                }
            }

            res.status(200).json({
                success: true,
                message: primarySlip
                    ? `Đã hoàn tất trả ${allProcessedItems.length} cuốn sách và phát hành Phiếu trả ${primarySlip.returnCode}!`
                    : `Đã hoàn tất trả ${allProcessedItems.length} cuốn sách!`,
                returnedCount: allProcessedItems.length,
                returnSlip: primarySlip,
                returnSlips,
                items: allProcessedItems,
                circulationStatus: lastStatus
            });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi xử lý phiên trả sách tại quầy:', error);
        res.status(error.statusCode || 500).json({ message: error.message || 'Lỗi server khi xử lý phiên trả sách' });
    }
};

let isDropBoxProofColChecked = false;
async function ensureDropBoxProofColumn() {
    if (isDropBoxProofColChecked) return;
    try {
        const [cols] = await db.execute("SHOW COLUMNS FROM borrow_records LIKE 'drop_box_proof_image'");
        if (cols.length === 0) {
            await db.execute("ALTER TABLE borrow_records ADD COLUMN drop_box_proof_image LONGTEXT NULL");
        }
        isDropBoxProofColChecked = true;
    } catch (e) {
        console.error('Error ensuring drop_box_proof_image column:', e.message);
    }
}

let isExitPassesBackfilled = false;
async function ensureExitPassesForAllBorrowRecords() {
    if (isExitPassesBackfilled) return;
    try {
        await db.execute("UPDATE exit_passes SET pass_code = REPLACE(pass_code, 'PASS-EXP-', 'PM-BRW-') WHERE pass_code LIKE 'PASS-EXP-%'").catch(() => {});

        const [allRecords] = await db.execute(`
            SELECT br.id, br.user_id, br.borrow_date, br.due_date, br.status, br.processed_by,
                   bc.qr_code, bc.book_id, b.title, b.cover_image
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            ORDER BY br.borrow_date ASC, br.id ASC
        `);

        const [existingPasses] = await db.execute(`
            SELECT id, user_id, pass_code, items_summary, created_at FROM exit_passes
        `);

        const parsedPasses = (existingPasses || []).map(p => {
            let items = [];
            try {
                items = typeof p.items_summary === 'string' ? JSON.parse(p.items_summary) : (p.items_summary || []);
            } catch (e) {}
            return { ...p, items: Array.isArray(items) ? items : [] };
        });

        // Group borrow_records that don't yet have a matching exit_pass by (user_id + borrow_date day)
        const unlinkedGroups = new Map();
        for (const rec of allRecords) {
            const recTime = new Date(rec.borrow_date).getTime();
            const hasPass = parsedPasses.some(p =>
                p.user_id === rec.user_id &&
                p.items.some(it => (it.qr_code || it.copy_qr_code || it.copyQr) === rec.qr_code) &&
                Math.abs(new Date(p.created_at).getTime() - recTime) < 72 * 3600 * 1000
            );
            if (!hasPass) {
                const dayKey = `${rec.user_id}_${new Date(rec.borrow_date).toISOString().slice(0, 10)}`;
                if (!unlinkedGroups.has(dayKey)) {
                    unlinkedGroups.set(dayKey, []);
                }
                unlinkedGroups.get(dayKey).push(rec);
            }
        }

        for (const [, group] of unlinkedGroups.entries()) {
            const first = group[0];
            const passCode = `PM-BRW-${String(first.id).padStart(4, '0')}-${first.user_id}`;
            const itemsSummary = JSON.stringify(
                group.map(g => ({
                    book_id: g.book_id,
                    title: g.title,
                    qr_code: g.qr_code,
                    cover_image: g.cover_image
                }))
            );
            const allReturned = group.every(g => g.status === 'returned');
            const passStatus = allReturned ? 'used' : 'active';
            await db.execute(
                `INSERT IGNORE INTO exit_passes (user_id, pass_code, book_count, items_summary, status, created_at, expires_at, verified_by, verified_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    first.user_id,
                    passCode,
                    group.length,
                    itemsSummary,
                    passStatus,
                    first.borrow_date,
                    first.due_date || new Date(new Date(first.borrow_date).getTime() + 14 * 86400000),
                    first.processed_by || null,
                    allReturned ? first.borrow_date : null
                ]
            ).catch(() => {});
        }
        isExitPassesBackfilled = true;
    } catch (e) {
        console.error('Error backfilling exit passes for borrow records:', e.message);
    }
}

function parsePassesWithItems(rows = []) {
    return (rows || []).map(p => {
        let items = [];
        try {
            items = typeof p.items_summary === 'string' ? JSON.parse(p.items_summary) : (p.items_summary || []);
        } catch (e) {}
        return { ...p, items: Array.isArray(items) ? items : [] };
    });
}

function resolveBorrowSlipCodeForRecord(parsedPasses, { userId, qrCode, borrowDate, recordId }) {
    const borrowTs = borrowDate ? new Date(borrowDate).getTime() : 0;
    const matchedPass =
        parsedPasses.find(p =>
            Number(p.user_id) === Number(userId) &&
            p.items.some(it => (it.qr_code || it.copy_qr_code || it.copyQr) === qrCode) &&
            (!borrowTs || Math.abs(new Date(p.created_at).getTime() - borrowTs) < 72 * 3600 * 1000)
        ) ||
        parsedPasses.find(p =>
            Number(p.user_id) === Number(userId) &&
            p.items.some(it => (it.qr_code || it.copy_qr_code || it.copyQr) === qrCode)
        );

    return matchedPass?.pass_code
        ? matchedPass.pass_code.replace(/^PASS-EXP-/i, 'PM-BRW-')
        : (recordId && userId ? `PM-BRW-${String(recordId).padStart(4, '0')}-${userId}` : null);
}

exports.getBorrowRecords = async (req, res) => {
    const { role, id } = req.user;

    try {
        await ensureDropBoxProofColumn();
        await ensureExitPassesForAllBorrowRecords();
        await ensureReturnSlipsSchema();
        // Đồng bộ trạng thái quá hạn theo thời gian thực trước khi lấy danh sách
        await syncOverdueFines(role === 'reader' ? id : null);

        let query = `
            SELECT br.id, br.user_id as user_id, br.borrow_date, br.due_date, br.return_date, br.status, br.renewal_count,
                   br.is_drop_box, br.drop_box_at, br.drop_box_status, br.drop_box_audit_note, br.drop_box_audited_at, br.drop_box_proof_image,
                   br.return_slip_id, br.return_condition, br.return_condition_note,
                   rs.return_code as return_slip_code, rs.returned_at as return_slip_returned_at, rs.drop_box_received_at as return_slip_drop_box_received_at,
                   u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.status as reader_status,
                   b.id as book_id, b.title as book_title, b.cover_image, bc.qr_code,
                   (SELECT COUNT(*) FROM reservations r WHERE r.book_id = b.id AND r.status IN ('pending', 'ready') AND r.user_id != br.user_id) as waiting_reservations_count,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as book_location,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                   p.full_name as processed_by_name,
                   auditor.full_name as drop_box_audited_by_name,
                   f.id as fine_id, f.status as fine_status, 0 as fine_amount,
                   IFNULL(f.violation_type, 'overdue') as violation_type,
                   IFNULL(f.severity, 'none') as severity,
                   IFNULL(f.remediation_status, 'none') as remediation_status,
                   f.remediation_action, f.resolved_at,
                   IFNULL(f.resolved_at, f.paid_at) as fine_paid_at
            FROM borrow_records br
            JOIN users u ON br.user_id = u.id
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            LEFT JOIN return_slips rs ON br.return_slip_id = rs.id
            LEFT JOIN users p ON br.processed_by = p.id
            LEFT JOIN users auditor ON br.drop_box_audited_by = auditor.id
            LEFT JOIN fines f ON f.borrow_record_id = br.id
        `;
        
        const params = [];
        if (role === 'reader') {
            query += ' WHERE br.user_id = ?';
            params.push(id);
        }
        
        query += ' ORDER BY br.borrow_date DESC, br.id DESC LIMIT 200';

        const [rawRecords] = await db.execute(query, params);

        // Lọc trùng theo br.id (phòng trường hợp 1 phiếu mượn có nhiều dòng vi phạm)
        const recordMap = new Map();
        for (const row of rawRecords) {
            if (!recordMap.has(row.id)) {
                recordMap.set(row.id, row);
            } else {
                const existing = recordMap.get(row.id);
                // Ưu tiên hiển thị hồ sơ hư hỏng/mất đang chờ khắc phục hoặc đã giải quyết
                if (
                    (row.remediation_status === 'pending_remediation' && existing.remediation_status !== 'pending_remediation') ||
                    (row.fine_status === 'paid' && existing.fine_status !== 'paid' && existing.remediation_status !== 'pending_remediation')
                ) {
                    recordMap.set(row.id, row);
                }
            }
        }
        const records = Array.from(recordMap.values());

        // Lấy danh sách phiếu mượn chính thức (PM-BRW-...) để gắn vào từng bản ghi mượn
        let passQuery = 'SELECT ep.id, ep.user_id, ep.pass_code, ep.items_summary, ep.created_at, ep.status, ep.verified_at FROM exit_passes ep';
        const passParams = [];
        if (role === 'reader') {
            passQuery += ' WHERE ep.user_id = ?';
            passParams.push(id);
        }
        passQuery += ' ORDER BY ep.created_at DESC LIMIT 300';
        const [allPasses] = await db.execute(passQuery, passParams).catch(() => [[]]);

        const parsedPasses = parsePassesWithItems(allPasses);

        const formatted = records.map(r => {
            const { overdueDays } = calculateOverdue(r.due_date, r.return_date || r.drop_box_at || new Date());
            const isDropBox = Boolean(r.is_drop_box === 1 || r.status === 'returned_drop_box' || r.drop_box_at);
            const returnMethod = isDropBox ? 'drop_box' : (r.return_date ? 'counter' : null);

            const passCode = resolveBorrowSlipCodeForRecord(parsedPasses, {
                userId: r.user_id,
                qrCode: r.qr_code,
                borrowDate: r.borrow_date,
                recordId: r.id,
            });

            return {
                ...r,
                pass_code: passCode,
                is_drop_box: isDropBox,
                return_method: returnMethod,
                overdue_days: overdueDays,
                fine_amount: 0,
                fine_already_paid: r.fine_status === 'paid'
            };
        });
        res.status(200).json(formatted);
    } catch (error) {
        console.error('Lỗi khi lấy lịch sử mượn trả:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

exports.renewBook = async (req, res) => {
    const { borrowRecordId } = req.body;
    const userId = req.user.id;

    try {
        if (!borrowRecordId) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã phiếu mượn' });
        }

        const [records] = await db.execute(`
            SELECT br.*, b.id as book_real_id, b.title, u.full_name, u.card_number
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            JOIN users u ON br.user_id = u.id
            WHERE br.id = ?
        `, [borrowRecordId]);

        if (records.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy phiếu mượn' });
        }
        const record = records[0];

        // Bảo vệ phiếu mượn có hồ sơ sự cố (GĐ3.2.7)
        await CirculationQuotaService.assertBorrowRecordNotIncidentProtected(record.id);

        if (isOwnerRole(req.user.role)) {
            return res.status(403).json({ message: 'Chủ thư viện chỉ giám sát hệ thống, không thao tác gia hạn phiếu mượn' });
        }
        if (!isOperationalStaff(req.user.role) && Number(record.user_id) !== Number(userId)) {
            return res.status(403).json({ message: 'Bạn chỉ có quyền gia hạn phiếu mượn của chính mình' });
        }

        if (record.status !== 'borrowing') {
            return res.status(400).json({ message: 'Chỉ có thể gia hạn phiếu mượn đang trong trạng thái mượn' });
        }

        // Quy tắc 0: Kiểm tra trạng thái tài khoản, đình chỉ, sách quá hạn khác và hồ sơ sự cố / khắc phục chưa xong
        const [readerRows] = await db.execute(
            'SELECT id, status, suspended_until FROM users WHERE id = ?',
            [record.user_id]
        );
        if (readerRows.length === 0 || readerRows[0].status !== 'active') {
            return res.status(403).json({
                message: 'Không thể gia hạn: Tài khoản độc giả đang bị khóa hoặc chưa kích hoạt!'
            });
        }
        const readerSuspendedUntil = readerRows[0].suspended_until ? new Date(readerRows[0].suspended_until) : null;
        if (readerSuspendedUntil && readerSuspendedUntil.getTime() > Date.now()) {
            const suspendedFormatted = readerSuspendedUntil.toLocaleDateString('vi-VN');
            return res.status(400).json({
                message: `Không thể gia hạn: Độc giả đang bị tạm ngưng quyền mượn đến hết ${suspendedFormatted}!`
            });
        }

        const [otherOverdueRows] = await db.execute(
            `SELECT id FROM borrow_records
             WHERE user_id = ?
               AND (
                 status IN ('borrowing', 'overdue')
                 OR (status = 'returned_drop_box' AND drop_box_status = 'pending_audit')
               )
               AND DATE(due_date) < CURDATE()
             LIMIT 1`,
            [record.user_id]
        );
        if (otherOverdueRows.length > 0) {
            return res.status(400).json({
                message: 'Không thể gia hạn: Độc giả đang có sách quá hạn chưa hoàn tất đối soát trả sách!'
            });
        }

        let hasOpenIncident = false;
        try {
            const [openInc] = await db.execute(
                `SELECT dbi.id
                 FROM drop_box_incidents dbi
                 JOIN borrow_records br ON dbi.borrow_record_id = br.id
                 WHERE br.user_id = ? AND dbi.status <> 'resolved'
                 LIMIT 1`,
                [record.user_id]
            );
            hasOpenIncident = openInc.length > 0;
        } catch (e) {
            if (e && e.code && e.code !== 'ER_NO_SUCH_TABLE') throw e;
        }

        let hasPendingRemediation = false;
        try {
            const [pendingRem] = await db.execute(
                `SELECT id FROM fines
                 WHERE user_id = ?
                   AND (
                     remediation_status = 'pending_remediation'
                     OR (violation_type IN ('damaged', 'lost') AND status = 'unpaid')
                   )
                 LIMIT 1`,
                [record.user_id]
            );
            hasPendingRemediation = pendingRem.length > 0;
        } catch (e) {
            if (e && e.code && e.code !== 'ER_NO_SUCH_TABLE') throw e;
        }

        if (hasOpenIncident || hasPendingRemediation) {
            return res.status(400).json({
                message: 'Không thể gia hạn: Độc giả đang có hồ sơ sự cố / biên bản sách hư hỏng hoặc mất chưa hoàn tất khắc phục!'
            });
        }

        // Quy tắc 1: Kiểm tra quá hạn (So sánh theo ngày lịch 00:00:00)
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const dueDate = new Date(record.due_date);
        dueDate.setHours(0, 0, 0, 0);
        if (today.getTime() > dueDate.getTime()) {
            return res.status(400).json({ 
                message: 'Cuốn sách này đã quá hạn hoàn trả, không thể gia hạn. Vui lòng mang sách trả tại Quầy hoặc Hòm 24/7 để mở khóa quyền mượn!' 
            });
        }

        // Quy tắc 2: Tối đa 1 lần gia hạn / 7 ngày
        const renewalCount = parseInt(record.renewal_count || 0);
        if (renewalCount >= 1) {
            return res.status(400).json({ 
                message: 'Mỗi lượt mượn chỉ được gia hạn tối đa 1 lần (+7 ngày). Bạn đã sử dụng lượt gia hạn cho cuốn sách này rồi!' 
            });
        }

        // Quy tắc 3: Kiểm tra hàng đợi đặt trước từ độc giả khác (đủ toàn bộ trạng thái hàng đợi đang hoạt động)
        const [waitingReservations] = await db.execute(
            "SELECT id, user_id FROM reservations WHERE book_id = ? AND status IN ('waiting', 'pending', 'notified', 'accepted', 'ready') AND user_id != ?",
            [record.book_real_id, record.user_id]
        );
        if (waitingReservations.length > 0) {
            return res.status(400).json({ 
                message: `Không thể gia hạn cuốn "${record.title}" do hiện tại đang có độc giả khác đặt trước trong hàng đợi. Vui lòng hoàn trả sách đúng hạn!` 
            });
        }

        // Cộng thêm 7 ngày vào hạn trả hiện tại
        const newDueDate = new Date(dueDate);
        newDueDate.setHours(12, 0, 0, 0);
        newDueDate.setDate(newDueDate.getDate() + 7);

        await db.execute('UPDATE borrow_records SET due_date = ?, renewal_count = renewal_count + 1 WHERE id = ?', [
            toLocalDateString(newDueDate),
            borrowRecordId
        ]);

        await db.execute(
            'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
            [userId, 'RENEW', 'borrow_records', borrowRecordId, `Gia hạn mượn sách "${record.title}" thêm 7 ngày (Lượt 1/1 - Hạn mới: ${newDueDate.toLocaleDateString('vi-VN')})`]
        );

        // Đánh dấu đã đọc các thông báo nhắc hạn cũ của cuốn sách này
        await db.execute(
            'UPDATE notifications SET is_read = TRUE WHERE user_id = ? AND (message LIKE ? OR title LIKE ?)',
            [record.user_id, `%${record.title}%`, `%${record.title}%`]
        ).catch(() => {});

        // Gửi thông báo cho độc giả
        await db.execute(
            'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
            [
                record.user_id,
                `✅ Gia hạn nhanh 1-Chạm (+7 ngày): «${record.title}»`,
                `Cuốn sách "${record.title}" đã được gia hạn thêm 7 ngày (Lượt 1/1). Hạn trả mới: ${newDueDate.toLocaleDateString('vi-VN')}.`
            ]
        );

        // Gửi thông báo cho toàn bộ nhân sự
        await notifyAllStaff(
            'Độc giả gia hạn mượn sách',
            `Độc giả ${record.full_name} (${record.card_number || 'ID: #' + record.user_id}) vừa gia hạn mượn cuốn "${record.title}" thêm 7 ngày (Hạn mới: ${newDueDate.toLocaleDateString('vi-VN')}).`,
            'info'
        );

        res.status(200).json({
            message: 'Gia hạn sách thành công thêm 7 ngày (1/1)!',
            newDueDate: newDueDate.toLocaleDateString('vi-VN'),
            renewalCount: renewalCount + 1
        });
    } catch (error) {
        console.error('Lỗi khi gia hạn sách:', error);
        res.status(500).json({ message: 'Lỗi server khi gia hạn sách' });
    }
};

// GET /api/borrow/reader-checkout-info/:cardNumber
exports.getReaderCheckoutInfo = async (req, res) => {
    let { cardNumber } = req.params;
    try {
        let rawCode = decodeURIComponent(cardNumber || '').trim();
        if (!rawCode) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã thẻ hoặc mã QR để tra cứu' });
        }

        // 1. Nếu mã nhập vào là mã sách thì báo lỗi rõ ràng ngay lập tức
        if (rawCode.startsWith('QR-BK-') || rawCode.startsWith('BK-') || rawCode.startsWith('BOOK-') || rawCode.startsWith('LIB-BK-') || rawCode.includes('-BK-')) {
            const [copies] = await db.execute(`
                SELECT bc.*, b.title
                FROM book_copies bc
                JOIN books b ON bc.book_id = b.id
                WHERE bc.qr_code = ?
            `, [rawCode]);

            const bookDetail = copies.length > 0 ? `cuốn sách "${copies[0].title}"` : 'sách';
            return res.status(400).json({
                message: `Mã [${rawCode}] là mã định danh ${bookDetail}, không phải mã thẻ độc giả. Quầy tiếp nhận chỉ tra cứu thẻ độc giả, vui lòng nhập đúng mã thẻ (VD: LIB-RD-000003)!`
            });
        }

        // 2. Tìm độc giả theo mọi định dạng mã
        const found = await findUserByAnyCode(rawCode);
        let user = found?.user || null;
        let targetReservationId = found?.targetResId || null;

        if (!user) {
            return res.status(404).json({ message: `Không tìm thấy thông tin độc giả với mã [${rawCode}]. Vui lòng kiểm tra lại!` });
        }

        // Đồng bộ sổ quá hạn & đánh giá toàn diện quyền mượn (Quá hạn / Tạm ngưng / Chờ khắc phục / Đủ điều kiện)
        await syncOverdueFines(user.id);
        const circulationStatus = await getReaderCirculationStatus(user.id);
        const maxBooks = circulationStatus?.configs?.maxBooksPerUser || 5;
        const maxBorrowDays = circulationStatus?.configs?.maxBorrowDays || 14;

        await cleanupExpiredBorrowRequests();

        // 0. Tự động đồng bộ dọn dẹp: Nếu độc giả đang thực sự giữ cuốn sách nào (status='borrowing'),
        // thì toàn bộ yêu cầu giữ chỗ online ('pending') hoặc đặt trước ('accepted', 'ready', 'pending')
        // của đầu sách đó phải được cập nhật hoàn tất ngay lập tức
        await db.execute(`
            UPDATE borrow_requests brq
            JOIN book_copies bc ON bc.book_id = brq.book_id
            JOIN borrow_records br ON br.book_copy_id = bc.id AND br.user_id = brq.user_id AND br.status = 'borrowing'
            SET brq.status = 'borrowed'
            WHERE brq.user_id = ? AND brq.status = 'pending'
        `, [user.id]);

        await db.execute(`
            UPDATE reservations r
            JOIN book_copies bc ON bc.book_id = r.book_id
            JOIN borrow_records br ON br.book_copy_id = bc.id AND br.user_id = r.user_id AND br.status = 'borrowing'
            SET r.status = 'completed'
            WHERE r.user_id = ? AND r.status IN ('pending', 'accepted', 'ready')
        `, [user.id]);

        // 1. Get pending online borrow requests (Sách độc giả đăng ký mượn trước khi đến thư viện - Giữ chỗ 24h)
        // Loại trừ những đầu sách mà độc giả đã đang mượn
        const [borrowRequests] = await db.execute(`
            SELECT brq.id as request_id, brq.id as reservation_id, brq.request_date, brq.expires_at, brq.status as request_status,
                   IFNULL(TIMESTAMPDIFF(HOUR, NOW(), IFNULL(brq.expires_at, DATE_ADD(brq.request_date, INTERVAL 24 HOUR))), 24) as time_left_hours,
                   IFNULL(TIMESTAMPDIFF(MINUTE, NOW(), IFNULL(brq.expires_at, DATE_ADD(brq.request_date, INTERVAL 24 HOUR))), 1440) as time_left_minutes,
                   'borrow_request' as item_type,
                   b.id as book_id, b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location
            FROM borrow_requests brq
            JOIN books b ON brq.book_id = b.id
            WHERE brq.user_id = ? AND brq.status = 'pending'
              AND brq.book_id NOT IN (
                  SELECT bc2.book_id 
                  FROM borrow_records br2 
                  JOIN book_copies bc2 ON br2.book_copy_id = bc2.id 
                  WHERE br2.user_id = ? AND br2.status = 'borrowing'
              )
            ORDER BY brq.request_date DESC
        `, [user.id, user.id]);

        // 2. Get accepted/ready reservations (Sách đặt trước độc giả đã xác nhận mượn, đang giữ tại quầy)
        // Loại trừ những đầu sách mà độc giả đã đang mượn
        const [readyReservations] = await db.execute(`
            SELECT r.id as reservation_id, r.id as request_id, r.reservation_date, r.status as reservation_status,
                   'reservation' as item_type,
                   b.id as book_id, b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location
            FROM reservations r
            JOIN books b ON r.book_id = b.id
            WHERE r.user_id = ? AND r.status IN ('accepted', 'ready')
              AND r.book_id NOT IN (
                  SELECT bc2.book_id 
                  FROM borrow_records br2 
                  JOIN book_copies bc2 ON br2.book_copy_id = bc2.id 
                  WHERE br2.user_id = ? AND br2.status = 'borrowing'
              )
            ORDER BY r.reservation_date DESC
        `, [user.id, user.id]);

        // Gộp lại để tương thích ngược với dữ liệu cũ
        const pendingRequests = [...borrowRequests, ...readyReservations];

        await ensureExitPassesForAllBorrowRecords();

        // Lấy danh sách sách đang mượn kèm trạng thái kỷ luật
        const [rawActiveBorrows] = await db.execute(`
            SELECT br.id, br.borrow_date, br.due_date, br.renewal_count, b.title as book_title, b.cover_image, b.id as book_id,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                   bc.qr_code, GREATEST(0, DATEDIFF(CURDATE(), br.due_date)) as overdue_days,
                   f.id as paid_fine_id, f.status as fine_status,
                   IFNULL(f.violation_type, 'overdue') as violation_type,
                   IFNULL(f.remediation_status, 'none') as remediation_status,
                   IFNULL(f.resolved_at, f.paid_at) as fine_paid_at
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            LEFT JOIN fines f ON f.borrow_record_id = br.id
            WHERE br.user_id = ? AND br.status = 'borrowing'
            ORDER BY br.due_date ASC
        `, [user.id]);

        const activeBorrowMap = new Map();
        for (const row of rawActiveBorrows) {
            if (!activeBorrowMap.has(row.id)) {
                activeBorrowMap.set(row.id, row);
            }
        }
        const activeBorrows = Array.from(activeBorrowMap.values());

        // Lấy các Phiếu mượn chính thức (PM-BRW-...) để gắn mã phiếu vào từng sách đang mượn
        const [exitPassRows] = await db.execute(`
            SELECT ep.*, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.status as reader_status,
                   TIMESTAMPDIFF(MINUTE, NOW(), ep.expires_at) as minutes_left
            FROM exit_passes ep
            JOIN users u ON ep.user_id = u.id
            WHERE ep.user_id = ?
            ORDER BY ep.created_at DESC
            LIMIT 50
        `, [user.id]);
        const parsedReaderPasses = parsePassesWithItems(exitPassRows);

        // Tính số ngày quá hạn của sách đang mượn (không thu tiền phạt) & gắn mã phiếu mượn gốc
        const enrichedActiveBorrows = activeBorrows.map(loan => {
            const { overdueDays } = calculateOverdue(loan.due_date);
            const passCode = resolveBorrowSlipCodeForRecord(parsedReaderPasses, {
                userId: user.id,
                qrCode: loan.qr_code,
                borrowDate: loan.borrow_date,
                recordId: loan.id,
            });
            return {
                ...loan,
                pass_code: passCode,
                overdue_days: overdueDays,
                fine_amount: 0,
                renewal_count: Number(loan.renewal_count) || 0,
                fine_already_paid: false,
                fine_paid_amount: 0,
                fine_payment_method: null,
                fine_payment_channel: null,
                fine_paid_at: null
            };
        });

        // Lấy các vi phạm hiện hành (quá hạn hoặc hư hỏng/mất chờ khắc phục) của độc giả
        const [unpaidFines] = await db.execute(`
            SELECT f.id, 0 as amount, f.reason, f.status,
                   IFNULL(f.violation_type, 'overdue') as violation_type,
                   IFNULL(f.severity, 'none') as severity,
                   IFNULL(f.remediation_status, 'active_overdue') as remediation_status,
                   f.remediation_action, f.created_at,
                   b.title as book_title, bc.qr_code as book_copy_qr
            FROM fines f
            LEFT JOIN borrow_records br ON f.borrow_record_id = br.id
            LEFT JOIN book_copies bc ON br.book_copy_id = bc.id
            LEFT JOIN books b ON bc.book_id = b.id
            WHERE f.user_id = ? AND (f.status = 'unpaid' OR f.remediation_status = 'pending_remediation')
            ORDER BY f.created_at DESC
        `, [user.id]);

        const totalUnpaidFines = 0;

        // Đếm số lượt mượn trong tháng hiện tại
        const [monthlyBorrows] = await db.execute(`
            SELECT COUNT(*) as count 
            FROM borrow_records 
            WHERE user_id = ? AND MONTH(borrow_date) = MONTH(CURDATE()) AND YEAR(borrow_date) = YEAR(CURDATE())
        `, [user.id]);
        const monthlyBorrowCount = parseInt(monthlyBorrows[0]?.count || 0);

        // Đếm số sách quá hạn
        const overdueLoansCount = enrichedActiveBorrows.filter(b => b.overdue_days > 0).length;

        // Đánh giá khả năng mượn theo quy chế (quá hạn, tạm ngưng, chờ khắc phục, khóa thẻ + hạn mức sách)
        let canBorrow = true;
        let borrowBlockReason = null;

        if (circulationStatus && !circulationStatus.eligibleToBorrow) {
            canBorrow = false;
            borrowBlockReason = circulationStatus.blockReason;
        } else if (activeBorrows.length >= maxBooks) {
            canBorrow = false;
            borrowBlockReason = `Độc giả đang giữ ${activeBorrows.length}/${maxBooks} cuốn chưa trả (đã đạt giới hạn tối đa ${maxBooks} cuốn/độc giả). Cần trả bớt sách để mượn tiếp!`;
        }

        // Phiếu mượn nháp đang hoạt động (nếu có)
        const [draftRows] = await db.execute(`
            SELECT d.*, 
                   TIMESTAMPDIFF(HOUR, NOW(), d.expires_at) as time_left_hours,
                   TIMESTAMPDIFF(MINUTE, NOW(), d.expires_at) as time_left_minutes
            FROM borrow_drafts d
            WHERE d.user_id = ? AND d.status = 'pending' AND d.expires_at > NOW()
            ORDER BY d.created_at DESC
            LIMIT 1
        `, [user.id]);

        let activeDraft = null;
        let draftWillExceedLimit = false;
        let draftExceedReason = null;

        if (draftRows.length > 0) {
            const d = draftRows[0];
            await autoLockCopiesForPendingDrafts(d.id);
            const [rawItems] = await db.execute(`
                SELECT di.id as item_id, di.book_id, di.book_copy_id, di.status as item_status,
                       b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                       COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                       bc.qr_code as copy_qr_code, bc.status as copy_status
                FROM borrow_draft_items di
                JOIN books b ON di.book_id = b.id
                LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
                WHERE di.draft_id = ?
            `, [d.id]);
            const items = sortDraftItemsByPickPath(rawItems);
            const verifiedCount = items.filter(it => it.book_copy_id != null).length;
            const allVerified = items.length > 0 && verifiedCount === items.length;
            activeDraft = { ...d, items, verified_count: verifiedCount, all_verified: allVerified };

            if (activeBorrows.length + items.length > maxBooks) {
                draftWillExceedLimit = true;
                draftExceedReason = `Phiếu mượn online ${d.draft_code} gồm ${items.length} cuốn sách. Độc giả đang giữ ${activeBorrows.length}/${maxBooks} cuốn. Nếu duyệt thêm phiếu này sẽ thành ${activeBorrows.length + items.length}/${maxBooks} cuốn (vượt quá giới hạn tối đa ${maxBooks} cuốn/độc giả)! Cần trả bớt sách trước khi duyệt.`;
            }
        }

            // Recent Official Borrow Slips (Phiếu mượn chính thức PM-BRW-...) for this reader
            const exitPasses = await Promise.all(
                exitPassRows.slice(0, 10).map(async (ep) => {
                    const enriched = await enrichExitPassWithBorrowRecords(ep);
                    return {
                        ...ep,
                        pass_code: (ep.pass_code || '').replace(/^PASS-EXP-/i, 'PM-BRW-'),
                        items: enriched.items,
                        borrowDate: enriched.borrowDate,
                        dueDate: enriched.dueDate,
                        librarianName: enriched.librarianName,
                        minutesLeft: Math.max(0, ep.minutes_left || 0)
                    };
                })
            );
            const activeExitPass = exitPasses.length > 0 ? exitPasses[0] : null;

            // Sách độc giả đã thả vào hòm trả 24/7 đang chờ thủ thư đối soát
            const [dropBoxPendingLoans] = await db.execute(`
                SELECT br.id, br.drop_box_at, br.drop_box_status, br.drop_box_audit_note,
                       b.title as book_title, bc.qr_code, b.cover_image, br.due_date,
                       COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location
                FROM borrow_records br
                JOIN book_copies bc ON br.book_copy_id = bc.id
                JOIN books b ON bc.book_id = b.id
                WHERE br.user_id = ? AND (br.status = 'returned_drop_box' OR (br.is_drop_box = 1 AND br.drop_box_status = 'pending_audit'))
                ORDER BY br.drop_box_at DESC
            `, [user.id]);

            await ensureReturnSlipsSchema();

            // Phiếu trả sách điện tử (RT-...) gần nhất của độc giả
            const [returnSlipRows] = await db.execute(`
                SELECT rs.*, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.status as reader_status,
                       p.full_name as librarian_name
                FROM return_slips rs
                JOIN users u ON rs.user_id = u.id
                LEFT JOIN users p ON rs.processed_by = p.id
                WHERE rs.user_id = ?
                ORDER BY rs.returned_at DESC, rs.id DESC
                LIMIT 20
            `, [user.id]);
            const returnSlips = returnSlipRows.map(normalizeReturnSlipRow);

            // Lịch sử mượn trả đầy đủ trong hồ sơ độc giả (liên kết cả Phiếu mượn PM-... và Phiếu trả RT-...)
            const [recentHistoryRows] = await db.execute(`
                SELECT br.id, br.user_id, br.borrow_date, br.due_date, br.return_date, br.status,
                       br.is_drop_box, br.drop_box_at, br.drop_box_status, br.drop_box_audit_note, br.drop_box_audited_at,
                       br.return_slip_id, br.return_condition, br.return_condition_note,
                       rs.return_code as return_slip_code, rs.returned_at as return_slip_returned_at,
                       b.title as book_title, bc.qr_code,
                       p.full_name as processed_by_name,
                       auditor.full_name as drop_box_audited_by_name
                FROM borrow_records br
                JOIN book_copies bc ON br.book_copy_id = bc.id
                JOIN books b ON bc.book_id = b.id
                LEFT JOIN return_slips rs ON br.return_slip_id = rs.id
                LEFT JOIN users p ON br.processed_by = p.id
                LEFT JOIN users auditor ON br.drop_box_audited_by = auditor.id
                WHERE br.user_id = ?
                ORDER BY br.borrow_date DESC, br.id DESC
                LIMIT 30
            `, [user.id]);

            const recentHistory = recentHistoryRows.map(r => {
                const isDropBox = Boolean(r.is_drop_box === 1 || r.status === 'returned_drop_box' || r.drop_box_at);
                const passCode = resolveBorrowSlipCodeForRecord(parsedReaderPasses, {
                    userId: user.id,
                    qrCode: r.qr_code,
                    borrowDate: r.borrow_date,
                    recordId: r.id,
                });
                return {
                    ...r,
                    pass_code: passCode,
                    is_drop_box: isDropBox,
                    return_method: isDropBox ? 'drop_box' : (r.return_date ? 'counter' : null),
                };
            });

            res.status(200).json({
                type: 'reader',
                reader: user,
                borrowRequests,
                readyReservations,
                pendingRequests,
                activeBorrows: enrichedActiveBorrows,
                dropBoxPendingLoans,
                unpaidFines,
                totalUnpaidFines,
                monthlyBorrowCount,
                overdueLoansCount,
                canBorrow,
                borrowBlockReason,
                circulationStatus: circulationStatus
                    ? {
                        primaryStatus: circulationStatus.primaryStatus,
                        restrictions: circulationStatus.restrictions,
                        isOverdue: circulationStatus.isOverdue,
                        overdueCount: circulationStatus.overdueCount,
                        isSuspended: circulationStatus.isSuspended,
                        suspendedUntil: circulationStatus.suspendedUntil,
                        suspendedUntilFormatted: circulationStatus.suspendedUntilFormatted,
                        suspensionRemainingDays: circulationStatus.suspensionRemainingDays,
                        isPendingRemediation: circulationStatus.isPendingRemediation,
                        pendingRemediationCount: circulationStatus.pendingRemediationCount,
                        pendingRemediations: circulationStatus.pendingRemediations,
                        eligibleToBorrow: circulationStatus.eligibleToBorrow,
                        eligibleToReserve: circulationStatus.eligibleToReserve,
                        blockReason: circulationStatus.blockReason,
                        configs: circulationStatus.configs
                    }
                    : null,
                maxBooks,
                maxBorrowDays,
                targetReservationId,
                targetDraftCode: found?.targetDraftCode || null,
                activeDraft,
                activeExitPass,
                exitPasses,
                returnSlips,
                recentHistory,
                draftWillExceedLimit,
                draftExceedReason,
                scannedCode: rawCode,
                bookCopy: null
            });
        } catch (error) {
            console.error('Lỗi khi lấy thông tin mượn độc giả:', error);
            res.status(500).json({ message: 'Lỗi server' });
        }
    };

// POST /api/borrow/approve-reservation
exports.approveReservation = async (req, res) => {
    const { reservationId, bookCopyQr, bookQrCode } = req.body;
    const targetBookQr = (bookCopyQr || bookQrCode || '').trim();
    const processedBy = req.user.id;

    try {
        if (!reservationId) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã yêu cầu mượn' });
        }

        if (!targetBookQr) {
            return res.status(400).json({ 
                message: 'Vui lòng quét mã QR trên cuốn sách vật lý mà độc giả mang tới bàn để hoàn tất cho mượn!' 
            });
        }

        // Tìm trong borrow_requests trước, nếu không có thì tìm trong reservations
        let isBorrowRequest = false;
        let resv = null;

        const [requests] = await db.execute(`
            SELECT brq.*, u.id as u_id, u.full_name, u.card_number, u.status as user_status,
                   b.id as book_id, b.title as book_title, b.available_copies
            FROM borrow_requests brq
            JOIN users u ON brq.user_id = u.id
            JOIN books b ON brq.book_id = b.id
            WHERE brq.id = ?
        `, [reservationId]);

        if (requests.length > 0) {
            isBorrowRequest = true;
            resv = requests[0];
        } else {
            const [resvs] = await db.execute(`
                SELECT r.*, u.id as u_id, u.full_name, u.card_number, u.status as user_status,
                       b.id as book_id, b.title as book_title, b.available_copies
                FROM reservations r
                JOIN users u ON r.user_id = u.id
                JOIN books b ON r.book_id = b.id
                WHERE r.id = ?
            `, [reservationId]);

            if (resvs.length > 0) {
                resv = resvs[0];
            }
        }

        if (!resv) {
            return res.status(404).json({ message: 'Không tìm thấy yêu cầu mượn này' });
        }

        if (resv.status === 'completed' || resv.status === 'fulfilled') {
            return res.status(400).json({ message: 'Yêu cầu mượn này đã được xử lý trao sách trước đó' });
        }
        if (resv.status === 'cancelled') {
            return res.status(400).json({ message: 'Yêu cầu mượn này đã bị hủy' });
        }
        if (!isBorrowRequest && !['accepted', 'ready'].includes(resv.status)) {
            return res.status(400).json({
                message: `Phiếu đặt trước #${resv.id} đang ở trạng thái "${resv.status}", chưa ở trạng thái hợp lệ để giao sách (chỉ chấp nhận accepted hoặc ready)!`
            });
        }
        if (resv.expires_at && new Date(resv.expires_at).getTime() <= Date.now()) {
            return res.status(400).json({
                message: `Yêu cầu giữ sách #${resv.id} đã hết hạn (${new Date(resv.expires_at).toLocaleString('vi-VN')}), không thể giao sách!`
            });
        }

        // Kiểm tra quy chế mượn (Eligibility)
        const eligibility = await checkBorrowEligibility(resv.u_id);
        if (!eligibility.allowed) {
            return res.status(400).json({ message: eligibility.message });
        }

        // Tìm đúng bản sao sách theo mã QR quét được từ cuốn sách vật lý
        const [copies] = await db.execute(
            'SELECT bc.*, b.title as copy_book_title FROM book_copies bc JOIN books b ON bc.book_id = b.id WHERE bc.qr_code = ?',
            [targetBookQr]
        );
        if (copies.length === 0) {
            return res.status(404).json({ 
                message: `Mã QR sách [${targetBookQr}] không tồn tại trong hệ thống thư viện!` 
            });
        }
        const copy = copies[0];

        // ĐỐI SOÁT CHẶT CHẼ: Cuốn sách vật lý độc giả cầm tới phải thuộc đúng đầu sách đã đăng ký
        if (copy.book_id !== resv.book_id) {
            return res.status(400).json({ 
                message: `MÃ SÁCH KHÔNG KHỚP: Cuốn sách độc giả mang tới là "${copy.copy_book_title}" (${copy.qr_code}), nhưng độc giả đã đăng ký mượn cuốn "${resv.book_title}". Vui lòng yêu cầu độc giả lấy đúng sách!` 
            });
        }

        // Kiểm tra trạng thái bản sao
        if (copy.status !== 'available') {
            return res.status(400).json({ 
                message: `Bản sao sách [${copy.qr_code}] hiện không ở trạng thái sẵn sàng (Trạng thái: ${copy.status}). Vui lòng chọn bản sao khác sẵn có trong kho!` 
            });
        }

        const maxBorrowDays = eligibility.maxBorrowDays;
        const dueDate = new Date();
        dueDate.setDate(dueDate.getDate() + maxBorrowDays);

        const connection = await db.getConnection();
        await connection.beginTransaction();
        try {
            // Khóa bi quan độc giả và kiểm tra lại hạn ngạch trong transaction (GĐ3.3 Quota Concurrency Guard)
            await connection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [resv.u_id]);
            const quotaCheck = await CirculationQuotaService.validateBorrowEligibility(resv.u_id, 1, eligibility.maxBooks || 5, connection);
            if (!quotaCheck.eligible) {
                await connection.rollback();
                return res.status(400).json({ message: quotaCheck.reason });
            }

            // Tạo bản ghi mượn chính xác với bản sao vừa quét
            await connection.execute(
                'INSERT INTO borrow_records (user_id, book_copy_id, due_date, status, processed_by) VALUES (?, ?, ?, "borrowing", ?)',
                [resv.u_id, copy.id, toLocalDateString(dueDate), processedBy]
            );

            // Cập nhật trạng thái bản sao -> borrowed
            await connection.execute('UPDATE book_copies SET status = "borrowed" WHERE id = ?', [copy.id]);

            // Không trừ lại available_copies cho cả borrow_requests lẫn reservations (đã trừ tạm giữ khi đăng ký / chuyển lượt notified)

            // Cập nhật trạng thái phiếu đăng ký / đặt trước -> completed / borrowed
            if (isBorrowRequest) {
                await connection.execute('UPDATE borrow_requests SET status = "borrowed" WHERE id = ?', [resv.id]);
            } else {
                await connection.execute('UPDATE reservations SET status = "completed" WHERE id = ?', [resv.id]);
            }

            // Đồng bộ đóng mọi yêu cầu mượn online, phiếu nháp liên kết và đặt trước cùng đầu sách của độc giả này
            await connection.execute(
                'UPDATE borrow_requests SET status = "borrowed" WHERE user_id = ? AND book_id = ? AND status = "pending"',
                [resv.u_id, resv.book_id]
            );
            await connection.execute(
                `UPDATE borrow_draft_items di
                 JOIN borrow_drafts d ON di.draft_id = d.id
                 SET di.status = 'borrowed', di.book_copy_id = COALESCE(di.book_copy_id, ?)
                 WHERE d.user_id = ? AND di.book_id = ? AND d.status = 'pending' AND di.status = 'pending'`,
                [copy.id, resv.u_id, resv.book_id]
            );
            await connection.execute(
                'UPDATE reservations SET status = "completed" WHERE user_id = ? AND book_id = ? AND status IN ("pending", "accepted", "ready")',
                [resv.u_id, resv.book_id]
            );

            // Ghi nhật ký hoạt động
            await connection.execute(
                'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
                [processedBy, 'BORROW', 'borrow_records', copy.id, `Thủ thư quét khớp mã bản sao ${copy.qr_code} và duyệt trao sách "${resv.book_title}" cho độc giả ${resv.full_name}`]
            );

            // Gửi thông báo cho độc giả
            await connection.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                [
                    resv.u_id,
                    'Đã nhận sách tại quầy',
                    `Thủ thư đã quét xác thực bản sao sách (${copy.qr_code}) và bàn giao thành công cuốn "${resv.book_title}" cho bạn. Hạn trả sách: ${dueDate.toLocaleDateString('vi-VN')}.`
                ]
            );

            // Gửi thông báo cho ban thư viện
            await notifyAllStaff(
                'Độc giả nhận sách đặt trước tại quầy',
                `Độc giả ${resv.full_name} (${resv.card_number || 'ID: #' + resv.u_id}) vừa nhận cuốn "${resv.book_title}" (Mã bản sao: ${copy.qr_code}). Hạn trả: ${dueDate.toLocaleDateString('vi-VN')}.`,
                'info'
            );

            await connection.commit();
            res.status(200).json({
                message: `Đã đối soát khớp mã QR và trao cuốn "${resv.book_title}" (Mã bản sao: ${copy.qr_code}) cho độc giả ${resv.full_name}!`,
                data: {
                    readerName: resv.full_name,
                    bookTitle: resv.book_title,
                    dueDate: dueDate.toLocaleDateString('vi-VN'),
                    copyQr: copy.qr_code
                }
            });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi duyệt mượn sách:', error);
        res.status(500).json({ message: 'Lỗi server khi duyệt mượn sách' });
    }
};

// GET /api/borrow/check-copy/:qrCode
exports.checkBookCopy = async (req, res) => {
    const normalizedQr = extractBookCopyQr(req.params.qrCode);
    try {
        if (!normalizedQr) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã QR bản sao sách' });
        }

        // Tự động dọn dẹp các yêu cầu giữ chỗ đã hết hạn trước khi kiểm tra
        await cleanupExpiredBorrowRequests();

        const [copies] = await db.execute(`
            SELECT bc.id, bc.book_id, bc.qr_code, bc.status, bc.condition_note,
                   b.title as book_title, b.isbn, b.cover_image, b.available_copies, b.total_copies,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                   br.id as active_borrow_id, br.user_id as borrower_user_id, br.borrow_date, br.due_date,
                   br.status as borrow_status, br.is_drop_box, br.drop_box_at, br.drop_box_status, br.drop_box_audit_note,
                   u.full_name as borrower_name, u.card_number as borrower_card_number,
                   a.name as author_name, c.name as category_name
            FROM book_copies bc
            JOIN books b ON bc.book_id = b.id
            LEFT JOIN authors a ON b.author_id = a.id
            LEFT JOIN categories c ON b.category_id = c.id
            LEFT JOIN borrow_records br ON bc.id = br.book_copy_id AND br.status IN ('borrowing', 'returned_drop_box')
            LEFT JOIN users u ON br.user_id = u.id
            WHERE bc.qr_code = ?
        `, [normalizedQr]);

        if (copies.length === 0) {
            return res.status(404).json({ message: `Mã QR [${normalizedQr}] không tồn tại trong hệ thống thư viện` });
        }

        const copy = copies[0];

        // Lấy danh sách các yêu cầu giữ chỗ online 24h & đặt trước đang còn hiệu lực của đầu sách này
        const holdRows = await getActiveHoldsForBook(copy.book_id);

        // Đếm số lượng bản sao đang có sẵn trên kệ của đầu sách này (status = 'available')
        const [availCopiesRows] = await db.execute(
            'SELECT COUNT(*) as count FROM book_copies WHERE book_id = ? AND status = "available"',
            [copy.book_id]
        );
        const availablePhysicalCopies = availCopiesRows[0]?.count || 0;
        const holdCount = holdRows.length;
        const freeCopies = Math.max(0, availablePhysicalCopies - holdCount);
        const allCopiesHeld = holdCount > 0 && availablePhysicalCopies <= holdCount;

        // Kiểm tra xem bản sao cụ thể này có đang được bạn đọc nào giữ riêng không
        const specificHold = holdRows.find(h => h.book_copy_id === copy.id);

        copy.holds = holdRows;
        copy.hold_count = holdCount;
        copy.available_physical_copies = availablePhysicalCopies;
        copy.free_copies = freeCopies;
        copy.all_copies_held = allCopiesHeld;
        copy.is_this_copy_held = Boolean(specificHold);
        copy.is_drop_box_pending = copy.borrow_status === 'returned_drop_box' || (Boolean(copy.is_drop_box) && copy.drop_box_status === 'pending_audit');

        const isOwnLoan = Boolean(copy.active_borrow_id && Number(copy.borrower_user_id) === Number(req.user.id));
        const ownActiveCopies = req.user.role === 'reader'
            ? await getCallerActiveBorrowCopies(req.user.id)
            : [];
        const dropBoxEligibility = evaluateDropBoxEligibility({
            copy,
            callerUser: req.user,
            ownActiveCopies,
        });
        copy.is_own_loan = isOwnLoan;
        copy.can_return_by_caller = dropBoxEligibility.eligible;
        copy.drop_box_eligibility = {
            eligible: dropBoxEligibility.eligible,
            reason_code: dropBoxEligibility.reason_code,
            reason: dropBoxEligibility.reason,
            suggested_qr_codes: dropBoxEligibility.suggested_qr_codes,
            same_book_qr_code: dropBoxEligibility.same_book_qr_code,
        };

        // Ẩn thông tin cá nhân của người đang mượn/giữ chỗ khi người gọi là độc giả
        const canViewPii = ['admin', 'librarian', 'owner'].includes(req.user.role);
        if (copy.active_borrow_id && copy.borrower_user_id && (canViewPii || isOwnLoan)) {
            copy.borrow_record_id = copy.active_borrow_id;
            const [readerPasses] = await db.execute(
                'SELECT id, user_id, pass_code, items_summary, created_at FROM exit_passes WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
                [copy.borrower_user_id]
            );
            copy.pass_code = resolveBorrowSlipCodeForRecord(parsePassesWithItems(readerPasses), {
                userId: copy.borrower_user_id,
                qrCode: copy.qr_code,
                borrowDate: copy.borrow_date,
                recordId: copy.active_borrow_id,
            });
        }
        if (!canViewPii) {
            if (!isOwnLoan) {
                delete copy.borrower_user_id;
                delete copy.borrower_name;
                delete copy.borrower_card_number;
                delete copy.borrow_date;
                delete copy.due_date;
                delete copy.drop_box_at;
                delete copy.drop_box_audit_note;
            }
            copy.holds = holdRows.map((h) => {
                if (Number(h.user_id) === Number(req.user.id)) {
                    return h;
                }
                return {
                    hold_id: h.hold_id,
                    hold_type: h.hold_type,
                    book_copy_id: h.book_copy_id,
                    time_left_hours: h.time_left_hours,
                    reader_name: 'Độc giả khác'
                };
            });
        }

        // Đồng bộ trạng thái nếu có bản ghi mượn đang active hoặc chờ đối soát hòm trong borrow_records
        if (copy.active_borrow_id || copy.borrower_user_id) {
            copy.status = copy.is_drop_box_pending ? 'returned_drop_box' : 'borrowed';
            copy.is_already_borrowed = true;
            copy.is_available = false;
        } else if (copy.status === 'borrowed') {
            copy.is_already_borrowed = true;
            copy.is_available = false;
        } else {
            copy.is_already_borrowed = false;
            copy.is_available = (copy.status === 'available');
        }

        res.status(200).json(copy);
    } catch (error) {
        console.error('Lỗi khi kiểm tra mã bản sao:', error);
        res.status(500).json({ message: 'Lỗi server khi kiểm tra mã bản sao' });
    }
};

// =========================================================================
// BORROW REQUESTS (Đăng ký mượn online khi sách CÒN SẴN trên kệ - Giữ chỗ 24h)
// =========================================================================

// =========================================================================
// HỢP NHẤT: ĐĂNG KÝ MƯỢN ONLINE (UNIFIED ONLINE BORROW ORDER)
// Mọi yêu cầu mượn online (1 cuốn hay nhiều cuốn) đều đổ về Phiếu mượn online (Borrow Draft)
// =========================================================================

exports.createBorrowRequest = async (req, res) => {
    // Tự động chuyển tiếp yêu cầu mượn lẻ về cơ chế Phiếu mượn online đa cuốn có mã QR
    const bookId = req.body.bookId || (req.body.bookIds && req.body.bookIds[0]);
    if (!bookId) {
        return res.status(400).json({ message: 'Vui lòng cung cấp mã đầu sách cần đăng ký mượn' });
    }
    req.body.bookIds = [parseInt(bookId, 10)];
    return exports.createBorrowDraft(req, res);
};

// GET /api/borrow/requests
exports.getBorrowRequests = async (req, res) => {
    const { role, id } = req.user;

    try {
        await cleanupAllExpiredHolds();
        await autoLockCopiesForPendingDrafts();

        let query = `
            SELECT di.id, d.user_id, di.book_id, di.book_copy_id, bc.qr_code as copy_qr_code,
                   d.created_at as request_date, d.expires_at, di.status,
                   d.draft_code,
                   IFNULL(TIMESTAMPDIFF(HOUR, NOW(), d.expires_at), 24) as time_left_hours,
                   IFNULL(TIMESTAMPDIFF(MINUTE, NOW(), d.expires_at), 1440) as time_left_minutes,
                   b.title as book_title, b.cover_image, b.isbn, b.available_copies, b.total_copies,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                   a.name as author_name, c.name as category_name,
                   u.full_name as reader_name, u.card_number, u.email as reader_email, u.phone as reader_phone
            FROM borrow_draft_items di
            JOIN borrow_drafts d ON di.draft_id = d.id
            JOIN books b ON di.book_id = b.id
            JOIN users u ON d.user_id = u.id
            LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
            LEFT JOIN authors a ON b.author_id = a.id
            LEFT JOIN categories c ON b.category_id = c.id
            WHERE di.status = 'pending' AND d.status = 'pending' AND d.expires_at > NOW()
        `;
        const params = [];

        if (role === 'reader') {
            query += ' AND d.user_id = ?';
            params.push(id);
        }

        query += ' ORDER BY d.created_at DESC';

        const [rows] = await db.execute(query, params);
        res.status(200).json(rows);
    } catch (error) {
        console.error('Lỗi khi lấy danh sách yêu cầu mượn:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// DELETE /api/borrow/requests/:id
exports.cancelBorrowRequest = async (req, res) => {
    const { id } = req.params;
    const userId = req.user.id;
    const { role } = req.user;

    try {
        // 1. Kiểm tra xem ID có phải là mục trong phiếu mượn online (borrow_draft_items)
        const [draftItems] = await db.execute(`
            SELECT di.*, d.user_id, b.title as book_title
            FROM borrow_draft_items di
            JOIN borrow_drafts d ON di.draft_id = d.id
            JOIN books b ON di.book_id = b.id
            WHERE di.id = ?
        `, [id]);

        if (draftItems.length > 0) {
            req.params.itemId = id;
            return exports.removeDraftItem(req, res);
        }

        // 2. Hỗ trợ bản ghi cũ trong bảng borrow_requests nếu còn
        const [requests] = await db.execute(`
            SELECT brq.*, b.title as book_title 
            FROM borrow_requests brq
            JOIN books b ON brq.book_id = b.id
            WHERE brq.id = ?
        `, [id]);

        if (requests.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy yêu cầu mượn này' });
        }
        const request = requests[0];

        if (!assertCanMutateForReader(req.user, request.user_id, res, 'hủy yêu cầu mượn này')) {
            return;
        }

        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            await connection.execute('UPDATE borrow_requests SET status = "cancelled" WHERE id = ?', [id]);

            if (request.status === 'pending') {
                await connection.execute('UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?', [request.book_id]);
            }

            await connection.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                [
                    request.user_id,
                    'Đã hủy giữ chỗ mượn sách',
                    `Yêu cầu giữ chỗ cuốn sách "${request.book_title}" đã được hủy. Bản sao sách đã được hoàn trả lại kho.`
                ]
            );

            await connection.commit();
            res.status(200).json({ message: 'Đã hủy giữ chỗ mượn sách thành công! Bản sao đã được hoàn trả về kho.' });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi hủy yêu cầu mượn:', error);
        res.status(500).json({ message: error.message || 'Lỗi server' });
    }
};

// POST /api/borrow/requests/:id/fulfill (Thủ thư quét sách duyệt mượn)
exports.fulfillBorrowRequest = async (req, res) => {
    const { id } = req.params;
    const { bookCopyQr } = req.body;
    const processedBy = req.user.id;

    try {
        if (!bookCopyQr || !bookCopyQr.trim()) {
            return res.status(400).json({ message: 'Vui lòng quét mã QR trên cuốn sách vật lý mà độc giả mang tới!' });
        }

        // 1. Lấy thông tin yêu cầu mượn
        const [requests] = await db.execute(`
            SELECT brq.*, u.id as u_id, u.full_name, u.card_number, u.status as user_status,
                   b.id as book_id, b.title as book_title, b.available_copies
            FROM borrow_requests brq
            JOIN users u ON brq.user_id = u.id
            JOIN books b ON brq.book_id = b.id
            WHERE brq.id = ?
        `, [id]);

        if (requests.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy yêu cầu mượn' });
        }
        const reqItem = requests[0];

        if (reqItem.status !== 'pending') {
            return res.status(400).json({ message: `Yêu cầu mượn này đã ở trạng thái "${reqItem.status}"` });
        }

        // 2. Kiểm tra điều kiện mượn
        const eligibility = await checkBorrowEligibility(reqItem.u_id);
        if (!eligibility.allowed) {
            return res.status(400).json({ message: eligibility.message });
        }

        // 3. Tìm bản sao sách
        const [copies] = await db.execute(
            'SELECT bc.*, b.title as copy_book_title FROM book_copies bc JOIN books b ON bc.book_id = b.id WHERE bc.qr_code = ?',
            [bookCopyQr.trim()]
        );
        if (copies.length === 0) {
            return res.status(404).json({ message: `Mã QR sách [${bookCopyQr}] không tồn tại trong hệ thống thư viện!` });
        }
        const copy = copies[0];

        if (copy.book_id !== reqItem.book_id) {
            return res.status(400).json({
                message: `MÃ SÁCH KHÔNG KHỚP: Cuốn sách độc giả mang tới là "${copy.copy_book_title}" (${copy.qr_code}), nhưng yêu cầu mượn là cuốn "${reqItem.book_title}". Vui lòng yêu cầu độc giả lấy đúng sách!`
            });
        }

        if (copy.status !== 'available') {
            return res.status(400).json({
                message: `Bản sao sách [${copy.qr_code}] hiện không ở trạng thái sẵn sàng (Trạng thái: ${copy.status})`
            });
        }

        const maxBorrowDays = eligibility.maxBorrowDays;
        const dueDate = new Date();
        dueDate.setDate(dueDate.getDate() + maxBorrowDays);

        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            // Khóa bi quan độc giả và kiểm tra lại hạn ngạch trong transaction (GĐ3.3 Quota Concurrency Guard)
            await connection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [reqItem.u_id]);
            const quotaCheck = await CirculationQuotaService.validateBorrowEligibility(reqItem.u_id, 1, eligibility.maxBooks || 5, connection);
            if (!quotaCheck.eligible) {
                await connection.rollback();
                return res.status(400).json({ message: quotaCheck.reason });
            }

            await connection.execute(
                'INSERT INTO borrow_records (user_id, book_copy_id, due_date, status, processed_by) VALUES (?, ?, ?, "borrowing", ?)',
                [reqItem.u_id, copy.id, toLocalDateString(dueDate), processedBy]
            );

            await connection.execute('UPDATE book_copies SET status = "borrowed" WHERE id = ?', [copy.id]);
            // Không trừ available_copies lần nữa vì đã được tạm giữ lúc đăng ký mượn online
            await connection.execute('UPDATE borrow_requests SET status = "borrowed" WHERE id = ?', [reqItem.id]);

            // Đồng bộ đóng mọi yêu cầu mượn online và đặt trước cùng đầu sách của độc giả này
            await connection.execute(
                'UPDATE borrow_requests SET status = "borrowed" WHERE user_id = ? AND book_id = ? AND status = "pending"',
                [reqItem.u_id, reqItem.book_id]
            );
            await connection.execute(
                'UPDATE reservations SET status = "completed" WHERE user_id = ? AND book_id = ? AND status IN ("pending", "accepted", "ready")',
                [reqItem.u_id, reqItem.book_id]
            );

            await connection.execute(
                'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, "BORROW", "borrow_records", ?, ?)',
                [processedBy, copy.id, `Thủ thư duyệt mượn cuốn "${reqItem.book_title}" (Mã bản sao: ${copy.qr_code}) cho độc giả ${reqItem.full_name}`]
            );

            await connection.execute(
                'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, "info")',
                [
                    reqItem.u_id,
                    'Đã nhận sách tại quầy',
                    `Thủ thư đã quét xác thực bản sao sách (${copy.qr_code}) và trao thành công cuốn "${reqItem.book_title}" cho bạn. Hạn trả sách: ${dueDate.toLocaleDateString('vi-VN')}.`
                ]
            );

            await notifyAllStaff(
                'Độc giả mượn sách tại quầy (Online Request)',
                `Độc giả ${reqItem.full_name} (${reqItem.card_number}) vừa nhận cuốn "${reqItem.book_title}" (Mã bản sao: ${copy.qr_code}). Hạn trả: ${dueDate.toLocaleDateString('vi-VN')}.`,
                'info'
            );

            await connection.commit();
            res.status(200).json({
                message: `Đã đối soát khớp mã QR và trao cuốn "${reqItem.book_title}" (Mã bản sao: ${copy.qr_code}) cho độc giả ${reqItem.full_name}!`,
                data: {
                    readerName: reqItem.full_name,
                    bookTitle: reqItem.book_title,
                    dueDate: dueDate.toLocaleDateString('vi-VN'),
                    copyQr: copy.qr_code
                }
            });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi duyệt mượn sách:', error);
        res.status(500).json({ message: error.message || 'Lỗi server' });
    }
};

// =============================================================================
// DRAFT BORROW TRANSACTIONS (GIAO DỊCH PHIẾU MƯỢN NHÁP ĐA CUỐN & MÃ QR DUYỆT NHANH)
// =============================================================================

/**
 * Sắp xếp danh sách sách trong Phiếu mượn nháp theo Lộ trình Đi Lấy Nhiều Sách Tối Ưu (Multi-Book Pick Path):
 * Từ Phòng gần sảnh chính nhất (Phòng 01 -> Phòng 02 -> ...) -> Kệ thấp đến Kệ cao -> Ngăn dưới lên Ngăn trên.
 */
function parseLocationTuple(rawLoc) {
    const str = String(rawLoc || 'Phòng 01 - Kệ 01 - Ngăn 01');
    const roomMatch = str.match(/Ph[oò]ng\s*(\d+)/i);
    const shelfMatch = str.match(/K[eệ]\s*(\d+)/i);
    const rackMatch = str.match(/Ng[aă]n\s*(\d+)/i);
    return {
        room: roomMatch ? parseInt(roomMatch[1], 10) || 1 : 1,
        shelf: shelfMatch ? parseInt(shelfMatch[1], 10) || 1 : 1,
        rack: rackMatch ? parseInt(rackMatch[1], 10) || 1 : 1
    };
}

function sortDraftItemsByPickPath(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const pad2 = (n) => String(Math.max(1, n)).padStart(2, '0');
    const sorted = [...items].sort((a, b) => {
        const locA = parseLocationTuple(a.location);
        const locB = parseLocationTuple(b.location);
        if (locA.room !== locB.room) return locA.room - locB.room;
        if (locA.shelf !== locB.shelf) return locA.shelf - locB.shelf;
        return locA.rack - locB.rack;
    });

    return sorted.map((item, idx) => {
        const cur = parseLocationTuple(item.location);
        let pick_hint = `Xuất phát từ Sảnh chính → Vào Phòng ${pad2(cur.room)} → Đến Kệ ${pad2(cur.shelf)} → Lấy ở Ngăn ${pad2(cur.rack)}`;
        if (idx > 0) {
            const prev = parseLocationTuple(sorted[idx - 1].location);
            if (cur.room === prev.room && cur.shelf === prev.shelf) {
                pick_hint = cur.rack === prev.rack
                    ? `Đứng tại chỗ (Kệ ${pad2(cur.shelf)} • Ngăn ${pad2(cur.rack)}) lấy cuốn tiếp theo`
                    : `Đứng tại Kệ ${pad2(cur.shelf)} → Nhìn lên Ngăn ${pad2(cur.rack)}`;
            } else if (cur.room === prev.room) {
                pick_hint = `Trong Phòng ${pad2(cur.room)} → Đi từ Kệ ${pad2(prev.shelf)} sang Kệ ${pad2(cur.shelf)} → Lấy ở Ngăn ${pad2(cur.rack)}`;
            } else {
                pick_hint = `Rời Phòng ${pad2(prev.room)} → Sang Phòng ${pad2(cur.room)} → Đến Kệ ${pad2(cur.shelf)} → Lấy ở Ngăn ${pad2(cur.rack)}`;
            }
        }
        return {
            ...item,
            pick_step: idx + 1,
            pick_hint
        };
    });
}

// POST /api/borrow/drafts
// Tạo giao dịch phiếu mượn nháp gồm nhiều cuốn sách và sinh mã QR
exports.createBorrowDraft = async (req, res) => {
    if (isOwnerRole(req.user.role)) {
        return res.status(403).json({ message: 'Chủ thư viện chỉ giám sát hệ thống, không tạo phiếu mượn thay độc giả.' });
    }
    const userId = isOperationalStaff(req.user.role) && req.body.userId
        ? parseInt(req.body.userId, 10)
        : req.user.id;
    const { bookIds, notes } = req.body;

    try {
        if (!bookIds || !Array.isArray(bookIds) || bookIds.length === 0) {
            return res.status(400).json({ message: 'Vui lòng chọn ít nhất một cuốn sách vào phiếu mượn online' });
        }

        // Lọc trùng danh sách mã đầu sách
        const uniqueBookIds = Array.from(new Set(bookIds.map(id => parseInt(id, 10)).filter(id => !isNaN(id) && id > 0)));
        if (uniqueBookIds.length === 0) {
            return res.status(400).json({ message: 'Danh sách sách không hợp lệ' });
        }

        // 1. Kiểm tra tính khả dụng của từng đầu sách (tránh trường hợp sách đã hết)
        const [books] = await db.execute(`
            SELECT id, title, available_copies, COALESCE(location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location
            FROM books
            WHERE id IN (${uniqueBookIds.map(() => '?').join(',')}) AND COALESCE(status, 'active') = 'active'
        `, uniqueBookIds);

        if (books.length !== uniqueBookIds.length) {
            return res.status(400).json({ message: 'Một số đầu sách được chọn không tồn tại trong hệ thống' });
        }

        // Kiểm tra số lượng bản sao thực tế còn tự do (trừ các độc giả đang giữ chỗ online 24h)
        for (const book of books) {
            const allHolds = await getActiveHoldsForBook(book.id);
            const otherHolds = allHolds.filter(h => h.user_id !== userId);
            const [availCountRows] = await db.execute(
                'SELECT COUNT(*) as count FROM book_copies WHERE book_id = ? AND status = "available"',
                [book.id]
            );
            const availCount = availCountRows[0]?.count || 0;
            const freeCount = Math.max(0, availCount - otherHolds.length);

            if (freeCount <= 0) {
                return res.status(400).json({
                    message: `Đầu sách «${book.title}» hiện toàn bộ ${availCount} bản sao trong kho đã có người mượn hoặc đang được bạn đọc khác giữ chỗ online 24h. Vui lòng bỏ sách này khỏi phiếu hoặc sử dụng tính năng "Đặt trước sách" để xếp hàng!`
                });
            }
        }

        // 2. Kiểm tra xem độc giả đã có phiếu mượn chờ duyệt còn hiệu lực chưa
        const [activeDrafts] = await db.execute(
            "SELECT id, draft_code FROM borrow_drafts WHERE user_id = ? AND status = 'pending' AND expires_at > NOW()",
            [userId]
        );

        let draftId;
        let draftCode;
        let isExistingDraft = false;
        let existingBookIds = new Set();

        if (activeDrafts.length > 0) {
            draftId = activeDrafts[0].id;
            draftCode = activeDrafts[0].draft_code;
            isExistingDraft = true;

            const [existingItems] = await db.execute(
                "SELECT book_id FROM borrow_draft_items WHERE draft_id = ? AND status = 'pending'",
                [draftId]
            );
            existingBookIds = new Set(existingItems.map(i => i.book_id));
        } else {
            // Hủy các phiếu cũ đã hết hạn hoặc thừa nếu có
            await db.execute(
                "UPDATE borrow_drafts SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'",
                [userId]
            );
            const randomSalt = Math.floor(100 + Math.random() * 900);
            draftCode = `DRAFT-BRW-${Date.now().toString().slice(-5)}${randomSalt}-${userId}`;
        }

        // Tính tổng số sách độc giả muốn mượn
        const combinedBookIds = new Set([...existingBookIds, ...uniqueBookIds]);
        const totalDraftCount = combinedBookIds.size;

        // 3. Kiểm tra quy chế mượn của độc giả với tổng số sách trong phiếu
        const eligibility = await checkBorrowEligibility(userId, totalDraftCount);
        if (!eligibility.allowed) {
            return res.status(400).json({ message: eligibility.message });
        }

        const connection = await db.getConnection();
        await connection.beginTransaction();
        try {
            if (!isExistingDraft) {
                // Tạo mới phiếu mượn nháp
                const [draftResult] = await connection.execute(
                    `INSERT INTO borrow_drafts (draft_code, user_id, status, notes, expires_at)
                     VALUES (?, ?, 'pending', ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))`,
                    [draftCode, userId, notes || null]
                );
                draftId = draftResult.insertId;
            } else {
                // Gia hạn thêm 24 giờ khi thêm sách mới
                await connection.execute(
                    `UPDATE borrow_drafts SET expires_at = DATE_ADD(NOW(), INTERVAL 24 HOUR) WHERE id = ?`,
                    [draftId]
                );
            }

            // Lấy danh sách sách đã có trong phiếu để tránh thêm trùng
            const [existingItems] = await connection.execute(
                `SELECT book_id FROM borrow_draft_items WHERE draft_id = ? AND status = 'pending'`,
                [draftId]
            );
            const existingBookIds = new Set(existingItems.map(i => i.book_id));

            // Insert new items: Khóa giữ riêng 1 suất bản sao trên kệ trong 24h (available_copies - 1), chờ độc giả đến kệ tự lấy sách và Quét Tem Sách Tại Kệ (book_copy_id = NULL)
            let newlyAddedCount = 0;
            for (const book of books) {
                if (!existingBookIds.has(book.id)) {
                    await connection.execute(
                        `INSERT INTO borrow_draft_items (draft_id, book_id, book_copy_id, status) VALUES (?, ?, NULL, 'pending')`,
                        [draftId, book.id]
                    );
                    await connection.execute(
                        `UPDATE books SET available_copies = GREATEST(0, available_copies - 1) WHERE id = ?`,
                        [book.id]
                    );
                    newlyAddedCount++;
                }
            }

            // Gửi thông báo đến độc giả
            await connection.execute(
                `INSERT INTO notifications (user_id, title, message, type)
                 VALUES (?, ?, ?, 'info')`,
                [
                    userId,
                    'Đã tạo Phiếu mượn nháp & Khóa giữ riêng 1 bản sao 24h',
                    `Phiếu mượn nháp (${draftCode}) đã được khởi tạo và khóa giữ riêng 1 bản sao trên kệ trong 24 giờ. Khi đến thư viện, bạn vui lòng tự đến kệ lấy sách, bấm "Quét Tem Sách Tại Kệ", sau đó mang ra quầy xuất trình mã Phiếu mượn nháp (hoặc Thẻ độc giả) để Thủ thư đối soát xác nhận cho mượn!`
                ]
            );

            await connection.commit();
            await autoLockCopiesForPendingDrafts(draftId);

            // Lấy đầy đủ thông tin phiếu mượn nháp vừa tạo/cập nhật
            const [draftRows] = await db.execute(`
                SELECT d.*, 
                       TIMESTAMPDIFF(HOUR, NOW(), d.expires_at) as time_left_hours,
                       TIMESTAMPDIFF(MINUTE, NOW(), d.expires_at) as time_left_minutes,
                       u.full_name as reader_name, u.card_number, u.email as reader_email, u.phone as reader_phone
                FROM borrow_drafts d
                JOIN users u ON d.user_id = u.id
                WHERE d.id = ?
            `, [draftId]);

            const [rawItemRows] = await db.execute(`
                SELECT di.id as item_id, di.book_id, di.book_copy_id, di.status as item_status,
                       b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                       COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                       bc.qr_code as copy_qr_code, bc.status as copy_status
                FROM borrow_draft_items di
                JOIN books b ON di.book_id = b.id
                LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
                WHERE di.draft_id = ?
            `, [draftId]);
            const itemRows = sortDraftItemsByPickPath(rawItemRows);

            res.status(201).json({
                message: isExistingDraft 
                    ? `Đã thêm sách và tối ưu lộ trình đi lấy sách cho Phiếu mượn nháp (${draftCode})!`
                    : `Đã tạo Phiếu mượn nháp (${draftCode}), tự động khóa giữ chỗ 24h và sắp xếp lộ trình đi lấy sách tối ưu!`,
                draft: {
                    ...draftRows[0],
                    items: itemRows,
                    verified_count: itemRows.filter(it => it.book_copy_id != null).length,
                    total_items: itemRows.length,
                    all_verified: itemRows.length > 0 && itemRows.every(it => it.book_copy_id != null)
                }
            });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi tạo phiếu mượn nháp:', error);
        res.status(500).json({ message: error.message || 'Lỗi server khi tạo phiếu mượn nháp' });
    }
};

// GET /api/borrow/drafts/my-active
// Độc giả lấy phiếu mượn nháp đang hoạt động của mình kèm trạng thái đối soát bản sao
exports.getMyActiveDraft = async (req, res) => {
    const userId = req.user.id;
    try {
        const { syncWaitingReservationsWithStock } = require('./reservationController');
        if (typeof syncWaitingReservationsWithStock === 'function') {
            await syncWaitingReservationsWithStock();
        }
        await autoLockCopiesForPendingDrafts();
        const [drafts] = await db.execute(`
            SELECT d.*, 
                   TIMESTAMPDIFF(HOUR, NOW(), d.expires_at) as time_left_hours,
                   TIMESTAMPDIFF(MINUTE, NOW(), d.expires_at) as time_left_minutes,
                   u.full_name as reader_name, u.card_number, u.email as reader_email, u.phone as reader_phone
            FROM borrow_drafts d
            JOIN users u ON d.user_id = u.id
            WHERE d.user_id = ? AND d.status = 'pending' AND d.expires_at > NOW()
            ORDER BY d.created_at DESC
            LIMIT 1
        `, [userId]);

        if (drafts.length === 0) {
            return res.status(200).json({ draft: null });
        }

        const draft = drafts[0];
        const [rawItems] = await db.execute(`
            SELECT di.id as item_id, di.book_id, di.book_copy_id, di.status as item_status,
                   b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                   bc.qr_code as copy_qr_code, bc.status as copy_status
            FROM borrow_draft_items di
            JOIN books b ON di.book_id = b.id
            LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
            WHERE di.draft_id = ?
        `, [draft.id]);
        const items = sortDraftItemsByPickPath(rawItems);

        const verifiedCount = items.filter(it => it.book_copy_id != null).length;
        const allVerified = items.length > 0 && verifiedCount === items.length;

        res.status(200).json({
            draft: {
                ...draft,
                items,
                verified_count: verifiedCount,
                total_items: items.length,
                all_verified: allVerified
            }
        });
    } catch (error) {
        console.error('Lỗi khi lấy phiếu mượn nháp của độc giả:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// GET /api/borrow/drafts/pending-list
// Thủ thư xem toàn bộ danh sách phiếu mượn nháp đang chờ duyệt tại quầy
exports.getPendingDraftsList = async (req, res) => {
    try {
        await autoLockCopiesForPendingDrafts();
        const [drafts] = await db.execute(`
            SELECT d.*, 
                   TIMESTAMPDIFF(HOUR, NOW(), d.expires_at) as time_left_hours,
                   TIMESTAMPDIFF(MINUTE, NOW(), d.expires_at) as time_left_minutes,
                   u.full_name as reader_name, u.card_number, u.email as reader_email, u.phone as reader_phone,
                   COUNT(di.id) as total_books
            FROM borrow_drafts d
            JOIN users u ON d.user_id = u.id
            LEFT JOIN borrow_draft_items di ON d.id = di.draft_id
            WHERE d.status = 'pending' AND d.expires_at > NOW()
            GROUP BY d.id
            ORDER BY d.created_at DESC
        `);

        // Đính kèm danh sách sách xem trước cho từng phiếu nháp
        for (const draft of drafts) {
            const [rawItems] = await db.execute(`
                SELECT di.id as item_id, di.book_id, di.book_copy_id, di.status as item_status,
                       b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                       COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                       bc.qr_code as copy_qr_code, bc.status as copy_status
                FROM borrow_draft_items di
                JOIN books b ON di.book_id = b.id
                LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
                WHERE di.draft_id = ?
            `, [draft.id]);
            const items = sortDraftItemsByPickPath(rawItems);
            draft.items = items;
            draft.verified_count = items.filter(it => it.book_copy_id != null).length;
            draft.all_verified = items.length > 0 && draft.verified_count === items.length;
        }

        res.status(200).json(drafts);
    } catch (error) {
        console.error('Lỗi khi lấy danh sách phiếu mượn nháp chờ duyệt:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// GET /api/borrow/drafts/:code
// Tra cứu chi tiết phiếu mượn nháp theo mã QR hoặc ID
exports.getBorrowDraftByCode = async (req, res) => {
    const { code } = req.params;
    try {
        await autoLockCopiesForPendingDrafts();
        const cleanCode = decodeURIComponent(code || '').trim();
        const [drafts] = await db.execute(`
            SELECT d.*, 
                   TIMESTAMPDIFF(HOUR, NOW(), d.expires_at) as time_left_hours,
                   TIMESTAMPDIFF(MINUTE, NOW(), d.expires_at) as time_left_minutes,
                   u.id as reader_id, u.full_name as reader_name, u.card_number, u.email as reader_email, u.phone as reader_phone, u.status as reader_status
            FROM borrow_drafts d
            JOIN users u ON d.user_id = u.id
            WHERE d.draft_code = ? OR d.id = ?
        `, [cleanCode, parseInt(cleanCode, 10) || 0]);

        if (drafts.length === 0) {
            return res.status(404).json({ message: `Không tìm thấy phiếu mượn online với mã [${cleanCode}]` });
        }

        const draft = drafts[0];

        const canReadAnyDraft = ['admin', 'librarian', 'owner'].includes(req.user.role);
        if (!canReadAnyDraft && Number(draft.user_id) !== Number(req.user.id)) {
            return res.status(403).json({ message: 'Bạn không có quyền xem phiếu mượn của độc giả khác' });
        }

        // Lấy danh sách sách kèm chi tiết đã quét xác thực tem bản sao
        const [rawItems] = await db.execute(`
            SELECT di.id as item_id, di.book_id, di.book_copy_id, di.status as item_status,
                   b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                   bc.qr_code as copy_qr_code, bc.status as copy_status
            FROM borrow_draft_items di
            JOIN books b ON di.book_id = b.id
            LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
            WHERE di.draft_id = ?
        `, [draft.id]);
        const items = sortDraftItemsByPickPath(rawItems);

        const verifiedCount = items.filter(it => it.book_copy_id != null).length;
        const allVerified = items.length > 0 && verifiedCount === items.length;

        // Kiểm tra điều kiện & hạn mức mượn của độc giả theo số cuốn
        const eligibility = await checkBorrowEligibility(draft.user_id, items.length);

        res.status(200).json({
            draft: {
                ...draft,
                items,
                verified_count: verifiedCount,
                total_items: items.length,
                all_verified: allVerified
            },
            items,
            reader: {
                id: draft.reader_id,
                full_name: draft.reader_name,
                card_number: draft.card_number,
                email: draft.reader_email,
                phone: draft.reader_phone,
                status: draft.reader_status
            },
            eligibility: {
                canBorrow: eligibility.allowed,
                borrowBlockReason: eligibility.message,
                unpaidFines: 0,
                overdueCount: eligibility.overdueCount || 0,
                suspendedUntil: eligibility.suspendedUntil || null,
                pendingRemediationCount: eligibility.pendingRemediationCount || 0,
                restrictions: eligibility.restrictions || [],
                primaryStatus: eligibility.primaryStatus || (eligibility.allowed ? 'ELIGIBLE' : 'BLOCKED'),
                activeCount: eligibility.activeCount || 0,
                maxBooks: eligibility.maxBooks || 5,
                remainingSlots: eligibility.remainingSlots ?? Math.max(0, (eligibility.maxBooks || 5) - (eligibility.activeCount || 0))
            },
            activeBorrowsCount: eligibility.activeCount || 0,
            maxBooks: eligibility.maxBooks || 5,
            allVerified
        });
    } catch (error) {
        console.error('Lỗi khi tra cứu phiếu mượn nháp:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// POST /api/borrow/drafts/:code/verify-copy
// BƯỚC 2: Độc giả dùng điện thoại quét mã QR bản sao sách tại kệ để tự đối soát xem có nhặt đúng sách đã đăng ký không
exports.verifyDraftItemCopy = async (req, res) => {
    const { code } = req.params;
    const { copyQr } = req.body;
    const userId = req.user.id;

    try {
        const cleanCopyQr = (copyQr || '').trim();
        if (!cleanCopyQr) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã QR bản sao sách' });
        }

        const cleanCode = decodeURIComponent(code || '').trim();
        const [drafts] = await db.execute(`
            SELECT d.*, u.full_name as reader_name
            FROM borrow_drafts d
            JOIN users u ON d.user_id = u.id
            WHERE (d.draft_code = ? OR d.id = ?) AND d.status = 'pending' AND d.expires_at > NOW()
        `, [cleanCode, parseInt(cleanCode, 10) || 0]);

        if (drafts.length === 0) {
            return res.status(404).json({ message: `Không tìm thấy phiếu mượn đang hoạt động hoặc phiếu đã hết hạn!` });
        }

        const draft = drafts[0];

        // Kiểm tra quyền chính chủ / thủ thư (chặn Chủ thư viện thao tác trực tiếp)
        if (!assertCanMutateForReader(req.user, draft.user_id, res, 'chỉnh sửa phiếu mượn này')) {
            return;
        }

        // Tìm bản sao sách theo mã QR
        const [copies] = await db.execute(`
            SELECT bc.*, b.id as book_id, b.title as book_title, b.location
            FROM book_copies bc
            JOIN books b ON bc.book_id = b.id
            WHERE bc.qr_code = ?
        `, [cleanCopyQr]);

        if (copies.length === 0) {
            return res.status(404).json({ message: `Mã QR sách [${cleanCopyQr}] không tồn tại trong hệ thống thư viện!` });
        }

        const copy = copies[0];

        if (copy.status !== 'available') {
            return res.status(400).json({
                message: `Bản sao sách [${copy.qr_code}] của cuốn «${copy.book_title}» hiện không ở trạng thái sẵn sàng (Trạng thái hiện tại: "${copy.status}")`
            });
        }

        // Lấy danh sách các mục trong phiếu mượn nháp
        const [draftItems] = await db.execute(`
            SELECT di.*, b.title as book_title, bc.qr_code as locked_qr_code
            FROM borrow_draft_items di
            JOIN books b ON di.book_id = b.id
            LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
            WHERE di.draft_id = ?
        `, [draft.id]);

        const matchingItem = draftItems.find(it => it.book_id === copy.book_id);

        if (!matchingItem) {
            const registeredList = draftItems.map(it => `«${it.book_title}»`).join(', ');
            return res.status(400).json({
                message: `⛔ SÁCH KHÔNG KHỚP PHIẾU MƯỢN NHÁP: Cuốn sách bạn vừa quét là «${copy.book_title}» (${copy.qr_code}), KHÔNG nằm trong Phiếu mượn nháp hiện tại của bạn (${registeredList}). Vui lòng kiểm tra lại kệ sách!`
            });
        }

        // 1. Kiểm tra xem bản sao cụ thể này có đang bị bạn đọc khác quét giữ riêng không
        const activeHolds = await getActiveHoldsForBook(copy.book_id);
        const specificHold = activeHolds.find(h => h.user_id !== userId && h.book_copy_id === copy.id);
        if (specificHold) {
            return res.status(400).json({
                message: `⛔ BẢN SAO ĐÃ ĐƯỢC BẠN ĐỌC KHÁC QUÉT:\nBản sao sách [${copy.qr_code}] của cuốn «${copy.book_title}» đã được bạn đọc "${specificHold.reader_name}" quét lấy vào Phiếu mượn nháp của họ (còn ${specificHold.time_left_hours} giờ)!\n\n👉 Vui lòng chọn bản sao khác trên kệ.`,
                isHeld: true,
                isSpecificCopyHeld: true,
                bookTitle: copy.book_title,
                bookId: copy.book_id,
                copyQr: copy.qr_code,
                holdCount: 1,
                holds: [specificHold]
            });
        }

        // Cập nhật gán bản sao vừa quét tại kệ vào mục tương ứng trong Phiếu mượn nháp
        await db.execute(`
            UPDATE borrow_draft_items 
            SET book_copy_id = ?, status = 'pending'
            WHERE id = ?
        `, [copy.id, matchingItem.id]);

        // Kiểm tra xem tất cả các mục trong phiếu đã được độc giả quét tại kệ chưa
        const [remainingUnverified] = await db.execute(`
            SELECT COUNT(*) as count FROM borrow_draft_items WHERE draft_id = ? AND (book_copy_id IS NULL OR book_copy_id = 0)
        `, [draft.id]);

        const unverifiedCount = remainingUnverified[0]?.count || 0;
        const allVerified = unverifiedCount === 0;

        return res.status(200).json({
            message: `✅ Quét tem sách tại kệ thành công! Đã ghi nhận bản sao [${copy.qr_code}] của cuốn «${copy.book_title}» vào Phiếu mượn nháp. Hãy mang sách ra quầy xuất trình mã Phiếu mượn nháp hoặc Thẻ độc giả để Thủ thư đối soát cho mượn!`,
            verifiedItem: {
                itemId: matchingItem.id,
                bookId: copy.book_id,
                bookTitle: copy.book_title,
                copyQr: copy.qr_code,
                bookCopyId: copy.id
            },
            unverifiedCount,
            allVerified,
            draftCode: draft.draft_code
        });
    } catch (error) {
        console.error('Lỗi khi đối soát mã QR bản sao sách tại kệ:', error);
        res.status(500).json({ message: 'Lỗi server khi đối soát bản sao sách' });
    }
};

// POST /api/borrow/drafts/scan-direct
// MƯỢN TRỰC TIẾP TẠI KỆ: Độc giả đến kệ nhặt sách và dùng camera điện thoại quét mã QR bản sao vào giỏ mượn tại chỗ
exports.addDirectCopyScan = async (req, res) => {
    if (isOwnerRole(req.user.role)) {
        return res.status(403).json({ message: 'Chủ thư viện chỉ giám sát hệ thống, không quét tạo phiếu mượn.' });
    }
    const userId = isOperationalStaff(req.user.role) && req.body.userId
        ? parseInt(req.body.userId, 10)
        : req.user.id;
    const { copyQr } = req.body;

    try {
        const cleanCopyQr = (copyQr || '').trim();
        if (!cleanCopyQr) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã QR bản sao sách' });
        }

        // 1. Kiểm tra bản sao sách
        const [copies] = await db.execute(`
            SELECT bc.*, b.id as book_id, b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location
            FROM book_copies bc
            JOIN books b ON bc.book_id = b.id
            WHERE bc.qr_code = ?
        `, [cleanCopyQr]);

        if (copies.length === 0) {
            return res.status(404).json({ message: `Mã QR sách [${cleanCopyQr}] không tồn tại trong hệ thống thư viện!` });
        }

        const copy = copies[0];
        if (copy.status !== 'available') {
            return res.status(400).json({
                message: `Bản sao sách [${copy.qr_code}] của cuốn «${copy.book_title}» hiện không ở trạng thái sẵn sàng (Trạng thái hiện tại: "${copy.status}")`
            });
        }

        // KIỂM TRA ĐẦU SÁCH CÓ ĐANG BỊ GIỮ CHỖ ONLINE 24H KHÔNG:
        const activeHolds = await getActiveHoldsForBook(copy.book_id);
        const isCurrentUserHolding = activeHolds.some(h => h.user_id === userId);
        const otherHolds = activeHolds.filter(h => h.user_id !== userId);

        // 1. Kiểm tra xem bản sao cụ thể này có đang bị bạn đọc khác giữ riêng không
        const specificHold = otherHolds.find(h => h.book_copy_id === copy.id);
        if (specificHold) {
            return res.status(400).json({
                message: `⛔ BẢN SAO SÁCH ĐÃ ĐƯỢC GIỮ CHỖ 24H!\nBản sao sách [${copy.qr_code}] của cuốn «${copy.book_title}» hiện đã được bạn đọc "${specificHold.reader_name}" chọn và đối soát trong phiếu mượn (thời hạn giữ chỗ còn ${specificHold.time_left_hours} giờ).\n\n👉 Vui lòng để lại cuốn sách này trên kệ cho bạn đọc đó!`,
                isHeld: true,
                isSpecificCopyHeld: true,
                bookTitle: copy.book_title,
                bookId: copy.book_id,
                copyQr: copy.qr_code,
                holdCount: 1,
                holds: [specificHold]
            });
        }

        // 2. Kiểm tra tổng số bản sao còn trống trên kệ
        const [availCountRows] = await db.execute(
            'SELECT COUNT(*) as count FROM book_copies WHERE book_id = ? AND status = "available"',
            [copy.book_id]
        );
        const availCount = availCountRows[0]?.count || 0;
        const freeCopies = Math.max(0, availCount - otherHolds.length);

        if (otherHolds.length > 0 && !isCurrentUserHolding) {
            if (availCount <= otherHolds.length || freeCopies === 0) {
                return res.status(400).json({
                    message: `⛔ SÁCH ĐÃ CÓ BẠN ĐỌC GIỮ CHỖ 24H!\nCuốn sách «${copy.book_title}» (Mã tem: ${copy.qr_code}) hiện đã có ${otherHolds.length} bạn đọc đăng ký giữ chỗ trước (${otherHolds.map(h => `${h.reader_name} - Còn ${h.time_left_hours}h`).join(', ')}).\n\nToàn bộ ${availCount} bản sao trên kệ hiện đã có người giữ chỗ chờ đến nhận.\n👉 Vui lòng để lại sách trên kệ cho bạn đọc đã hẹn trước. Bạn có thể sử dụng tính năng "Đặt trước sách" để xếp hàng mượn khi có sách sẵn sàng!`,
                    isHeld: true,
                    allCopiesHeld: true,
                    bookTitle: copy.book_title,
                    bookId: copy.book_id,
                    copyQr: copy.qr_code,
                    holdCount: otherHolds.length,
                    holds: otherHolds
                });
            }
        }

        // 2. Tìm hoặc tạo draft active cho độc giả
        const [activeDrafts] = await db.execute(
            "SELECT id, draft_code FROM borrow_drafts WHERE user_id = ? AND status = 'pending' AND expires_at > NOW()",
            [userId]
        );

        let draftId;
        let draftCode;

        if (activeDrafts.length > 0) {
            draftId = activeDrafts[0].id;
            draftCode = activeDrafts[0].draft_code;
        } else {
            // Hủy các phiếu cũ nếu có
            await db.execute(
                "UPDATE borrow_drafts SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'",
                [userId]
            );
            const randomSalt = Math.floor(100 + Math.random() * 900);
            draftCode = `DRAFT-BRW-${Date.now().toString().slice(-5)}${randomSalt}-${userId}`;

            const [draftResult] = await db.execute(
                `INSERT INTO borrow_drafts (draft_code, user_id, status, notes, expires_at)
                 VALUES (?, ?, 'pending', 'Mượn trực tiếp tại kệ', DATE_ADD(NOW(), INTERVAL 24 HOUR))`,
                [draftCode, userId]
            );
            draftId = draftResult.insertId;
        }

        // 3. Kiểm tra xem bản sao này đã có trong draft chưa
        const [existingItems] = await db.execute(
            "SELECT id, book_id, book_copy_id FROM borrow_draft_items WHERE draft_id = ?",
            [draftId]
        );

        const isCopyAlreadyInDraft = existingItems.some(it => it.book_copy_id === copy.id);
        if (isCopyAlreadyInDraft) {
            return res.status(400).json({ message: `Cuốn sách «${copy.book_title}» (${copy.qr_code}) đã có trong giỏ mượn của bạn rồi!` });
        }

        // Kiểm tra xem độc giả đã thêm cuốn sách này (cùng book_id) chưa
        const isBookAlreadyInDraft = existingItems.some(it => it.book_id === copy.book_id);
        if (isBookAlreadyInDraft) {
            // Cập nhật gán copy_id cho mục này nếu chưa có
            const unassignedItem = existingItems.find(it => it.book_id === copy.book_id && !it.book_copy_id);
            if (unassignedItem) {
                await db.execute(
                    "UPDATE borrow_draft_items SET book_copy_id = ? WHERE id = ?",
                    [copy.id, unassignedItem.id]
                );
                return res.status(200).json({
                    message: `Đã đối soát bản sao «${copy.book_title}» (${copy.qr_code}) vào phiếu mượn!`,
                    draftCode
                });
            } else {
                return res.status(400).json({ message: `Bạn đã thêm đầu sách «${copy.book_title}» vào phiếu mượn rồi!` });
            }
        }

        // 4. Kiểm tra điều kiện mượn với tổng số sách mới
        const totalItemsCount = existingItems.length + 1;
        const eligibility = await checkBorrowEligibility(userId, totalItemsCount);
        if (!eligibility.allowed) {
            return res.status(400).json({ message: eligibility.message });
        }

        // 5. Thêm bản sao vào draft với book_copy_id đã được xác thực sẵn
        await db.execute(
            `INSERT INTO borrow_draft_items (draft_id, book_id, book_copy_id, status) VALUES (?, ?, ?, 'pending')`,
            [draftId, copy.book_id, copy.id]
        );

        // Tạm giữ 1 suất available_copies cho cuốn sách vừa nhặt vào giỏ mượn
        await db.execute(
            `UPDATE books SET available_copies = GREATEST(0, available_copies - 1) WHERE id = ?`,
            [copy.book_id]
        );

        // Gia hạn 24 giờ cho draft
        await db.execute(
            `UPDATE borrow_drafts SET expires_at = DATE_ADD(NOW(), INTERVAL 24 HOUR) WHERE id = ?`,
            [draftId]
        );

        // Lấy lại danh sách items cập nhật
        const [rawUpdatedItems] = await db.execute(`
            SELECT di.id as item_id, di.book_id, di.book_copy_id, di.status as item_status,
                   b.title as book_title, b.isbn, b.cover_image, b.available_copies,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                   bc.qr_code as copy_qr_code, bc.status as copy_status
            FROM borrow_draft_items di
            JOIN books b ON di.book_id = b.id
            LEFT JOIN book_copies bc ON di.book_copy_id = bc.id
            WHERE di.draft_id = ?
        `, [draftId]);
        const updatedItems = sortDraftItemsByPickPath(rawUpdatedItems);

        res.status(200).json({
            message: `Đã thêm cuốn «${copy.book_title}» (${copy.qr_code}) vào giỏ mượn tại chỗ!`,
            draftCode,
            draftId,
            items: updatedItems,
            allVerified: updatedItems.every(it => it.book_copy_id != null),
            hasHoldNotice: otherHolds.length > 0,
            holds: otherHolds,
            freeCopiesRemaining: Math.max(0, freeCopies - 1)
        });
    } catch (error) {
        console.error('Lỗi khi quét mượn trực tiếp tại kệ:', error);
        res.status(500).json({ message: 'Lỗi server khi thêm sách vào giỏ mượn' });
    }
};

// DELETE /api/borrow/drafts/items/:itemId
// Xóa một cuốn sách khỏi phiếu mượn nháp
exports.removeDraftItem = async (req, res) => {
    const { itemId } = req.params;
    const userId = req.user.id;
    try {
        const [items] = await db.execute(`
            SELECT di.*, d.user_id, d.id as draft_id
            FROM borrow_draft_items di
            JOIN borrow_drafts d ON di.draft_id = d.id
            WHERE di.id = ?
        `, [itemId]);

        if (items.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy mục sách trong phiếu' });
        }

        if (!assertCanMutateForReader(req.user, items[0].user_id, res, 'xóa mục trong phiếu mượn này')) {
            return;
        }

        await db.execute('DELETE FROM borrow_draft_items WHERE id = ?', [itemId]);

        // Nếu cuốn sách này được chuyển từ Đặt trước sách ('accepted'/'ready'), hủy luôn phiếu đặt trước đó
        await db.execute(
            `UPDATE reservations SET status = 'cancelled' WHERE user_id = ? AND book_id = ? AND status IN ('accepted', 'ready')`,
            [items[0].user_id, items[0].book_id]
        );

        // Hoàn trả lại 1 suất available_copies cho đầu sách (và đồng bộ nếu có người đang xếp hàng chờ)
        await db.execute('UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?', [items[0].book_id]);
        const { syncWaitingReservationsWithStock } = require('./reservationController');
        if (typeof syncWaitingReservationsWithStock === 'function') {
            await syncWaitingReservationsWithStock();
        }

        // Nếu phiếu nháp không còn cuốn sách nào thì tự hủy phiếu
        const [remaining] = await db.execute('SELECT COUNT(*) as count FROM borrow_draft_items WHERE draft_id = ?', [items[0].draft_id]);
        if ((remaining[0]?.count || 0) === 0) {
            await db.execute("UPDATE borrow_drafts SET status = 'cancelled' WHERE id = ?", [items[0].draft_id]);
        }

        res.status(200).json({ message: 'Đã xóa cuốn sách khỏi phiếu mượn' });
    } catch (error) {
        console.error('Lỗi khi xóa mục trong phiếu mượn:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// POST /api/borrow/drafts/items/:itemId/unverify
// Hủy đối soát (gỡ mã bản sao đã quét lộn để bạn đọc quét lại bản sao khác)
exports.unverifyDraftItem = async (req, res) => {
    const { itemId } = req.params;
    const userId = req.user.id;
    try {
        const [items] = await db.execute(`
            SELECT di.*, d.user_id, d.id as draft_id, b.title as book_title
            FROM borrow_draft_items di
            JOIN borrow_drafts d ON di.draft_id = d.id
            JOIN books b ON di.book_id = b.id
            WHERE di.id = ?
        `, [itemId]);

        if (items.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy mục sách trong phiếu' });
        }

        if (!assertCanMutateForReader(req.user, items[0].user_id, res, 'hủy đối soát mục sách này')) {
            return;
        }

        await db.execute('UPDATE borrow_draft_items SET book_copy_id = NULL WHERE id = ?', [itemId]);

        res.status(200).json({
            message: `Đã gỡ mã bản sao của cuốn «${items[0].book_title}». Bạn có thể quét lại mã QR của bản sao khác!`,
            itemId: parseInt(itemId, 10)
        });
    } catch (error) {
        console.error('Lỗi khi hủy đối soát mục sách:', error);
        res.status(500).json({ message: 'Lỗi server khi hủy đối soát' });
    }
};

// POST /api/borrow/drafts/:code/approve
// BƯỚC 3: THỦ THƯ DUYỆT 1 LẦN DUY NHẤT: Xuất kho toàn bộ sách trong phiếu mượn nháp
exports.approveBorrowDraft = async (req, res) => {
    const { code } = req.params;
    const { copyOverrides } = req.body || {}; // Tùy chọn ánh xạ: { [mã đầu sách]: mã QR bản sao }
    const processedBy = req.user.id;

    try {
        const cleanCode = decodeURIComponent(code || '').trim();
        const [drafts] = await db.execute(`
            SELECT d.*, u.full_name as reader_name, u.card_number, u.email as reader_email
            FROM borrow_drafts d
            JOIN users u ON d.user_id = u.id
            WHERE d.draft_code = ? OR d.id = ?
        `, [cleanCode, parseInt(cleanCode, 10) || 0]);

        if (drafts.length === 0) {
            return res.status(404).json({ message: `Không tìm thấy phiếu mượn nháp với mã [${cleanCode}]` });
        }

        const draft = drafts[0];
        if (draft.status === 'approved') {
            return res.status(400).json({ message: 'Phiếu mượn nháp này đã được duyệt trao sách trước đó' });
        }
        if (draft.status === 'cancelled') {
            return res.status(400).json({ message: 'Phiếu mượn nháp này đã bị hủy bỏ' });
        }
        if (new Date(draft.expires_at) < new Date()) {
            await db.execute("UPDATE borrow_drafts SET status = 'expired' WHERE id = ?", [draft.id]);
            return res.status(400).json({ message: 'Phiếu mượn nháp này đã hết hạn 24 giờ. Vui lòng tạo phiếu mới!' });
        }

        // 1. Lấy danh sách sách trong phiếu
        const [items] = await db.execute(`
            SELECT di.*, b.title as book_title, b.available_copies, b.cover_image,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location
            FROM borrow_draft_items di
            JOIN books b ON di.book_id = b.id
            WHERE di.draft_id = ?
        `, [draft.id]);

        if (items.length === 0) {
            return res.status(400).json({ message: 'Phiếu mượn không có đầu sách nào' });
        }

        // 2. Kiểm tra quy chế mượn của độc giả & giới hạn số lượng sách (items.length)
        const eligibility = await checkBorrowEligibility(draft.user_id, items.length);
        if (!eligibility.allowed) {
            return res.status(400).json({ message: eligibility.message });
        }

        const maxBorrowDays = eligibility.maxBorrowDays;
        const dueDate = new Date();
        dueDate.setDate(dueDate.getDate() + maxBorrowDays);
        const dueDateStr = toLocalDateString(dueDate);

        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            // Khóa bi quan độc giả và kiểm tra lại hạn ngạch trong transaction cho toàn bộ items.length (GĐ3.3 Quota Concurrency Guard)
            await connection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [draft.user_id]);
            const quotaCheck = await CirculationQuotaService.validateBorrowEligibility(draft.user_id, items.length, eligibility.maxBooks || 5, connection);
            if (!quotaCheck.eligible) {
                await connection.rollback();
                return res.status(400).json({ message: quotaCheck.reason });
            }

            const approvedRecords = [];

            for (const item of items) {
                let chosenCopy = null;

                // Ưu tiên 1: Dùng đúng bản sao vật lý mà thủ thư vừa quét mã QR xác nhận
                if (copyOverrides && copyOverrides[item.book_id]) {
                    const providedQr = copyOverrides[item.book_id].trim();
                    const [specificCopies] = await connection.execute(
                        'SELECT * FROM book_copies WHERE qr_code = ? AND book_id = ? LIMIT 1 FOR UPDATE',
                        [providedQr, item.book_id]
                    );
                    if (specificCopies.length > 0 && specificCopies[0].status === 'available') {
                        chosenCopy = specificCopies[0];
                    } else {
                        await connection.rollback();
                        return res.status(400).json({
                            message: `Mã bản sao [${providedQr}] không hợp lệ hoặc không thuộc cuốn «${item.book_title}» hoặc không ở trạng thái sẵn sàng!`
                        });
                    }
                }

                // Ưu tiên 2: Dùng bản sao mà độc giả đã tự quét tem tại kệ trước đó
                if (!chosenCopy && item.book_copy_id) {
                    const [preVerifiedCopies] = await connection.execute(
                        'SELECT * FROM book_copies WHERE id = ? AND book_id = ? AND status = "available" LIMIT 1 FOR UPDATE',
                        [item.book_copy_id, item.book_id]
                    );
                    if (preVerifiedCopies.length > 0) {
                        chosenCopy = preVerifiedCopies[0];
                    }
                }

                // Ưu tiên 3 (Dự phòng): Tự động chọn bản sao đầu tiên đang sẵn sàng trên kệ
                if (!chosenCopy) {
                    const [availCopies] = await connection.execute(
                        'SELECT * FROM book_copies WHERE book_id = ? AND status = "available" LIMIT 1 FOR UPDATE',
                        [item.book_id]
                    );
                    if (availCopies.length === 0) {
                        await connection.rollback();
                        return res.status(400).json({
                            message: `Đầu sách «${item.book_title}» hiện không còn bản sao nào sẵn có trong kho để xuất mượn!`
                        });
                    }
                    chosenCopy = availCopies[0];
                }

                // Tạo bản ghi phiếu mượn
                const [recordRes] = await connection.execute(
                    `INSERT INTO borrow_records (user_id, book_copy_id, due_date, status, processed_by, note)
                     VALUES (?, ?, ?, 'borrowing', ?, ?)`,
                    [draft.user_id, chosenCopy.id, dueDateStr, processedBy, `Mượn theo phiếu ${draft.draft_code}`]
                );

                // Cập nhật trạng thái bản sao sách
                await connection.execute(
                    `UPDATE book_copies SET status = 'borrowed' WHERE id = ?`,
                    [chosenCopy.id]
                );

                // Suất available_copies đã được tạm giữ ngay từ lúc tạo phiếu mượn / quét nhặt sách tại kệ
                // Khi thủ thư duyệt xuất kho, sách chuyển sang trạng thái 'borrowed' của độc giả mà không bị trừ trùng 2 lần.
                // Đồng bộ đóng mọi yêu cầu giữ chỗ online của độc giả này nếu có:
                await connection.execute(
                    'UPDATE borrow_requests SET status = "borrowed" WHERE user_id = ? AND book_id = ? AND status = "pending"',
                    [draft.user_id, item.book_id]
                );

                // Đồng bộ đóng mọi yêu cầu mượn online và đặt trước cùng đầu sách của độc giả này
                await connection.execute(
                    'UPDATE borrow_requests SET status = "borrowed" WHERE user_id = ? AND book_id = ? AND status = "pending"',
                    [draft.user_id, item.book_id]
                );
                await connection.execute(
                    'UPDATE reservations SET status = "completed" WHERE user_id = ? AND book_id = ? AND status IN ("pending", "accepted", "ready")',
                    [draft.user_id, item.book_id]
                );

                // Cập nhật trạng thái từng cuốn trong phiếu nháp
                await connection.execute(
                    `UPDATE borrow_draft_items SET status = 'borrowed', book_copy_id = ? WHERE id = ?`,
                    [chosenCopy.id, item.id]
                );

                approvedRecords.push({
                    recordId: recordRes.insertId,
                    bookId: item.book_id,
                    bookTitle: item.book_title,
                    copyQr: chosenCopy.qr_code,
                    coverImage: item.cover_image,
                    location: item.location,
                    dueDate: dueDate.toLocaleDateString('vi-VN')
                });
            }

            const [libRows] = await connection.execute('SELECT full_name FROM users WHERE id = ?', [processedBy]);
            const librarianName = libRows[0]?.full_name || 'Thủ thư trực quầy';
            const officialSlipCode = String(draft.draft_code || '')
                .replace(/^DRAFT-BRW-/i, 'PM-BRW-')
                .replace(/^DRAFT-/i, 'PM-BRW-');

            // Cập nhật trạng thái phiếu mượn nháp
            await connection.execute(
                `UPDATE borrow_drafts SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ?`,
                [processedBy, draft.id]
            );

            // Ghi nhật ký hoạt động
            await connection.execute(
                `INSERT INTO activity_logs (user_id, action, target_type, target_id, details)
                 VALUES (?, 'APPROVE_DRAFT_BORROW', 'borrow_drafts', ?, ?)`,
                [processedBy, draft.id, `Xác nhận chuyển Phiếu mượn nháp ${draft.draft_code} sang Phiếu mượn chính thức ${officialSlipCode} (${items.length} cuốn sách) cho độc giả ${draft.reader_name} (${draft.card_number})`]
            );

            // Gửi thông báo cho độc giả
            await connection.execute(
                `INSERT INTO notifications (user_id, title, message, type)
                 VALUES (?, ?, ?, 'info')`,
                [
                    draft.user_id,
                    'Phiếu mượn nháp đã chuyển thành Phiếu mượn chính thức',
                    `Thủ thư ${librarianName} đã quét xác nhận cho mượn ${items.length} cuốn sách. Phiếu mượn nháp (${draft.draft_code}) của bạn đã chuyển thành Phiếu mượn chính thức (${officialSlipCode}). Hạn trả sách: ${dueDate.toLocaleDateString('vi-VN')}. Bạn có thể lưu giữ Phiếu mượn này làm minh chứng và đối soát thông tin mượn trả khi cần thiết.`
                ]
            );

            // Gửi thông báo cho nhân sự
            await notifyAllStaff(
                'Đã xác nhận Phiếu mượn tại quầy',
                `Thủ thư ${librarianName} vừa xác nhận chuyển Phiếu mượn nháp ${draft.draft_code} thành Phiếu mượn chính thức ${officialSlipCode} (${items.length} cuốn sách) cho độc giả ${draft.reader_name} (${draft.card_number}).`,
                'info'
            );

            await connection.commit();

            const exitPass = await issueExitPass(draft.user_id, approvedRecords.map(r => ({
                book_id: r.bookId,
                title: r.bookTitle,
                qr_code: r.copyQr,
                cover_image: r.coverImage,
                location: r.location,
                due_date: r.dueDate
            })), processedBy, {
                slipCode: officialSlipCode,
                draftCode: draft.draft_code,
                dueDate: dueDateStr,
                librarianName
            });

            res.status(200).json({
                message: `Đã xác nhận cho mượn toàn bộ ${items.length} cuốn sách và chuyển sang Phiếu mượn chính thức (${officialSlipCode}) cho độc giả ${draft.reader_name}!`,
                draftCode: draft.draft_code,
                slipCode: officialSlipCode,
                readerName: draft.reader_name,
                cardNumber: draft.card_number,
                dueDate: dueDate.toLocaleDateString('vi-VN'),
                booksCount: items.length,
                records: approvedRecords,
                exitPass
            });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi phê duyệt phiếu mượn nháp:', error);
        res.status(500).json({ message: error.message || 'Lỗi server khi phê duyệt phiếu mượn nháp' });
    }
};



// DELETE /api/borrow/drafts/:id
// Hủy phiếu mượn nháp
exports.cancelBorrowDraft = async (req, res) => {
    const { id } = req.params;
    const userId = req.user.id;
    const userRole = req.user.role;

    try {
        const [drafts] = await db.execute('SELECT * FROM borrow_drafts WHERE id = ?', [id]);
        if (drafts.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy phiếu mượn nháp' });
        }

        const draft = drafts[0];
        if (!assertCanMutateForReader(req.user, draft.user_id, res, 'hủy phiếu mượn nháp này')) {
            return;
        }

        if (draft.status !== 'pending') {
            return res.status(400).json({ message: `Phiếu mượn đang ở trạng thái "${draft.status}", không thể hủy` });
        }

        // Hoàn trả lại available_copies cho tất cả các sách trong draft items
        const [pendingItems] = await db.execute(
            'SELECT book_id FROM borrow_draft_items WHERE draft_id = ? AND status = "pending"',
            [id]
        );
        for (const item of pendingItems) {
            await db.execute(
                `UPDATE reservations SET status = 'cancelled' WHERE user_id = ? AND book_id = ? AND status IN ('accepted', 'ready')`,
                [draft.user_id, item.book_id]
            );
            await db.execute('UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?', [item.book_id]);
        }

        await db.execute("UPDATE borrow_draft_items SET status = 'unavailable' WHERE draft_id = ? AND status = 'pending'", [id]);
        await db.execute("UPDATE borrow_drafts SET status = 'cancelled' WHERE id = ?", [id]);

        const { syncWaitingReservationsWithStock } = require('./reservationController');
        if (typeof syncWaitingReservationsWithStock === 'function') {
            await syncWaitingReservationsWithStock();
        }
        res.status(200).json({ message: 'Đã hủy phiếu mượn nháp thành công' });
    } catch (error) {
        console.error('Lỗi khi hủy phiếu mượn nháp:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};

// POST /api/borrow/batch-return-preview
// Xem trước thông tin gom trả nhiều cuốn sách (qua mã QR gom hoặc danh sách recordIds)
exports.previewBatchReturn = async (req, res) => {
    let { batchCode, recordIds } = req.body;
    try {
        let targetIds = [];
        if (batchCode) {
            const raw = batchCode.toString().trim();
            const match = raw.match(/RETURN-BATCH-(?:U\d+-)?([0-9,]+)/i) || raw.match(/RTN-(?:BATCH-)?([0-9,]+)/i);
            if (match) {
                targetIds = match[1].split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
            } else if (raw.startsWith('{') && raw.endsWith('}')) {
                try {
                    const parsed = JSON.parse(raw);
                    targetIds = parsed.recordIds || parsed.ids || [];
                } catch (e) {}
            }
        } else if (Array.isArray(recordIds)) {
            targetIds = recordIds.map(n => parseInt(n, 10)).filter(n => !isNaN(n));
        }

        if (!targetIds || targetIds.length === 0) {
            return res.status(400).json({ message: 'Không tìm thấy danh sách mã phiếu mượn hợp lệ' });
        }

        const placeholders = targetIds.map(() => '?').join(',');
        const [records] = await db.execute(`
            SELECT br.*, bc.qr_code, bc.id as book_copy_id, b.title as book_title, b.cover_image, b.id as book_id,
                   u.id as reader_id, u.full_name as reader_name, u.card_number, u.email as reader_email, u.phone as reader_phone
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            JOIN users u ON br.user_id = u.id
            WHERE br.id IN (${placeholders})
        `, targetIds);

        if (records.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy thông tin các phiếu mượn này' });
        }

        let hasOverdue = false;
        const books = [];

        for (const r of records) {
            const { overdueDays } = calculateOverdue(r.due_date);
            const isOverdue = overdueDays > 0;
            const isAlreadyReturned = r.status === 'returned';

            if (isOverdue && !isAlreadyReturned) {
                hasOverdue = true;
            }

            books.push({
                recordId: r.id,
                bookId: r.book_id,
                bookTitle: r.book_title,
                qrCode: r.qr_code,
                coverImage: r.cover_image,
                borrowDate: r.borrow_date,
                dueDate: r.due_date,
                status: r.status,
                isReturned: isAlreadyReturned,
                overdueDays,
                fineAmount: 0,
                isFinePaid: false,
                isOverdue
            });
        }

        const reader = {
            id: records[0].reader_id,
            fullName: records[0].reader_name,
            cardNumber: records[0].card_number,
            email: records[0].reader_email,
            phone: records[0].reader_phone
        };

        res.status(200).json({
            reader,
            books,
            totalFine: 0,
            hasOverdue,
            activeCount: books.filter(b => !b.isReturned).length,
            batchCode: batchCode || `RETURN-BATCH-${targetIds.join(',')}`
        });
    } catch (error) {
        console.error('Lỗi khi xem trước trả hàng loạt:', error);
        res.status(500).json({ message: error.message || 'Lỗi server khi xem trước trả hàng loạt' });
    }
};

// POST /api/borrow/batch-return
// Thủ thư xác nhận nhận trả hàng loạt N cuốn sách trong 1 lần
exports.batchReturnBooks = async (req, res) => {
    const { recordIds, batchCode } = req.body;
    const processedBy = req.user.id;

    try {
        let targetIds = [];
        if (Array.isArray(recordIds) && recordIds.length > 0) {
            targetIds = recordIds.map(n => parseInt(n, 10)).filter(n => !isNaN(n));
        } else if (batchCode) {
            const raw = batchCode.toString().trim();
            const match = raw.match(/RETURN-BATCH-(?:U\d+-)?([0-9,]+)/i) || raw.match(/RTN-(?:BATCH-)?([0-9,]+)/i);
            if (match) {
                targetIds = match[1].split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
            }
        }

        if (!targetIds || targetIds.length === 0) {
            return res.status(400).json({ message: 'Vui lòng cung cấp danh sách mã phiếu mượn cần trả' });
        }

        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            const placeholders = targetIds.map(() => '?').join(',');
            const [records] = await connection.execute(`
                SELECT br.*, bc.id as book_copy_id, bc.book_id, bc.qr_code, b.title as book_title, u.id as reader_id, u.full_name as reader_name
                FROM borrow_records br
                JOIN book_copies bc ON br.book_copy_id = bc.id
                JOIN books b ON bc.book_id = b.id
                JOIN users u ON br.user_id = u.id
                WHERE br.id IN (${placeholders}) AND br.status = 'borrowing'
            `, targetIds);

            if (records.length === 0) {
                await connection.rollback();
                connection.release();
                return res.status(400).json({ message: 'Không có phiếu mượn nào ở trạng thái đang mượn để nhận trả' });
            }

            let overdueReturnedCount = 0;
            const affectedReaderIds = new Set();
            const returnedList = [];
            const batchSuspensionEvents = new Map();

            for (const record of records) {
                // Bảo vệ phiếu mượn có hồ sơ sự cố (GĐ3.2.7)
                await CirculationQuotaService.assertBorrowRecordNotIncidentProtected(record.id, connection);

                const { overdueDays } = calculateOverdue(record.due_date);
                affectedReaderIds.add(record.reader_id);

                // Cập nhật bản ghi mượn trả
                await connection.execute(
                    'UPDATE borrow_records SET return_date = NOW(), status = "returned" WHERE id = ?',
                    [record.id]
                );

                // Cập nhật trạng thái bản sao sách
                await connection.execute(
                    'UPDATE book_copies SET status = "available" WHERE id = ?',
                    [record.book_copy_id]
                );

                // Tăng số lượng bản sao sẵn sàng của đầu sách lên 1
                await connection.execute(
                    'UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?',
                    [record.book_id]
                );

                // Xử lý sổ kỷ luật không thu tiền phạt & tạm ngưng quyền mượn nếu trả trễ
                if (overdueDays > 0) {
                    overdueReturnedCount += 1;
                    let prevSuspendedUntil = null;
                    if (!batchSuspensionEvents.has(record.reader_id)) {
                        try {
                            const [prevRows] = await connection.execute('SELECT suspended_until FROM users WHERE id = ? LIMIT 1', [record.reader_id]);
                            prevSuspendedUntil = prevRows?.[0]?.suspended_until || null;
                        } catch {
                            prevSuspendedUntil = null;
                        }
                    } else {
                        prevSuspendedUntil = batchSuspensionEvents.get(record.reader_id).previousSuspendedUntil;
                    }
                    const suspResult = await applyLateReturnSuspension(connection, record.reader_id, record.due_date, new Date());
                    if (suspResult.suspendedDaysAdded > 0 && suspResult.suspendedUntil) {
                        const existingEvt = batchSuspensionEvents.get(record.reader_id);
                        batchSuspensionEvents.set(record.reader_id, {
                            userId: record.reader_id,
                            previousSuspendedUntil: existingEvt ? existingEvt.previousSuspendedUntil : prevSuspendedUntil,
                            newSuspendedUntil: suspResult.suspendedUntil,
                            suspendedDaysAdded: (existingEvt?.suspendedDaysAdded || 0) + suspResult.suspendedDaysAdded,
                            overdueDays: Math.max(existingEvt?.overdueDays || 0, overdueDays),
                            bookTitle: existingEvt ? existingEvt.bookTitle : record.book_title,
                        });
                    }
                    const suspSuffix = suspResult.suspendedDaysAdded > 0 && suspResult.suspendedUntil
                        ? ` • Tạm ngưng ${suspResult.suspendedDaysAdded} ngày`
                        : '';
                    const resolvedReason = `Đã hoàn trả hàng loạt (Trễ hạn ${overdueDays} ngày • Hạn: ${new Date(record.due_date).toLocaleDateString('vi-VN')}${suspSuffix})`;

                    const [existingFines] = await connection.execute(
                        "SELECT id FROM fines WHERE borrow_record_id = ? AND (violation_type = 'overdue' OR violation_type IS NULL) LIMIT 1",
                        [record.id]
                    );

                    if (existingFines.length > 0) {
                        await connection.execute(
                            "UPDATE fines SET amount = 0, reason = ?, status = 'paid', violation_type = 'overdue', remediation_status = 'resolved', resolved_by = ?, resolved_at = NOW(), paid_at = NOW() WHERE id = ?",
                            [resolvedReason, processedBy, existingFines[0].id]
                        );
                    } else {
                        await connection.execute(
                            "INSERT INTO fines (borrow_record_id, user_id, amount, reason, status, violation_type, severity, remediation_status, resolved_by, resolved_at, paid_at) VALUES (?, ?, 0, ?, 'paid', 'overdue', 'none', 'resolved', ?, NOW(), NOW())",
                            [record.id, record.reader_id, resolvedReason, processedBy]
                        );
                    }
                } else {
                    await connection.execute(
                        "DELETE FROM fines WHERE borrow_record_id = ? AND (violation_type = 'overdue' OR violation_type IS NULL) AND remediation_status <> 'pending_remediation'",
                        [record.id]
                    );
                }

                returnedList.push({
                    recordId: record.id,
                    borrowRecordId: record.id,
                    bookId: record.book_id,
                    bookTitle: record.book_title,
                    qrCode: record.qr_code,
                    copyQr: record.qr_code,
                    borrowDate: record.borrow_date,
                    dueDate: record.due_date,
                    condition: 'normal',
                    overdueDays
                });
            }

            await ensureReturnSlipsSchema();
            await ensureExitPassesForAllBorrowRecords();
            const [readerPasses] = await connection.execute(
                'SELECT id, user_id, pass_code, items_summary, created_at FROM exit_passes WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
                [records[0].reader_id]
            );
            const parsedReaderPasses = parsePassesWithItems(readerPasses);
            const slipItems = returnedList.map(it => ({
                ...it,
                borrowSlipCode: resolveBorrowSlipCodeForRecord(parsedReaderPasses, {
                    userId: records[0].reader_id,
                    qrCode: it.qrCode,
                    borrowDate: it.borrowDate,
                    recordId: it.recordId
                })
            }));
            const returnSlip = await issueReturnSlip(connection, {
                userId: records[0].reader_id,
                processedBy,
                returnMethod: 'counter',
                items: slipItems,
                returnedAt: new Date()
            });

            const primaryStatusAfter = await getReaderCirculationStatus(records[0].reader_id, connection);

            await connection.commit();
            connection.release();

            for (const suspEvt of batchSuspensionEvents.values()) {
                dispatchSuspensionTransitionNotification({
                    ...suspEvt,
                    skipInApp: false,
                }).catch(() => {});
            }

            // Gửi thông báo kết quả chính xác cho độc giả
            const extraNotice = primaryStatusAfter && !primaryStatusAfter.eligibleToBorrow
                ? ` Lưu ý quyền mượn hiện tại: ${primaryStatusAfter.blockReason}.`
                : ' Không còn hạn chế lưu thông, bạn có thể tiếp tục mượn sách mới.';

            notifyUser(
                records[0].reader_id,
                'Hoàn tất trả sách vào kho',
                `Thủ thư đã tiếp nhận và hoàn tất thủ tục trả ${returnedList.length} cuốn sách vào kho thư viện.${extraNotice}`,
                'info'
            );

            res.status(200).json({
                success: true,
                message: `Đã nhận trả thành công toàn bộ ${returnedList.length} cuốn sách vào kho cho độc giả ${records[0].reader_name}!`,
                returnedCount: returnedList.length,
                overdueReturnedCount,
                totalFine: 0,
                readerName: records[0].reader_name,
                returnedBooks: returnedList,
                returnSlip,
                circulationStatus: primaryStatusAfter
            });
        } catch (err) {
            await connection.rollback();
            connection.release();
            throw err;
        }
    } catch (error) {
        console.error('Lỗi khi nhận trả hàng loạt:', error);
        res.status(500).json({ message: error.message || 'Lỗi server khi nhận trả hàng loạt' });
    }
};

exports.getActiveHoldsForBook = getActiveHoldsForBook;
exports.cleanupAllExpiredHolds = cleanupAllExpiredHolds;
exports.checkBorrowEligibility = checkBorrowEligibility;

// =========================================================================
// HELPER: Chuyển đổi / Phát hành Phiếu mượn chính thức (Official Borrow Slip)
// Dùng làm minh chứng xác nhận mượn sách và đối soát mượn trả khi cần thiết
// =========================================================================
async function issueExitPass(userId, booksArray, callerId = null, options = {}) {
    try {
        if (!userId || !Array.isArray(booksArray) || booksArray.length === 0) return null;

        let librarianName = options.librarianName || null;
        if (!librarianName && callerId) {
            const [libRows] = await db.execute('SELECT full_name FROM users WHERE id = ?', [callerId]);
            if (libRows.length > 0) librarianName = libRows[0].full_name;
        }
        librarianName = librarianName || 'Thủ thư trực quầy';

        const dueDateObj = options.dueDate ? new Date(options.dueDate) : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
        const dueDateFormatted = dueDateObj.toLocaleDateString('vi-VN');
        const borrowDateFormatted = new Date().toLocaleDateString('vi-VN');
        // Có hiệu lực làm chứng từ minh chứng trong suốt kỳ hạn mượn sách
        const expiresAt = Number.isNaN(dueDateObj.getTime())
            ? new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
            : new Date(dueDateObj.getTime());
        expiresAt.setHours(23, 59, 59, 999);

        const newItems = booksArray.map(b => ({
            bookId: b.book_id || b.book_real_id || b.id,
            title: b.title || b.book_title,
            copyQr: b.qr_code || b.copy_qr || b.copyQr,
            coverImage: b.cover_image || b.coverImage || null,
            location: b.location || null,
            borrowDate: borrowDateFormatted,
            dueDate: b.due_date || dueDateFormatted,
            draftCode: options.draftCode || null,
            librarianName
        }));

        const [readerRows] = await db.execute(
            'SELECT full_name, email, card_number, phone, status FROM users WHERE id = ?',
            [userId]
        );
        const readerUser = readerRows[0] || {};
        const readerMeta = {
            reader_name: readerUser.full_name || null,
            readerName: readerUser.full_name || null,
            card_number: readerUser.card_number || null,
            cardNumber: readerUser.card_number || null,
            reader_phone: readerUser.phone || null,
            reader_status: readerUser.status || 'active',
        };

        // Nếu mượn lẻ nhiều cuốn liên tiếp tại quầy trong vòng 90 giây (không qua draft riêng), gộp chung vào 1 Phiếu mượn chính thức
        if (!options.slipCode) {
            const [recentPasses] = await db.execute(`
                SELECT * FROM exit_passes
                WHERE user_id = ? AND status = 'active' AND created_at >= DATE_SUB(NOW(), INTERVAL 90 SECOND)
                ORDER BY id DESC LIMIT 1
            `, [userId]);

            if (recentPasses.length > 0) {
                const recent = recentPasses[0];
                let existingItems = [];
                try {
                    existingItems = typeof recent.items_summary === 'string' ? JSON.parse(recent.items_summary) : (recent.items_summary || []);
                } catch (e) {}
                const mergedMap = new Map();
                for (const it of [...existingItems, ...newItems]) {
                    const key = it.copyQr || `${it.bookId}-${it.title}`;
                    mergedMap.set(key, it);
                }
                const mergedItems = Array.from(mergedMap.values());
                await db.execute(
                    'UPDATE exit_passes SET book_count = ?, items_summary = ?, expires_at = ? WHERE id = ?',
                    [mergedItems.length, JSON.stringify(mergedItems), expiresAt, recent.id]
                );
                return {
                    id: recent.id,
                    passCode: recent.pass_code,
                    pass_code: recent.pass_code,
                    ...readerMeta,
                    draftCode: options.draftCode || null,
                    librarianName,
                    borrowDate: borrowDateFormatted,
                    dueDate: dueDateFormatted,
                    bookCount: mergedItems.length,
                    book_count: mergedItems.length,
                    items: mergedItems,
                    status: 'active',
                    expiresAt: expiresAt.toISOString(),
                    expires_at: expiresAt.toISOString()
                };
            }
        }

        const timestamp = Date.now().toString().slice(-6);
        const randomStr = Math.random().toString(36).substring(2, 5).toUpperCase();
        const passCode = options.slipCode || `PM-BRW-${timestamp}-${randomStr}`;

        const [res] = await db.execute(`
            INSERT INTO exit_passes (pass_code, user_id, book_count, items_summary, status, expires_at, notes)
            VALUES (?, ?, ?, ?, 'active', ?, ?)
        `, [
            passCode,
            userId,
            newItems.length,
            JSON.stringify(newItems),
            expiresAt,
            options.draftCode
                ? `Chuyển từ Phiếu mượn nháp ${options.draftCode} • Xác nhận bởi: ${librarianName} • Hạn trả: ${dueDateFormatted}`
                : `Phiếu mượn xác nhận tại quầy bởi: ${librarianName} • Hạn trả: ${dueDateFormatted}`
        ]);

        // Mượn tại quầy: chỉ gửi Email biên lai khi độc giả bật tùy chọn email_receipts (In-app luôn đã gửi)
        if (readerUser.email) {
            const shouldSendOptionalEmail = options.forceEmail === true
                ? true
                : (await getUserNotificationPreferences(userId)).emailReceipts;
            if (shouldSendOptionalEmail) {
                const emailService = require('../services/emailService');
                emailService.sendExitPassEmail({
                    to: readerUser.email,
                    userId,
                    fullName: readerUser.full_name,
                    cardNumber: readerUser.card_number,
                    passCode,
                    draftCode: options.draftCode || null,
                    librarianName,
                    dueDate: options.dueDate || dueDateObj,
                    bookCount: newItems.length,
                    books: newItems,
                    expiresAt,
                    dedupKey: `exit_pass:${passCode}`,
                }).catch(e => console.error('Lỗi khi gửi email Phiếu mượn chính thức:', e.message));
            }
        }

        return {
            id: res.insertId,
            passCode,
            pass_code: passCode,
            ...readerMeta,
            draftCode: options.draftCode || null,
            librarianName,
            borrowDate: borrowDateFormatted,
            dueDate: dueDateFormatted,
            bookCount: newItems.length,
            book_count: newItems.length,
            items: newItems,
            status: 'active',
            expiresAt: expiresAt.toISOString(),
            expires_at: expiresAt.toISOString()
        };
    } catch (err) {
        console.error('Lỗi khi phát hành Phiếu mượn chính thức:', err);
        return null;
    }
}
exports.issueExitPass = issueExitPass;

// =========================================================================
// 1. NGHIỆP VỤ HÒM TRẢ SÁCH TỰ ĐỘNG 24/7 (SMART BOOK DROP)
// =========================================================================

// POST /api/borrow/drop-box-return
// Độc giả hoặc khách thả sách vào hòm ngoài giờ 24/7 (Hỗ trợ trả đơn lẻ hoặc trả nhiều cuốn cùng lúc)
exports.dropBoxReturn = async (req, res) => {
    let { bookQrCode, bookQrCodes, readerCardNumber, note, proofImage, proofImages } = req.body;
    const callerId = req.user.id;
    const isReader = req.user.role === 'reader';

    try {
        await ensureDropBoxProofColumn();

        let rawList = [];
        if (Array.isArray(bookQrCodes) && bookQrCodes.length > 0) {
            rawList = bookQrCodes;
        } else if (Array.isArray(bookQrCode) && bookQrCode.length > 0) {
            rawList = bookQrCode;
        } else if (bookQrCode) {
            rawList = [bookQrCode];
        }

        const targetQrList = Array.from(new Set(rawList.map(qr => extractBookCopyQr(qr)).filter(Boolean)));

        if (targetQrList.length === 0) {
            return res.status(400).json({ message: 'Vui lòng cung cấp mã QR trên gáy/bìa sách cần thả vào hòm' });
        }

        if (isOwnerRole(req.user.role)) {
            return res.status(403).json({
                message: 'Chủ thư viện chỉ giám sát hệ thống, không thao tác trả sách qua hòm 24/7.'
            });
        }

        // Xử lý danh sách một hoặc nhiều ảnh chụp minh chứng
        let rawProofList = [];
        if (Array.isArray(proofImages) && proofImages.length > 0) {
            rawProofList = proofImages;
        } else if (Array.isArray(proofImage) && proofImage.length > 0) {
            rawProofList = proofImage;
        } else if (typeof proofImage === 'string' && proofImage.trim()) {
            try {
                if (proofImage.trim().startsWith('[') && proofImage.trim().endsWith(']')) {
                    const parsed = JSON.parse(proofImage);
                    if (Array.isArray(parsed)) rawProofList = parsed;
                } else {
                    rawProofList = [proofImage.trim()];
                }
            } catch {
                rawProofList = [proofImage.trim()];
            }
        }
        rawProofList = rawProofList.filter(img => typeof img === 'string' && img.trim().length > 0);

        if (rawProofList.length === 0) {
            return res.status(400).json({
                message: 'Hòm trả 24/7 bắt buộc phải có ảnh minh chứng! Vui lòng chụp hoặc tải lên ảnh cuốn sách tại hòm trả.'
            });
        }

        const ownActiveCopies = isReader ? await getCallerActiveBorrowCopies(callerId) : [];
        const verifiedCopies = [];

        // 1. Kiểm tra xác thực & tính hợp lệ cho toàn bộ danh sách sách được chọn
        for (const targetQr of targetQrList) {
            const [copies] = await db.execute(`
                SELECT bc.*, b.title, b.id as book_real_id, b.cover_image,
                       br.id as active_borrow_id, br.user_id as borrower_id, br.due_date,
                       br.status as active_borrow_status, br.drop_box_at, br.drop_box_status,
                       u.full_name as borrower_name, u.email as borrower_email, u.card_number as borrower_card
                FROM book_copies bc
                JOIN books b ON bc.book_id = b.id
                LEFT JOIN borrow_records br ON bc.id = br.book_copy_id AND br.status IN ('borrowing', 'returned_drop_box')
                LEFT JOIN users u ON br.user_id = u.id
                WHERE bc.qr_code = ?
            `, [targetQr]);

            if (copies.length === 0) {
                return res.status(404).json({ message: `Không tìm thấy mã sách [${targetQr}] trong cơ sở dữ liệu thư viện` });
            }
            const copy = copies[0];

            const eligibility = evaluateDropBoxEligibility({
                copy,
                callerUser: req.user,
                ownActiveCopies,
            });

            if (!eligibility.eligible) {
                return res.status(eligibility.httpStatus || 400).json({
                    message: eligibility.reason,
                    reason_code: eligibility.reason_code,
                    suggested_qr_codes: eligibility.suggested_qr_codes,
                    same_book_qr_code: eligibility.same_book_qr_code,
                });
            }

            // Phòng ngừa trường hợp đặc biệt theo phân quyền độc giả / nhân sự
            if (!assertCanMutateForReader(req.user, copy.borrower_id, res, 'thao tác trả sách qua hòm 24/7')) {
                return;
            }

            verifiedCopies.push(copy);
        }

        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            const dropTime = new Date();

            // Lưu các ảnh minh chứng từ base64 sang file vật lý trên đĩa nếu cần
            const storedProofList = [];
            for (let i = 0; i < rawProofList.length; i++) {
                let img = rawProofList[i];
                if (img && typeof img === 'string' && img.startsWith('data:image/')) {
                    img = await saveBase64ToDisk(img, 'proofs', `proof_copy_${verifiedCopies[0].id}_${Date.now()}_${i + 1}`);
                }
                storedProofList.push(img);
            }
            const storedProofImageField = storedProofList.length === 1 ? storedProofList[0] : JSON.stringify(storedProofList);

            const returnedItems = [];
            for (const copy of verifiedCopies) {
                const { overdueDays } = calculateOverdue(copy.due_date);

                // 2. Cập nhật phiếu mượn sang trạng thái 'returned_drop_box' kèm đường dẫn ảnh minh chứng
                // Chặn ghi đè trạng thái 'missing' hoặc thao tác trùng lặp (race condition)
                const [dropUpdate] = await connection.execute(`
                    UPDATE borrow_records 
                    SET status = 'returned_drop_box',
                        is_drop_box = 1,
                        drop_box_at = NOW(),
                        drop_box_status = 'pending_audit',
                        drop_box_audit_note = ?,
                        drop_box_proof_image = ?
                    WHERE id = ?
                      AND status = 'borrowing'
                      AND COALESCE(drop_box_status, '') <> 'missing'
                `, [note || 'Trả qua Hòm thông minh 24/7 ngoài giờ (Có ảnh minh chứng)', storedProofImageField, copy.active_borrow_id]);

                if (!dropUpdate || dropUpdate.affectedRows === 0) {
                    await connection.rollback();
                    return res.status(409).json({
                        message: `Phiếu mượn cuốn «${copy.title}» (${copy.qr_code}) hiện không còn hợp lệ để khai báo Hòm 24/7 (đã được khai báo trước đó hoặc đang có biên bản báo thiếu chờ thủ thư xác minh tại quầy)!`
                    });
                }

                // Giữ bản sao ở trạng thái an toàn (không cho mượn lại trên kệ đến khi thủ thư gom hòm kiểm tra)
                await connection.execute('UPDATE book_copies SET status = "borrowed" WHERE id = ?', [copy.id]);

                // Ghi nhật ký hệ thống
                await connection.execute(`
                    INSERT INTO activity_logs (user_id, action, target_type, target_id, details)
                    VALUES (?, 'DROP_BOX_RETURN', 'borrow_records', ?, ?)
                `, [
                    copy.borrower_id,
                    copy.active_borrow_id,
                    `Độc giả thả sách «${copy.title}» vào Hòm trả sách 24/7 kèm ${storedProofList.length} ảnh minh chứng (Mã sách: ${copy.qr_code})`
                ]);

                // Gửi thông báo in-app cho độc giả
                await connection.execute(`
                    INSERT INTO notifications (user_id, title, message, type)
                    VALUES (?, 'Biên nhận thả sách Hòm 24/7 (Đã lưu ảnh minh chứng)', ?, 'info')
                `, [
                    copy.borrower_id,
                    `Hệ thống đã ghi nhận cuốn sách "${copy.title}" (Mã: ${copy.qr_code}) kèm ${storedProofList.length} ảnh minh chứng vào Hòm trả sách 24/7 lúc ${dropTime.toLocaleTimeString('vi-VN')}. Mốc thời gian gửi đã được ghi nhận tạm tính để làm căn cứ hoàn trả khi Thủ thư xác nhận có sách thực tế trong hòm. Lưu ý: Hạn ngạch mượn sẽ được giải phóng ngay khi Thủ thư kiểm kê tiếp nhận sách.`
                ]);

                returnedItems.push({
                    recordId: copy.active_borrow_id,
                    bookTitle: copy.title,
                    copyQr: copy.qr_code,
                    borrowerName: copy.borrower_name,
                    cardNumber: copy.borrower_card,
                    droppedAt: dropTime.toISOString(),
                    overdueDays,
                    fineAmount: 0,
                    proofImage: storedProofImageField,
                    proofImages: storedProofList
                });
            }

            // Báo cho toàn bộ nhân viên thủ thư
            const summaryTitles = verifiedCopies.map(c => `«${c.title}» (${c.qr_code})`).join(', ');
            await notifyAllStaff(
                '📦 Sách mới trong Hòm trả 24/7 (Có ảnh minh chứng)',
                verifiedCopies.length === 1
                    ? `Độc giả ${verifiedCopies[0].borrower_name} vừa thả cuốn "${verifiedCopies[0].title}" (Mã: ${verifiedCopies[0].qr_code}) vào Hòm trả sách 24/7 kèm ảnh chụp minh chứng. Vui lòng đối soát vào đầu ca làm việc.`
                    : `Độc giả ${verifiedCopies[0].borrower_name} vừa thả ${verifiedCopies.length} cuốn sách [${summaryTitles}] vào Hòm trả sách 24/7 kèm ảnh chụp minh chứng. Vui lòng đối soát vào đầu ca làm việc.`,
                'info'
            );

            await connection.commit();

            // 3. Gửi email biên nhận tiếp nhận Hòm 24/7 cho bạn đọc
            for (const copy of verifiedCopies) {
                if (copy.borrower_email) {
                    const emailService = require('../services/emailService');
                    emailService.sendDropBoxReceiptEmail({
                        to: copy.borrower_email,
                        userId: copy.borrower_id,
                        fullName: copy.borrower_name,
                        cardNumber: copy.borrower_card,
                        bookTitle: copy.title,
                        copyQr: copy.qr_code,
                        droppedAt: dropTime,
                        dedupKey: `drop_box_receipt:${copy.active_borrow_id}:${dropTime.toISOString()}`,
                    }).catch(e => console.error('Lỗi khi gửi email biên nhận hòm 24/7:', e.message));
                }
            }

            const firstCopy = verifiedCopies[0];
            res.status(200).json({
                success: true,
                message: verifiedCopies.length === 1
                    ? `Đã ghi nhận gửi trả sách "${firstCopy.title}" kèm ảnh minh chứng thành công! Mốc thời gian gửi đã được lưu tạm tính (hạn ngạch sẽ giải phóng khi thủ thư kiểm kê).`
                    : `Đã ghi nhận gửi trả thành công ${verifiedCopies.length} cuốn sách kèm ảnh minh chứng! Mốc thời gian gửi đã được lưu tạm tính (hạn ngạch sẽ giải phóng khi thủ thư kiểm kê).`,
                data: {
                    recordId: firstCopy.active_borrow_id,
                    bookTitle: verifiedCopies.map(c => c.title).join(', '),
                    copyQr: verifiedCopies.map(c => c.qr_code).join(', '),
                    borrowerName: firstCopy.borrower_name,
                    cardNumber: firstCopy.borrower_card,
                    droppedAt: dropTime.toISOString(),
                    overdueDays: returnedItems[0].overdueDays,
                    fineAmount: 0,
                    proofImage: storedProofImageField,
                    proofImages: storedProofList,
                    items: returnedItems,
                    count: returnedItems.length
                }
            });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi trả sách qua hòm 24/7:', error);
        res.status(500).json({ message: error.message || 'Lỗi server khi trả sách qua hòm 24/7' });
    }
};

// GET /api/borrow/drop-box-items
// Thủ thư lấy danh sách sách hiện đang có trong Hòm 24/7 chờ đối soát
exports.getDropBoxItems = async (req, res) => {
    try {
        await ensureDropBoxProofColumn();
        const [items] = await db.execute(`
            SELECT br.id as record_id, br.borrow_date, br.due_date, br.status,
                   br.drop_box_at, br.drop_box_status, br.drop_box_audit_note, br.drop_box_proof_image,
                   bc.id as copy_id, bc.qr_code as copy_qr,
                   b.id as book_id, b.title as book_title, b.cover_image, b.isbn,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as book_location,
                   u.id as reader_id, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.email as reader_email
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            JOIN users u ON br.user_id = u.id
            WHERE br.drop_box_status = 'pending_audit' OR br.status = 'returned_drop_box'
            ORDER BY br.drop_box_at ASC
        `);

        // Bổ sung tính toán số ngày trễ hạn tại thời điểm thả hòm (không tính tiền phạt)
        const enrichedItems = items.map(it => {
            const dropDate = it.drop_box_at ? new Date(it.drop_box_at) : new Date();
            const { overdueDays } = calculateOverdue(it.due_date, dropDate);
            return {
                ...it,
                overdueDays,
                fineAmount: 0
            };
        });

        res.status(200).json(enrichedItems);
    } catch (error) {
        console.error('Lỗi khi lấy danh sách sách trong hòm 24/7:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy danh sách hòm 24/7' });
    }
};

// POST /api/borrow/drop-box-scan
// Thủ thư quét mã QR/barcode trực tiếp tại Modal Kiểm kê Hòm 24/7
exports.scanDropBoxItem = async (req, res) => {
    const { qrCode } = req.body;
    if (!qrCode || typeof qrCode !== 'string' || !qrCode.trim()) {
        return res.status(400).json({ message: 'Vui lòng cung cấp mã QR/barcode của sách' });
    }

    const rawQr = qrCode.trim();
    let normalizedQr = rawQr;
    if (rawQr.startsWith('{') && rawQr.endsWith('}')) {
        try {
            const parsed = JSON.parse(rawQr);
            normalizedQr = String(parsed.bookQrCode || parsed.qrCode || parsed.copyQr || parsed.code || rawQr).trim();
        } catch {}
    }

    try {
        await ensureDropBoxProofColumn();

        // 1. Tìm bản sao trong hệ thống thư viện
        const [copies] = await db.execute(`
            SELECT bc.id as copy_id, bc.qr_code, bc.book_id, bc.status as copy_status, bc.condition_note,
                   b.title as book_title, b.cover_image, a.name as author, b.isbn,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as book_location
            FROM book_copies bc
            JOIN books b ON bc.book_id = b.id
            LEFT JOIN authors a ON b.author_id = a.id
            WHERE bc.qr_code = ?
            LIMIT 1
        `, [normalizedQr]);

        // Trường hợp 1: Mã QR không thuộc dữ liệu thư viện -> Lost & Found (Vật phẩm lạ)
        if (copies.length === 0) {
            return res.status(200).json({
                success: true,
                scanType: 'UNKNOWN_ITEM',
                message: `Mã "${normalizedQr}" không tồn tại trong hệ thống thư viện. Thuộc diện vật phẩm lạ / Lost & Found.`,
                data: {
                    qrCode: normalizedQr,
                    isLibraryCopy: false
                }
            });
        }

        const copy = copies[0];

        // 2. Tìm các phiếu mượn mở hoặc đang chờ kiểm kê của bản sao này
        const [activeBorrows] = await db.execute(`
            SELECT br.id as record_id, br.borrow_date, br.due_date, br.status as borrow_status,
                   br.drop_box_at, br.drop_box_status, br.drop_box_audit_note, br.drop_box_proof_image,
                   br.is_drop_box,
                   u.id as reader_id, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.email as reader_email
            FROM borrow_records br
            JOIN users u ON br.user_id = u.id
            WHERE br.book_copy_id = ? AND br.status IN ('borrowing', 'overdue', 'returned_drop_box')
            ORDER BY br.id DESC
        `, [copy.copy_id]);

        // Trường hợp 2A: Sách đã được độc giả khai báo trả hòm trước đó (pending_audit)
        const declaredRecord = activeBorrows.find(
            b => b.drop_box_status === 'pending_audit' || b.borrow_status === 'returned_drop_box'
        );

        if (declaredRecord) {
            const dropDate = declaredRecord.drop_box_at ? new Date(declaredRecord.drop_box_at) : new Date();
            const { overdueDays } = calculateOverdue(declaredRecord.due_date, dropDate);
            return res.status(200).json({
                success: true,
                scanType: 'DECLARED_PENDING_AUDIT',
                message: `Đã tìm thấy bản ghi khai báo Hòm 24/7 của độc giả "${declaredRecord.reader_name}".`,
                data: {
                    recordId: declaredRecord.record_id,
                    copyId: copy.copy_id,
                    copyQr: copy.qr_code,
                    bookId: copy.book_id,
                    bookTitle: copy.book_title,
                    coverImage: copy.cover_image,
                    bookLocation: copy.book_location,
                    readerId: declaredRecord.reader_id,
                    readerName: declaredRecord.reader_name,
                    cardNumber: declaredRecord.card_number,
                    readerPhone: declaredRecord.reader_phone,
                    readerEmail: declaredRecord.reader_email,
                    borrowDate: declaredRecord.borrow_date,
                    dueDate: declaredRecord.due_date,
                    dropBoxAt: declaredRecord.drop_box_at,
                    overdueDays,
                    isDeclared: true
                }
            });
        }

        // Trường hợp 2B: Sách chưa khai báo trước, có ĐÚNG 1 phiếu mượn đang hoạt động (Unannounced Drop)
        const openBorrows = activeBorrows.filter(b => b.borrow_status === 'borrowing' || b.borrow_status === 'overdue');
        if (openBorrows.length === 1) {
            const unannouncedRecord = openBorrows[0];
            const now = new Date();
            const { overdueDays } = calculateOverdue(unannouncedRecord.due_date, now);
            return res.status(200).json({
                success: true,
                scanType: 'UNANNOUNCED_DROP',
                message: `Phát hiện sách thả hòm không khai báo trước của độc giả "${unannouncedRecord.reader_name}".`,
                data: {
                    recordId: unannouncedRecord.record_id,
                    copyId: copy.copy_id,
                    copyQr: copy.qr_code,
                    bookId: copy.book_id,
                    bookTitle: copy.book_title,
                    coverImage: copy.cover_image,
                    bookLocation: copy.book_location,
                    readerId: unannouncedRecord.reader_id,
                    readerName: unannouncedRecord.reader_name,
                    cardNumber: unannouncedRecord.card_number,
                    readerPhone: unannouncedRecord.reader_phone,
                    readerEmail: unannouncedRecord.reader_email,
                    borrowDate: unannouncedRecord.borrow_date,
                    dueDate: unannouncedRecord.due_date,
                    dropBoxAt: null,
                    overdueDays,
                    isDeclared: false
                }
            });
        }

        // Trường hợp 2C: Có nhiều hơn 1 phiếu mượn mở hoặc mâu thuẫn dữ liệu
        if (openBorrows.length > 1) {
            return res.status(200).json({
                success: false,
                scanType: 'CONFLICT_DATA',
                message: `Dữ liệu mâu thuẫn: Tìm thấy ${openBorrows.length} phiếu mượn đang mở cho bản sao "${copy.qr_code}". Yêu cầu thủ thư kiểm tra đối soát thủ công!`,
                data: {
                    copyId: copy.copy_id,
                    copyQr: copy.qr_code,
                    bookTitle: copy.book_title,
                    openBorrowCount: openBorrows.length
                }
            });
        }

        // Trường hợp 2D: Bản sao thuộc thư viện nhưng không có phiếu mượn mở nào (ví dụ đang available hoặc đã trả)
        return res.status(200).json({
            success: true,
            scanType: 'NO_ACTIVE_LOAN',
            message: `Bản sao "${copy.qr_code}" («${copy.book_title}») thuộc thư viện nhưng hiện không có phiếu mượn mở nào (Trạng thái kho: ${copy.copy_status}).`,
            data: {
                copyId: copy.copy_id,
                copyQr: copy.qr_code,
                bookTitle: copy.book_title,
                copyStatus: copy.copy_status,
                isLibraryCopy: true
            }
        });
    } catch (error) {
        console.error('Lỗi khi quét mã QR hòm trả 24/7:', error);
        res.status(500).json({ message: 'Lỗi server khi quét mã QR hòm 24/7' });
    }
};

// POST /api/borrow/drop-box-audit
// Thủ thư đối soát sách trong hòm: 'verify_intact' (nguyên vẹn) | 'report_damaged' (hư hại/mất) | 'report_missing' (thiếu sách)
exports.auditDropBoxItem = async (req, res) => {
    const { recordId, action, auditNote, severity, remediationAction } = req.body;
    const auditorId = req.user.id;

    if (!recordId || !action) {
        return res.status(400).json({ message: 'Thiếu thông tin đối soát sách hòm 24/7' });
    }

    try {
        await ensureDropBoxProofColumn();
        await ensureReturnSlipsSchema();
        await ensureExitPassesForAllBorrowRecords();

        const [auditorRows] = await db.execute('SELECT full_name FROM users WHERE id = ?', [auditorId]);
        const auditorName = auditorRows.length > 0 ? auditorRows[0].full_name : 'Thủ thư trực ca';
        const auditTime = new Date();
        const auditTimeStr = auditTime.toLocaleString('vi-VN');

        const validSeverities = ['minor', 'moderate', 'severe', 'lost'];
        const finalSeverity = validSeverities.includes(severity) ? severity : 'moderate';
        const finalViolationType = finalSeverity === 'lost' ? 'lost' : 'damaged';
        const finalRemediationAction = (remediationAction || '').trim() || (
            finalViolationType === 'lost'
                ? 'Nộp sách thay thế cùng nhan đề hoặc ấn bản tương đương theo quy định thư viện'
                : finalSeverity === 'severe'
                    ? 'Nộp sách thay thế tương đương theo quy chế thư viện'
                    : 'Khắc phục / Phục hồi hiện trạng sách dưới sự hướng dẫn của thủ thư'
        );

        // Bắt đầu transaction và khóa bản ghi chống xung đột đồng thời (Requirement III)
        const connection = await db.getConnection();
        await connection.beginTransaction();

        try {
            const [records] = await connection.execute(`
                SELECT br.*, bc.id as copy_id, bc.qr_code, bc.book_id, bc.status as copy_status,
                       b.title as book_title, b.cover_image, COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                       u.id as reader_id, u.full_name as reader_name, u.email as reader_email, u.card_number as reader_card
                FROM borrow_records br
                JOIN book_copies bc ON br.book_copy_id = bc.id
                JOIN books b ON bc.book_id = b.id
                JOIN users u ON br.user_id = u.id
                WHERE br.id = ?
                FOR UPDATE
            `, [recordId]);

            if (records.length === 0) {
                await connection.rollback();
                connection.release();
                return res.status(404).json({ message: 'Không tìm thấy phiếu mượn' });
            }
            const record = records[0];

            // Bảo vệ phiếu mượn có hồ sơ sự cố (GĐ3.2.7)
            await CirculationQuotaService.assertBorrowRecordNotIncidentProtected(record.id, connection);

            // Ngăn hai thủ thư cùng xử lý một bản sao (Double Audit Guard)
            if (record.status === 'returned') {
                await connection.rollback();
                connection.release();
                return res.status(409).json({ message: 'Bản sao này đã được thủ thư khác kiểm kê hoàn tất!' });
            }

            const dropReturnDate = record.drop_box_at ? new Date(record.drop_box_at) : auditTime;
            const { overdueDays } = calculateOverdue(record.due_date, dropReturnDate);

            let suspensionResult = { overdueDays, effectiveLateDays: 0, suspendedDaysAdded: 0, suspendedUntil: null };
            let prevSuspendedUntil = null;

            const settleLateReturnLedger = async () => {
                if (overdueDays > 0) {
                    try {
                        const [prevRows] = await connection.execute('SELECT suspended_until FROM users WHERE id = ? LIMIT 1', [record.reader_id]);
                        prevSuspendedUntil = prevRows?.[0]?.suspended_until || null;
                    } catch {
                        prevSuspendedUntil = null;
                    }
                    suspensionResult = await applyLateReturnSuspension(connection, record.reader_id, record.due_date, dropReturnDate);
                    const suspSuffix = suspensionResult.suspendedDaysAdded > 0 && suspensionResult.suspendedUntil
                        ? ` • Tạm ngưng mượn ${suspensionResult.suspendedDaysAdded} ngày`
                        : '';
                    const resolvedReason = `Đã trả qua Hòm 24/7 (Trễ hạn ${overdueDays} ngày • Hạn: ${new Date(record.due_date).toLocaleDateString('vi-VN')}${suspSuffix})`;
                    const [existingOverdue] = await connection.execute(
                        "SELECT id FROM fines WHERE borrow_record_id = ? AND (violation_type = 'overdue' OR violation_type IS NULL) LIMIT 1",
                        [record.id]
                    );
                    if (existingOverdue.length > 0) {
                        await connection.execute(
                            "UPDATE fines SET amount = 0, reason = ?, status = 'paid', violation_type = 'overdue', remediation_status = 'resolved', resolved_by = ?, resolved_at = NOW(), paid_at = NOW() WHERE id = ?",
                            [resolvedReason, auditorId, existingOverdue[0].id]
                        );
                    } else {
                        await connection.execute(
                            "INSERT INTO fines (borrow_record_id, user_id, amount, reason, status, violation_type, severity, remediation_status, resolved_by, resolved_at, paid_at) VALUES (?, ?, 0, ?, 'paid', 'overdue', 'none', 'resolved', ?, NOW(), NOW())",
                            [record.id, record.reader_id, resolvedReason, auditorId]
                        );
                    }
                } else {
                    await connection.execute(
                        "DELETE FROM fines WHERE borrow_record_id = ? AND (violation_type = 'overdue' OR violation_type IS NULL) AND remediation_status <> 'pending_remediation'",
                        [record.id]
                    );
                }
            };

            if (action === 'verify_intact') {
                const finalNote = auditNote || 'Sách nguyên vẹn đạt chuẩn lưu kho';
                await connection.execute(`
                    UPDATE borrow_records 
                    SET status = 'returned',
                        is_drop_box = 1,
                        drop_box_at = IFNULL(drop_box_at, NOW()),
                        return_date = IFNULL(drop_box_at, NOW()),
                        drop_box_status = 'verified_intact',
                        drop_box_audited_by = ?,
                        drop_box_audited_at = NOW(),
                        drop_box_audit_note = ?
                    WHERE id = ?
                `, [auditorId, finalNote, record.id]);

                await connection.execute('UPDATE book_copies SET status = "available" WHERE id = ?', [record.copy_id]);
                await connection.execute('UPDATE books SET available_copies = LEAST(total_copies, available_copies + 1) WHERE id = ?', [record.book_id]);

                await settleLateReturnLedger();
                const statusAfter = await getReaderCirculationStatus(record.reader_id, connection);

                const lateText = suspensionResult.suspendedDaysAdded > 0 && suspensionResult.suspendedUntil
                    ? ` Do trả trễ ${overdueDays} ngày, quyền mượn tạm ngưng ${suspensionResult.suspendedDaysAdded} ngày đến ${new Date(suspensionResult.suspendedUntil).toLocaleDateString('vi-VN')}.`
                    : '';
                const extraHold = statusAfter && !statusAfter.eligibleToBorrow && suspensionResult.suspendedDaysAdded === 0
                    ? ` Lưu ý: quyền mượn vẫn hạn chế do ${statusAfter.blockReason}.`
                    : '';

                await connection.execute(`
                    INSERT INTO notifications (user_id, title, message, type)
                    VALUES (?, '✅ Thủ thư đã xác nhận sách trả Hòm 24/7', ?, ?)
                `, [
                    record.reader_id,
                    `Thủ thư ${auditorName} đã kiểm kê và xác nhận cuốn sách "${record.book_title}" (Mã: ${record.qr_code}) gửi qua Hòm 24/7 lúc ${auditTimeStr}. Kết quả: Sách nguyên vẹn, đã nhập kho hoàn tất!${lateText}${extraHold}`,
                    statusAfter?.eligibleToBorrow ? 'info' : 'warning'
                ]);
            } else if (action === 'report_damaged') {
                const finalNote = auditNote || 'Phát hiện sách hư hại/rách trang khi kiểm kê sách trả ngoài giờ';

                await connection.execute(`
                    UPDATE borrow_records 
                    SET status = 'returned',
                        is_drop_box = 1,
                        drop_box_at = IFNULL(drop_box_at, NOW()),
                        return_date = IFNULL(drop_box_at, NOW()),
                        drop_box_status = 'damaged',
                        drop_box_audited_by = ?,
                        drop_box_audited_at = NOW(),
                        drop_box_audit_note = ?
                    WHERE id = ?
                `, [auditorId, finalNote, record.id]);

                await connection.execute('UPDATE book_copies SET status = ?, condition_note = ? WHERE id = ?', [
                    finalViolationType === 'lost' ? 'lost' : 'damaged',
                    finalNote,
                    record.copy_id
                ]);

                await settleLateReturnLedger();

                // Non-monetary damage/loss remediation incident (PENDING_REMEDIATION)
                await connection.execute(`
                    INSERT INTO fines (
                        borrow_record_id, user_id, amount, reason, status,
                        violation_type, severity, remediation_status, remediation_action, created_at
                    ) VALUES (?, ?, 0, ?, 'unpaid', ?, ?, 'pending_remediation', ?, NOW())
                `, [
                    record.id,
                    record.reader_id,
                    `Biên bản ${finalViolationType === 'lost' ? 'mất sách' : 'hư hại sách'} qua Hòm 24/7 («${record.book_title}»): ${finalNote}`,
                    finalViolationType,
                    finalSeverity,
                    finalRemediationAction
                ]);

                await connection.execute(`
                    INSERT INTO notifications (user_id, title, message, type)
                    VALUES (?, '⚠️ Biên bản hiện trạng sách Hòm 24/7 — Chờ khắc phục', ?, 'warning')
                `, [
                    record.reader_id,
                    `Thủ thư ${auditorName} đã kiểm kê cuốn sách "${record.book_title}" gửi qua Hòm 24/7 lúc ${auditTimeStr} và ghi nhận tình trạng (${finalSeverity}): "${finalNote}". Hướng xử lý: ${finalRemediationAction}. Quyền mượn/đặt trước tạm ngưng cho đến khi thủ thư xác nhận bạn đã hoàn tất khắc phục.`
                ]);
            } else if (action === 'report_missing') {
                const finalNote = auditNote || 'Thủ thư kiểm kê không tìm thấy cuốn sách này trong hòm';
                await connection.execute(`
                    UPDATE borrow_records 
                    SET status = 'borrowing',
                        drop_box_status = 'missing',
                        drop_box_audited_by = ?,
                        drop_box_audited_at = NOW(),
                        drop_box_audit_note = ?
                    WHERE id = ?
                `, [auditorId, finalNote, record.id]);

                await connection.execute(`
                    INSERT INTO notifications (user_id, title, message, type)
                    VALUES (?, '🚨 Cảnh báo đối soát Hòm trả 24/7: Không thấy sách', ?, 'warning')
                `, [
                    record.reader_id,
                    `CẢNH BÁO: Thủ thư ${auditorName} kiểm kê Hòm trả 24/7 lúc ${auditTimeStr} nhưng không tìm thấy cuốn sách "${record.book_title}". Phiếu mượn đã được hoàn tác về ĐANG MƯỢN. Vui lòng mang ảnh minh chứng đến quầy để đối soát lại!`
                ]);
            }

            const circulationStatus = await getReaderCirculationStatus(record.reader_id, connection);

            // Tạo Phiếu trả sách điện tử chính thức (RT-...) khi Thủ thư xác nhận kiểm kê (nguyên vẹn hoặc hư hỏng)
            let returnSlip = null;
            if (action === 'verify_intact' || action === 'report_damaged') {
                const [readerPassRows] = await connection.execute(
                    'SELECT id, user_id, pass_code, items_summary, created_at FROM exit_passes WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
                    [record.reader_id]
                );
                const parsedReaderPasses = parsePassesWithItems(readerPassRows);
                const borrowSlipCode = resolveBorrowSlipCodeForRecord(parsedReaderPasses, {
                    userId: record.reader_id,
                    qrCode: record.qr_code,
                    borrowDate: record.borrow_date,
                    recordId: record.id
                });
                const slipCondition = action === 'report_damaged'
                    ? (finalViolationType === 'lost' ? 'lost' : 'damaged')
                    : 'normal';
                const slipNote = auditNote || (
                    action === 'verify_intact'
                        ? 'Sách nguyên vẹn đạt chuẩn lưu kho'
                        : 'Phát hiện sách hư hại/rách trang khi kiểm kê sách trả ngoài giờ'
                );

                returnSlip = await issueReturnSlip(connection, {
                    userId: record.reader_id,
                    processedBy: auditorId,
                    returnMethod: 'drop_box',
                    dropBoxReceivedAt: dropReturnDate,
                    returnedAt: auditTime,
                    notes: `Hòm trả sách 24/7 • Kiểm kê bởi: ${auditorName}`,
                    sendEmail: false,
                    items: [{
                        borrowRecordId: record.id,
                        borrowSlipCode,
                        bookId: record.book_id,
                        bookTitle: record.book_title,
                        copyQr: record.qr_code,
                        coverImage: record.cover_image || null,
                        location: record.location,
                        borrowDate: record.borrow_date,
                        dueDate: record.due_date,
                        condition: slipCondition,
                        conditionNote: action === 'report_damaged' ? slipNote : null,
                        overdueDays
                    }]
                });
            }

            // Ghi log
            await connection.execute(`
                INSERT INTO activity_logs (user_id, action, target_type, target_id, details)
                VALUES (?, 'DROP_BOX_AUDIT', 'borrow_records', ?, ?)
            `, [
                auditorId,
                record.id,
                `Thủ thư ${auditorName} đối soát hòm 24/7 cho cuốn «${record.book_title}»: ${action} (${auditNote || '---'})${returnSlip ? ` • Phiếu trả: ${returnSlip.returnCode}` : ''}`
            ]);

            await connection.commit();

            // Đồng bộ hàng đợi Reservation khi sách NGUYÊN VẸN được tiếp nhận (Requirement II.5, IV.10)
            if (action === 'verify_intact') {
                try {
                    const { syncWaitingReservationsWithStock } = require('./reservationController');
                    if (typeof syncWaitingReservationsWithStock === 'function') {
                        await syncWaitingReservationsWithStock();
                    }
                } catch (resvErr) {
                    console.error('Lỗi khi kích hoạt hàng đợi đặt trước sau kiểm kê hòm trả:', resvErr.message);
                }
            }

            // Gửi email khi trạng thái thực sự chuyển sang SUSPENDED (không lặp lại)
            if (suspensionResult.suspendedDaysAdded > 0 && suspensionResult.suspendedUntil) {
                dispatchSuspensionTransitionNotification({
                    userId: record.reader_id,
                    previousSuspendedUntil: prevSuspendedUntil,
                    newSuspendedUntil: suspensionResult.suspendedUntil,
                    suspendedDaysAdded: suspensionResult.suspendedDaysAdded,
                    overdueDays,
                    bookTitle: record.book_title,
                    skipInApp: true,
                }).catch(() => {});
            }

            // Hòm 24/7 kiểm kê bình thường -> CHỈ In-app (KHÔNG gửi email trùng lặp); chỉ gửi Email khi phát hiện sự cố hư hỏng / mất sách
            if (record.reader_email && (action === 'report_damaged' || action === 'report_missing')) {
                const emailService = require('../services/emailService');
                emailService.sendDropBoxAuditResultEmail({
                    to: record.reader_email,
                    userId: record.reader_id,
                    fullName: record.reader_name,
                    cardNumber: record.reader_card,
                    bookTitle: record.book_title,
                    copyQr: record.qr_code,
                    action,
                    auditorName,
                    auditNote,
                    severity: finalSeverity,
                    remediationAction: finalRemediationAction,
                    auditedAt: auditTime,
                    dedupKey: `drop_box_incident:${record.id}:${action}:${toLocalDateString(auditTime)}`,
                }).catch(e => console.error('Lỗi khi gửi email kết quả đối soát hòm 24/7:', e.message));
            }

            res.status(200).json({
                success: true,
                message: returnSlip
                    ? `Đã hoàn tất đối soát cuốn sách "${record.book_title}" và phát hành Phiếu trả ${returnSlip.returnCode}!`
                    : `Đã hoàn tất đối soát cuốn sách "${record.book_title}" (${action}) và gửi thông báo cho bạn đọc!`,
                circulationStatus,
                returnSlip
            });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Lỗi khi đối soát hòm trả sách 24/7:', error);
        res.status(500).json({ message: 'Lỗi server khi đối soát hòm 24/7' });
    }
};

// GET /api/borrow/drop-box-missing
// Lấy danh sách toàn bộ các sự cố thiếu sách Hòm 24/7 đang chờ xử lý
exports.getDropBoxMissingIncidents = async (req, res) => {
    try {
        const [items] = await db.execute(`
            SELECT br.id as record_id, br.borrow_date, br.due_date, br.status,
                   br.drop_box_at, br.drop_box_status, br.drop_box_audit_note, br.drop_box_audited_at, br.drop_box_proof_image,
                   auditor.full_name as drop_box_audited_by_name,
                   bc.id as copy_id, bc.qr_code as copy_qr,
                   b.id as book_id, b.title as book_title, b.cover_image, b.isbn,
                   COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as book_location,
                   u.id as reader_id, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.email as reader_email
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            JOIN users u ON br.user_id = u.id
            LEFT JOIN users auditor ON br.drop_box_audited_by = auditor.id
            WHERE br.drop_box_status = 'missing'
            ORDER BY br.drop_box_audited_at DESC, br.drop_box_at DESC
        `);

        const enrichedItems = items.map(it => {
            const dropDate = it.drop_box_at ? new Date(it.drop_box_at) : new Date();
            const { overdueDays } = calculateOverdue(it.due_date, dropDate);
            return {
                ...it,
                overdueDays
            };
        });

        res.status(200).json(enrichedItems);
    } catch (error) {
        console.error('Lỗi khi lấy danh sách sự cố thiếu sách Hòm 24/7:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy danh sách sự cố' });
    }
};

// POST /api/borrow/drop-box-missing/resolve
// Cập nhật kết quả xử lý hoặc ghi chú tiến độ xác minh sự cố thiếu sách
exports.resolveDropBoxMissingIncident = async (req, res) => {
    const { recordId, resolutionType, note, severity, remediationAction } = req.body;
    const auditorId = req.user.id;

    if (!recordId || !resolutionType) {
        return res.status(400).json({ message: 'Thiếu thông tin xử lý sự cố' });
    }

    try {
        const [records] = await db.execute(`
            SELECT br.*, bc.id as copy_id, bc.qr_code, bc.book_id,
                   b.title as book_title, b.cover_image, COALESCE(b.location, 'Phòng 01 - Kệ 01 - Ngăn 01') as location,
                   u.id as reader_id, u.full_name as reader_name, u.email as reader_email, u.card_number as reader_card
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            JOIN users u ON br.user_id = u.id
            WHERE br.id = ? AND br.drop_box_status = 'missing'
        `, [recordId]);

        if (records.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy hồ sơ sự cố thiếu sách hòm 24/7' });
        }
        const record = records[0];

        const [auditorRows] = await db.execute('SELECT full_name FROM users WHERE id = ?', [auditorId]);
        const auditorName = auditorRows.length > 0 ? auditorRows[0].full_name : 'Thủ thư xử lý sự cố';
        const now = new Date();
        const nowStr = now.toLocaleString('vi-VN');

        if (resolutionType === 'add_note') {
            const addedNote = (note || '').trim();
            if (!addedNote) {
                return res.status(400).json({ message: 'Vui lòng nhập nội dung ghi chú xác minh' });
            }
            const updatedAuditNote = record.drop_box_audit_note
                ? `${record.drop_box_audit_note}\n[${nowStr} - ${auditorName}]: ${addedNote}`
                : `[${nowStr} - ${auditorName}]: ${addedNote}`;

            await db.execute(
                'UPDATE borrow_records SET drop_box_audit_note = ? WHERE id = ?',
                [updatedAuditNote, record.id]
            );

            await db.execute(
                'INSERT INTO activity_logs (user_id, action, target_type, target_id, details) VALUES (?, "INVESTIGATE_DROP_BOX_MISSING", "borrow_records", ?, ?)',
                [auditorId, record.id, `Cập nhật tiến độ xác minh sự cố thiếu sách "${record.book_title}" (${record.qr_code}): ${addedNote}`]
            );

            return res.status(200).json({
                success: true,
                message: 'Đã cập nhật tiến độ xác minh sự cố thành công!',
                auditNote: updatedAuditNote
            });
        }

        if (resolutionType === 'found_intact') {
            // Sách đã tìm thấy nguyên vẹn sau xác minh: hoàn tất thủ tục trả sách
            req.body.action = 'verify_intact';
            req.body.auditNote = (note || '').trim() || `Đã tìm thấy sách sau xác minh đối soát camera (Thủ thư ${auditorName} ghi nhận)`;
            return exports.auditDropBoxItem(req, res);
        }

        if (resolutionType === 'confirm_lost') {
            // Xác nhận mất sách / không thể tìm thấy: chuyển sang biên bản hiện vật
            req.body.action = 'report_damaged';
            req.body.severity = severity || 'lost';
            req.body.auditNote = (note || '').trim() || `Xác nhận mất sách sau xác minh đối soát Hòm 24/7 (Thủ thư ${auditorName})`;
            req.body.remediationAction = remediationAction || 'Nộp sách thay thế cùng nhan đề hoặc ấn bản tương đương theo quy định thư viện';
            return exports.auditDropBoxItem(req, res);
        }

        return res.status(400).json({ message: 'Hình thức xử lý sự cố không hợp lệ' });
    } catch (error) {
        console.error('Lỗi khi xử lý sự cố thiếu sách hòm 24/7:', error);
        res.status(500).json({ message: 'Lỗi server khi xử lý sự cố' });
    }
};

// =========================================================================
// 2. NGHIỆP VỤ PHIẾU MƯỢN CHÍNH THỨC & ĐỐI SOÁT CHỨNG TỪ (OFFICIAL BORROW SLIP)
// =========================================================================

// Helper: Đồng bộ chính xác ngày mượn (borrowDate) và hạn trả 14 ngày (dueDate) từ borrow_records hoặc từ thời điểm tạo phiếu (created_at + 14 ngày)
async function enrichExitPassWithBorrowRecords(pass, cachedUserRecords = null) {
    if (!pass) return null;
    let records = cachedUserRecords;
    if (!records && pass.user_id) {
        const [rows] = await db.execute(`
            SELECT br.id, br.borrow_date, br.due_date, br.status,
                   bc.qr_code, bc.book_id, b.title,
                   u_lib.full_name as librarian_name
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            LEFT JOIN users u_lib ON br.processed_by = u_lib.id AND u_lib.role IN ('librarian', 'admin', 'owner')
            WHERE br.user_id = ?
            ORDER BY br.borrow_date DESC
        `, [pass.user_id]);
        records = rows;
    }
    records = records || [];

    let rawItems = [];
    try {
        rawItems = typeof pass.items_summary === 'string' ? JSON.parse(pass.items_summary) : (pass.items_summary || []);
    } catch (e) {}
    if (!Array.isArray(rawItems)) rawItems = [];

    const createdDate = pass.created_at ? new Date(pass.created_at) : new Date();
    const defaultBorrowDateStr = createdDate.toLocaleDateString('vi-VN');
    const defaultDueDateObj = new Date(createdDate.getTime());
    defaultDueDateObj.setDate(defaultDueDateObj.getDate() + 14);
    const defaultDueDateStr = defaultDueDateObj.toLocaleDateString('vi-VN');

    const enrichedItems = rawItems.map(it => {
        const itemQr = it.copyQr || it.qr_code || null;
        const itemTitle = it.title || it.book_title || null;
        const itemBookId = it.bookId || it.book_id || null;

        // Tìm bản ghi mượn khớp với cuốn sách này và gần thời điểm tạo phiếu nhất
        const matchedRecord = records.find(r => {
            if (it.recordId && r.id === it.recordId) return true;
            if (itemQr && r.qr_code === itemQr) return true;
            if (itemBookId && r.book_id === itemBookId) return true;
            if (itemTitle && r.title === itemTitle) return true;
            return false;
        });

        let bDateStr = defaultBorrowDateStr;
        let dDateStr = defaultDueDateStr;

        if (matchedRecord && matchedRecord.borrow_date && matchedRecord.due_date) {
            bDateStr = new Date(matchedRecord.borrow_date).toLocaleDateString('vi-VN');
            dDateStr = new Date(matchedRecord.due_date).toLocaleDateString('vi-VN');
        } else if (it.borrowDate && it.dueDate) {
            bDateStr = it.borrowDate;
            dDateStr = it.dueDate;
        }

        return {
            ...it,
            title: itemTitle || matchedRecord?.title || 'Ấn phẩm thư viện',
            copyQr: itemQr || matchedRecord?.qr_code || 'N/A',
            borrowDate: bDateStr,
            dueDate: dDateStr,
            librarianName: it.librarianName || matchedRecord?.librarian_name || 'Thủ thư trực quầy'
        };
    });

    const primaryItem = enrichedItems[0] || {};
    return {
        items: enrichedItems,
        borrowDate: primaryItem.borrowDate || defaultBorrowDateStr,
        dueDate: primaryItem.dueDate || defaultDueDateStr,
        librarianName: primaryItem.librarianName || 'Thủ thư trực quầy'
    };
}

// GET /api/borrow/exit-passes/my-active
// Độc giả lấy Phiếu mượn chính thức đang có hiệu lực (chỉ khi đang có sách mượn lưu thông)
exports.getMyActiveExitPass = async (req, res) => {
    const userId = req.user.id;

    try {
        await ensureExitPassesForAllBorrowRecords();

        // 1. Kiểm tra độc giả có cuốn sách nào đang mượn ('borrowing') hay không
        const [activeLoans] = await db.execute(`
            SELECT id FROM borrow_records WHERE user_id = ? AND status = 'borrowing'
        `, [userId]);

        if (activeLoans.length === 0) {
            // Không có sách mượn hoạt động -> Không có phiếu mượn chính thức đang lưu thông
            return res.status(200).json(null);
        }

        // 2. Tìm Phiếu mượn còn hiệu lực lưu thông (bao gồm cả phiếu đã ghi nhận kiểm tra đối soát)
        const [activePasses] = await db.execute(`
            SELECT ep.*, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.status as reader_status, u.avatar_url
            FROM exit_passes ep
            JOIN users u ON ep.user_id = u.id
            WHERE ep.user_id = ? AND ep.status IN ('active', 'used') AND ep.expires_at > NOW()
            ORDER BY ep.created_at DESC LIMIT 1
        `, [userId]);

        if (activePasses.length === 0) {
            return res.status(200).json(null);
        }

        const pass = activePasses[0];
        const enriched = await enrichExitPassWithBorrowRecords(pass);

        const now = new Date();
        const exp = new Date(pass.expires_at);
        const minutesLeft = Math.max(0, Math.ceil((exp.getTime() - now.getTime()) / 60000));

        const resultObj = {
            ...pass,
            items: enriched.items,
            borrowDate: enriched.borrowDate,
            dueDate: enriched.dueDate,
            librarianName: enriched.librarianName,
            minutesLeft,
            isExpired: false,
            displayStatus: pass.status === 'used' ? 'used' : 'active',
            isValid: true
        };

        res.status(200).json({
            exitPass: resultObj,
            ...resultObj
        });
    } catch (error) {
        console.error('Lỗi khi lấy phiếu mượn chính thức:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy phiếu mượn chính thức' });
    }
};

// GET /api/borrow/exit-passes/my-history
// Toàn bộ lịch sử biên lai mượn sách số hóa của độc giả
exports.getMyExitPassesHistory = async (req, res) => {
    const userId = req.user.id;

    try {
        await ensureExitPassesForAllBorrowRecords();

        const [passes] = await db.execute(`
            SELECT ep.*, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.status as reader_status, u.avatar_url
            FROM exit_passes ep
            JOIN users u ON ep.user_id = u.id
            WHERE ep.user_id = ?
            ORDER BY ep.created_at DESC LIMIT 50
        `, [userId]);

        const [userRecords] = await db.execute(`
            SELECT br.id, br.borrow_date, br.due_date, br.status,
                   bc.qr_code, bc.book_id, b.title,
                   u_lib.full_name as librarian_name
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            LEFT JOIN users u_lib ON br.processed_by = u_lib.id AND u_lib.role IN ('librarian', 'admin', 'owner')
            WHERE br.user_id = ?
            ORDER BY br.borrow_date DESC
        `, [userId]);

        const now = new Date();
        const formatted = await Promise.all(passes.map(async (pass) => {
            const enriched = await enrichExitPassWithBorrowRecords(pass, userRecords);

            const exp = new Date(pass.expires_at);
            const isTimeExpired = exp.getTime() <= now.getTime();
            const isValid = pass.status === 'active' && !isTimeExpired;
            const minutesLeft = isValid ? Math.max(0, Math.ceil((exp.getTime() - now.getTime()) / 60000)) : 0;
            const displayStatus = pass.status === 'used' ? 'used' : (isTimeExpired ? 'expired' : pass.status);

            return {
                ...pass,
                items: enriched.items,
                borrowDate: enriched.borrowDate,
                dueDate: enriched.dueDate,
                librarianName: enriched.librarianName,
                minutesLeft,
                isValid,
                isExpired: !isValid,
                displayStatus
            };
        }));

        res.status(200).json(formatted);
    } catch (error) {
        console.error('Lỗi khi lấy lịch sử biên lai:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy lịch sử biên lai mượn' });
    }
};

// GET /api/borrow/exit-passes/active-list
// Thủ thư / Quản trị viên lấy danh sách Phiếu mượn chính thức (PM-BRW-...) trong thư viện để tra cứu & đối soát
exports.getActiveExitPassesList = async (req, res) => {
    try {
        await ensureExitPassesForAllBorrowRecords();

        const [passes] = await db.execute(`
            SELECT ep.*, u.full_name as reader_name, u.card_number, u.avatar_url, u.email, u.phone, u.phone as reader_phone, u.status as reader_status,
                   v.full_name as verified_by_name
            FROM exit_passes ep
            JOIN users u ON ep.user_id = u.id
            LEFT JOIN users v ON ep.verified_by = v.id
            ORDER BY ep.created_at DESC LIMIT 100
        `);

        const formatted = await Promise.all(passes.map(async (p) => {
            const enriched = await enrichExitPassWithBorrowRecords(p);
            const now = new Date();
            const exp = new Date(p.expires_at);
            const isExpired = p.status === 'active' && now > exp;
            return {
                ...p,
                pass_code: (p.pass_code || '').replace(/^PASS-EXP-/i, 'PM-BRW-'),
                items: enriched.items,
                borrowDate: enriched.borrowDate,
                dueDate: enriched.dueDate,
                librarianName: enriched.librarianName,
                status: isExpired ? 'expired' : p.status,
                minutesLeft: Math.max(0, Math.ceil((exp.getTime() - now.getTime()) / 60000))
            };
        }));

        res.status(200).json(formatted);
    } catch (error) {
        console.error('Lỗi khi lấy danh sách phiếu mượn chính thức:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy danh sách phiếu mượn chính thức' });
    }
};

// POST /api/borrow/exit-passes/verify
// Thủ thư / Nhân viên quét mã QR Phiếu mượn hoặc Thẻ Độc Giả để tra cứu & đối soát chứng từ mượn trả
exports.verifyExitPass = async (req, res) => {
    let { passCode } = req.body;
    if (!passCode) {
        return res.status(400).json({ message: 'Vui lòng cung cấp mã Phiếu mượn hoặc mã thẻ độc giả cần đối soát' });
    }

    try {
        await ensureExitPassesForAllBorrowRecords();
        let code = passCode.toString().trim();
        if (code.startsWith('{') && code.endsWith('}')) {
            try {
                const parsed = JSON.parse(code);
                code = parsed.passCode || parsed.code || parsed.cardNumber || parsed.card_number || code;
            } catch (e) {}
        }

        // Nếu quét mã DRAFT-BRW-... đang ở trạng thái pending (Phiếu mượn nháp chưa được Thủ thư xác nhận)
        if (code.toUpperCase().startsWith('DRAFT-')) {
            const [pendingDrafts] = await db.execute(`
                SELECT d.*, u.full_name, u.card_number
                FROM borrow_drafts d
                JOIN users u ON d.user_id = u.id
                WHERE d.draft_code = ? AND d.status = 'pending'
                LIMIT 1
            `, [code]);
            if (pendingDrafts.length > 0) {
                return res.status(200).json({
                    valid: false,
                    status: 'no_pass',
                    message: `CHƯA XÁC NHẬN CHO MƯỢN: Mã [${code}] đang là Phiếu mượn nháp (Giữ chỗ 24h) của độc giả ${pendingDrafts[0].full_name} (${pendingDrafts[0].card_number}), chưa được Thủ thư quét xác nhận xuất kho! Vui lòng hướng dẫn độc giả qua quầy Thủ thư để xác nhận chuyển sang Phiếu mượn chính thức.`,
                    reader: {
                        id: pendingDrafts[0].user_id,
                        full_name: pendingDrafts[0].full_name,
                        card_number: pendingDrafts[0].card_number
                    }
                });
            }
        }

        const convertedSlipCode = code.replace(/^DRAFT-BRW-/i, 'PM-BRW-').replace(/^DRAFT-/i, 'PM-BRW-');
        const legacyPassCode = code.replace(/^PM-BRW-/i, 'PASS-EXP-');

        // 1. Tìm Phiếu mượn theo pass_code trực tiếp HOẶC mã chuyển đổi từ DRAFT HOẶC theo mã thẻ độc giả / user id / email
        const [passes] = await db.execute(`
            SELECT ep.*, u.full_name as reader_name, u.card_number, u.avatar_url, u.email, u.phone, u.phone as reader_phone, u.status as reader_status
            FROM exit_passes ep
            JOIN users u ON ep.user_id = u.id
            WHERE ep.pass_code = ? OR ep.pass_code = ? OR ep.pass_code = ? OR u.card_number = ? OR u.id = ? OR u.email = ?
            ORDER BY ep.created_at DESC
            LIMIT 1
        `, [code, convertedSlipCode, legacyPassCode, code, code, code]);

        if (passes.length === 0) {
            const [users] = await db.execute(`
                SELECT id, full_name, card_number FROM users 
                WHERE card_number = ? OR id = ? OR email = ?
                LIMIT 1
            `, [code, code, code]);

            if (users.length > 0) {
                return res.status(200).json({
                    valid: false,
                    status: 'no_pass',
                    message: `CHƯA CÓ PHIẾU MƯỢN: Độc giả ${users[0].full_name} (${users[0].card_number}) chưa có Phiếu mượn sách nào được Thủ thư xác nhận xuất kho!`,
                    reader: users[0]
                });
            }

            return res.status(404).json({
                valid: false,
                message: `MÃ KHÔNG TỒN TẠI: Không tìm thấy Phiếu mượn hoặc thẻ độc giả [${code}] trên hệ thống!`
            });
        }

        const pass = passes[0];
        const enriched = await enrichExitPassWithBorrowRecords(pass);
        const now = new Date();
        const exp = new Date(pass.expires_at);
        const minutesLeft = Math.max(0, Math.ceil((exp.getTime() - now.getTime()) / 60000));

        const enrichedPass = {
            ...pass,
            pass_code: (pass.pass_code || '').replace(/^PASS-EXP-/i, 'PM-BRW-'),
            items: enriched.items,
            borrowDate: enriched.borrowDate,
            dueDate: enriched.dueDate,
            librarianName: enriched.librarianName,
            minutesLeft
        };

        if (pass.status === 'used') {
            return res.status(200).json({
                valid: true,
                status: 'used',
                message: `✅ PHIẾU MƯỢN ĐÃ ĐỐI SOÁT KIỂM TRA: Phiếu mượn (${enrichedPass.pass_code}) đã được ghi nhận đối soát lúc ${new Date(pass.verified_at).toLocaleTimeString('vi-VN')}.`,
                pass: enrichedPass
            });
        }

        // Hợp lệ để đối soát!
        res.status(200).json({
            valid: true,
            status: 'active',
            message: `✅ PHIẾU MƯỢN CHÍNH THỨC HỢP LỆ: Thủ thư đã xác nhận cho mượn ${pass.book_count} cuốn sách (${enrichedPass.pass_code}).`,
            pass: enrichedPass
        });
    } catch (error) {
        console.error('Lỗi khi kiểm tra Phiếu mượn:', error);
        res.status(500).json({ message: 'Lỗi server khi xác minh Phiếu mượn' });
    }
};

// POST /api/borrow/exit-passes/clear
// Thủ thư / Nhân viên nhấn "Ghi nhận đã kiểm tra đối soát"
exports.clearExitPass = async (req, res) => {
    const { passCode, notes } = req.body;
    const verifiedBy = req.user.id;

    if (!passCode) {
        return res.status(400).json({ message: 'Thiếu mã Phiếu mượn hoặc mã thẻ độc giả' });
    }

    try {
        let code = passCode.toString().trim();
        if (code.startsWith('{') && code.endsWith('}')) {
            try {
                const parsed = JSON.parse(code);
                code = parsed.passCode || parsed.code || parsed.cardNumber || parsed.card_number || code;
            } catch (e) {}
        }

        const convertedSlipCode = code.replace(/^DRAFT-BRW-/i, 'PM-BRW-').replace(/^DRAFT-/i, 'PM-BRW-');

        const [passes] = await db.execute(`
            SELECT ep.*, u.full_name as reader_name, u.card_number
            FROM exit_passes ep
            JOIN users u ON ep.user_id = u.id
            WHERE ep.pass_code = ? OR ep.pass_code = ? OR u.card_number = ? OR u.id = ?
            ORDER BY ep.created_at DESC
            LIMIT 1
        `, [code, convertedSlipCode, code, code]);

        if (passes.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy Phiếu mượn hoặc thẻ độc giả' });
        }
        const pass = passes[0];

        if (pass.status === 'used') {
            return res.status(400).json({ message: 'Phiếu mượn này đã được ghi nhận kiểm tra đối soát trước đó!' });
        }

        await db.execute(`
            UPDATE exit_passes 
            SET status = 'used',
                verified_by = ?,
                verified_at = NOW(),
                notes = ?
            WHERE id = ?
        `, [verifiedBy, notes || 'Nhân viên đã đối soát đúng số lượng và danh mục sách trên Phiếu mượn', pass.id]);

        // Ghi nhật ký
        await db.execute(`
            INSERT INTO activity_logs (user_id, action, target_type, target_id, details)
            VALUES (?, 'RECEIPT_VERIFIED', 'exit_passes', ?, ?)
        `, [
            verifiedBy,
            pass.id,
            `Ghi nhận kiểm tra đối soát Phiếu mượn cho độc giả ${pass.reader_name} (${pass.book_count} cuốn sách theo mã ${pass.pass_code})`
        ]);

        // Thông báo bạn đọc
        await db.execute(`
            INSERT INTO notifications (user_id, title, message, type)
            VALUES (?, 'Đã ghi nhận kiểm tra đối soát Phiếu mượn', ?, 'info')
        `, [
            pass.user_id,
            `Phiếu mượn sách (${pass.pass_code}) của bạn đã được nhân viên thư viện kiểm tra đối soát hợp lệ.`
        ]);

        res.status(200).json({
            success: true,
            message: `Đã ghi nhận kiểm tra đối soát Phiếu mượn (${pass.pass_code}) cho độc giả ${pass.reader_name} thành công!`
        });
    } catch (error) {
        console.error('Lỗi khi xác nhận đối soát Phiếu mượn:', error);
        res.status(500).json({ message: 'Lỗi server khi xác nhận đối soát Phiếu mượn' });
    }
};

// =========================================================================
// 3. NGHIỆP VỤ PHIẾU TRẢ SÁCH ĐIỆN TỬ (ELECTRONIC RETURN SLIPS)
// =========================================================================

// GET /api/borrow/return-slips/my-history
exports.getMyReturnSlipsHistory = async (req, res) => {
    const userId = req.user.id;
    try {
        await ensureReturnSlipsSchema();
        const [rows] = await db.execute(`
            SELECT rs.*, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.status as reader_status,
                   p.full_name as librarian_name
            FROM return_slips rs
            JOIN users u ON rs.user_id = u.id
            LEFT JOIN users p ON rs.processed_by = p.id
            WHERE rs.user_id = ?
            ORDER BY rs.returned_at DESC, rs.id DESC
            LIMIT 50
        `, [userId]);
        res.status(200).json(rows.map(normalizeReturnSlipRow));
    } catch (error) {
        console.error('Lỗi khi lấy lịch sử Phiếu trả sách:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy lịch sử Phiếu trả sách' });
    }
};

// GET /api/borrow/return-slips/list
exports.getReturnSlipsList = async (req, res) => {
    const { userId, cardNumber } = req.query;
    try {
        await ensureReturnSlipsSchema();
        let query = `
            SELECT rs.*, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.status as reader_status,
                   p.full_name as librarian_name
            FROM return_slips rs
            JOIN users u ON rs.user_id = u.id
            LEFT JOIN users p ON rs.processed_by = p.id
        `;
        const params = [];
        if (userId) {
            query += ' WHERE rs.user_id = ?';
            params.push(userId);
        } else if (cardNumber) {
            query += ' WHERE u.card_number = ?';
            params.push(cardNumber);
        }
        query += ' ORDER BY rs.returned_at DESC, rs.id DESC LIMIT 100';

        const [rows] = await db.execute(query, params);
        res.status(200).json(rows.map(normalizeReturnSlipRow));
    } catch (error) {
        console.error('Lỗi khi lấy danh sách Phiếu trả sách:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy danh sách Phiếu trả sách' });
    }
};

// GET /api/borrow/return-slips/:code
exports.getReturnSlipByCode = async (req, res) => {
    const rawCode = (req.params.code || '').toString().trim();
    if (!rawCode) {
        return res.status(400).json({ message: 'Vui lòng cung cấp mã Phiếu trả' });
    }
    try {
        await ensureReturnSlipsSchema();
        const isNumeric = /^\d+$/.test(rawCode);
        const [rows] = await db.execute(`
            SELECT rs.*, u.full_name as reader_name, u.card_number, u.phone as reader_phone, u.status as reader_status,
                   p.full_name as librarian_name
            FROM return_slips rs
            JOIN users u ON rs.user_id = u.id
            LEFT JOIN users p ON rs.processed_by = p.id
            WHERE rs.return_code = ? ${isNumeric ? 'OR rs.id = ?' : ''}
            LIMIT 1
        `, isNumeric ? [rawCode, parseInt(rawCode, 10)] : [rawCode]);

        if (rows.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy Phiếu trả sách điện tử' });
        }
        const slip = normalizeReturnSlipRow(rows[0]);
        if (req.user.role === 'reader' && Number(slip.user_id) !== Number(req.user.id)) {
            return res.status(403).json({ message: 'Bạn chỉ được phép xem Phiếu trả sách của chính mình' });
        }
        res.status(200).json(slip);
    } catch (error) {
        console.error('Lỗi khi tra cứu Phiếu trả sách:', error);
        res.status(500).json({ message: 'Lỗi server khi tra cứu Phiếu trả sách' });
    }
};

exports.cleanupAllExpiredHolds = cleanupAllExpiredHolds;


