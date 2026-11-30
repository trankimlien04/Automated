const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { checkProfanity } = require('../utils/contentFilter');
const { getJwtSecret } = require('../middlewares/authMiddleware');
const collaborativeEngine = require('../services/collaborativeEngine');

exports.getReviewsByBook = async (req, res) => {
    try {
        const [reviews] = await db.execute(`
            SELECT r.*, u.full_name as user_name, u.avatar_url, COALESCE(r.is_verified_reader, 0) as is_verified_reader
            FROM reviews r
            JOIN users u ON r.user_id = u.id
            WHERE r.book_id = ?
            ORDER BY r.is_verified_reader DESC, r.created_at DESC
        `, [req.params.bookId]);

        const [avgResult] = await db.execute(
            'SELECT AVG(rating) as avg, COUNT(*) as count FROM reviews WHERE book_id = ?', 
            [req.params.bookId]
        );
        const avg = avgResult[0]?.avg ? parseFloat(avgResult[0].avg).toFixed(1) : 0;
        const total = avgResult[0]?.count || 0;

        // Xác định quyền đánh giá của người dùng hiện tại (bắt buộc là reader đã từng mượn sách)
        let hasBorrowed = false;
        let canReview = false;
        try {
            const authHeader = req.headers['authorization'];
            const token = authHeader && authHeader.split(' ')[1];
            if (token) {
                const decoded = jwt.verify(token, getJwtSecret());
                if (decoded?.id && decoded?.role === 'reader') {
                    const [borrowHistory] = await db.execute(`
                        SELECT br.id FROM borrow_records br
                        JOIN book_copies bc ON br.book_copy_id = bc.id
                        WHERE br.user_id = ? AND bc.book_id = ?
                        LIMIT 1
                    `, [decoded.id, req.params.bookId]);
                    hasBorrowed = borrowHistory.length > 0;
                    canReview = hasBorrowed;
                }
            }
        } catch {
            // Bỏ qua nếu không có hoặc token không hợp lệ trên route public
        }

        res.status(200).json({
            reviews,
            avg_rating: avg,
            total_reviews: total,
            has_borrowed: hasBorrowed,
            can_review: canReview
        });
    } catch (error) {
        console.error('Lỗi khi lấy đánh giá:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy đánh giá' });
    }
};

exports.addReview = async (req, res) => {
    const userId = req.user?.id || req.body.user_id;
    const userRole = req.user?.role;
    const { book_id, rating, comment } = req.body;

    try {
        if (!userId || !book_id || !rating) {
            return res.status(400).json({ message: 'Vui lòng cung cấp số sao đánh giá hợp lệ' });
        }

        if (userRole && userRole !== 'reader') {
            return res.status(403).json({
                message: 'Chỉ tài khoản Độc giả đã từng mượn cuốn sách này mới có thể gửi đánh giá.'
            });
        }

        // Kiểm duyệt ngôn từ bình luận (Content Moderation)
        if (comment) {
            const modCheck = checkProfanity(comment);
            if (modCheck.hasProfanity) {
                return res.status(400).json({ message: modCheck.flaggedReason });
            }
        }

        const ratingNum = Math.min(5, Math.max(1, parseInt(rating)));

        // Bắt buộc độc giả phải có lịch sử mượn cuốn sách này (đang mượn hoặc đã trả) mới được đánh giá
        const [borrowHistory] = await db.execute(`
            SELECT br.id FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            WHERE br.user_id = ? AND bc.book_id = ?
            LIMIT 1
        `, [userId, book_id]);
        if (borrowHistory.length === 0) {
            return res.status(403).json({
                message: 'Bạn cần mượn cuốn sách này tại thư viện trước khi gửi đánh giá để đảm bảo tính khách quan.'
            });
        }
        const isVerifiedReader = 1;

        // Kiểm tra xem độc giả đã từng đánh giá sách này chưa -> nếu có thì cập nhật, nếu chưa thì thêm mới
        const [existing] = await db.execute(
            'SELECT id FROM reviews WHERE user_id = ? AND book_id = ?', 
            [userId, book_id]
        );

        let isUpdate = false;
        if (existing.length > 0) {
            isUpdate = true;
            await db.execute(
                'UPDATE reviews SET rating = ?, comment = ?, is_verified_reader = ?, created_at = NOW() WHERE id = ?',
                [ratingNum, comment ? comment.trim() : null, isVerifiedReader, existing[0].id]
            );
        } else {
            await db.execute(
                'INSERT INTO reviews (user_id, book_id, rating, comment, is_verified_reader) VALUES (?, ?, ?, ?, ?)',
                [userId, book_id, ratingNum, comment ? comment.trim() : null, isVerifiedReader]
            );
        }

        // Tự động tính lại điểm trung bình avg_rating của sách
        const [avgResult] = await db.execute(
            'SELECT AVG(rating) as avg, COUNT(*) as count FROM reviews WHERE book_id = ?', 
            [book_id]
        );
        const newAvg = avgResult[0]?.avg ? parseFloat(avgResult[0].avg).toFixed(2) : 0;
        await db.execute('UPDATE books SET avg_rating = ? WHERE id = ?', [newAvg, book_id]);
        collaborativeEngine.invalidateCache();

        res.status(200).json({ 
            message: isUpdate ? 'Cập nhật đánh giá sách thành công!' : 'Đã gửi đánh giá sách thành công!',
            avg_rating: parseFloat(newAvg).toFixed(1),
            total_reviews: avgResult[0]?.count || 1,
            is_verified_reader: isVerifiedReader
        });
    } catch (error) {
        console.error('Lỗi khi thêm/cập nhật đánh giá:', error);
        res.status(500).json({ message: 'Lỗi server khi xử lý đánh giá' });
    }
};

exports.deleteReview = async (req, res) => {
    const userId = req.user?.id;
    const userRole = req.user?.role;
    try {
        const [review] = await db.execute('SELECT * FROM reviews WHERE id = ?', [req.params.id]);
        if (review.length === 0) {
            return res.status(404).json({ message: 'Không tìm thấy đánh giá' });
        }

        // Chỉ tác giả bài đánh giá hoặc Thủ thư / Quản trị viên / Chủ thư viện mới có quyền xóa
        if (userId && review[0].user_id !== userId && !['admin', 'librarian', 'owner'].includes(userRole)) {
            return res.status(403).json({ message: 'Bạn không có quyền xóa đánh giá này' });
        }

        const book_id = review[0].book_id;
        await db.execute('DELETE FROM reviews WHERE id = ?', [req.params.id]);

        // Tính lại điểm trung bình
        const [avgResult] = await db.execute('SELECT AVG(rating) as avg, COUNT(*) as count FROM reviews WHERE book_id = ?', [book_id]);
        const newAvg = avgResult[0]?.avg ? parseFloat(avgResult[0].avg).toFixed(2) : 0;
        await db.execute('UPDATE books SET avg_rating = ? WHERE id = ?', [newAvg, book_id]);
        collaborativeEngine.invalidateCache();

        res.status(200).json({ 
            message: 'Đã xóa đánh giá thành công',
            avg_rating: parseFloat(newAvg).toFixed(1),
            total_reviews: avgResult[0]?.count || 0
        });
    } catch (error) {
        console.error('Lỗi khi xóa đánh giá:', error);
        res.status(500).json({ message: 'Lỗi server' });
    }
};
