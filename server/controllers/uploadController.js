const { saveBase64ToDisk } = require('../utils/fileStorage');

const SUBFOLDER_ROLE_POLICY = {
    covers: ['admin', 'librarian'],
    proofs: ['reader', 'librarian', 'admin'],
    avatars: ['reader', 'librarian', 'admin', 'owner'],
    general: ['admin', 'librarian']
};

/**
 * POST /api/upload
 * Accepts { image: "data:image/png;base64,...", subfolder: "covers"|"proofs"|"avatars"|"general" }
 * Returns { url: "/uploads/<subfolder>/<filename>" }
 */
exports.uploadImage = async (req, res) => {
    try {
        const { image, subfolder = 'general', prefix = 'media' } = req.body;
        if (!image || typeof image !== 'string' || !image.trim().toLowerCase().startsWith('data:image/')) {
            return res.status(400).json({ message: 'Vui lòng cung cấp dữ liệu hình ảnh hợp lệ (base64 data:image/... URI)' });
        }

        const safeSubfolder = Object.prototype.hasOwnProperty.call(SUBFOLDER_ROLE_POLICY, subfolder)
            ? subfolder
            : 'general';

        const callerRole = String(req.user?.role || '').toLowerCase();
        const allowedRoles = SUBFOLDER_ROLE_POLICY[safeSubfolder];
        if (!allowedRoles.includes(callerRole)) {
            return res.status(403).json({
                message: `Vai trò "${callerRole || 'unknown'}" không có quyền tải tệp tin lên thư mục "${safeSubfolder}"`
            });
        }

        const fileUrl = await saveBase64ToDisk(image, safeSubfolder, prefix);

        if (!fileUrl) {
            return res.status(400).json({ message: 'Không thể xử lý hình ảnh tải lên' });
        }

        return res.status(200).json({
            status: 'success',
            url: fileUrl,
            message: 'Tải tệp tin lên hệ thống thành công'
        });
    } catch (err) {
        const status = err.statusCode || 500;
        if (status >= 500) {
            console.error('Error in uploadImage:', err);
        }
        return res.status(status).json({
            message: status < 500 ? err.message : 'Lỗi máy chủ khi lưu tệp tin',
            error: status >= 500 ? err.message : undefined
        });
    }
};

