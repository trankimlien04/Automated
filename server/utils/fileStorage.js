const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE_UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
const ALLOWED_SUBFOLDERS = new Set(['covers', 'proofs', 'avatars', 'general']);
const ALLOWED_MIME_TO_EXT = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif'
};
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB

function createValidationError(message) {
    const err = new Error(message);
    err.statusCode = 400;
    return err;
}

/**
 * Detect actual image type from magic bytes (binary signature).
 * Returns 'jpg' | 'png' | 'webp' | 'gif' | null.
 */
function detectImageExtFromMagicBytes(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
        return null;
    }
    // JPEG: FF D8 FF
    if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
        return 'jpg';
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
        buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A
    ) {
        return 'png';
    }
    // GIF: GIF87a or GIF89a
    if (
        buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38 &&
        (buffer[4] === 0x37 || buffer[4] === 0x39) && buffer[5] === 0x61
    ) {
        return 'gif';
    }
    // WEBP: RIFF....WEBP
    if (
        buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
        buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
    ) {
        return 'webp';
    }
    return null;
}

/**
 * Ensures target directory exists under uploads
 */
function ensureDirExists(targetDir) {
    if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
    }
}

/**
 * Parses and saves a base64 data URI image to disk, returning its relative URL path.
 * Strict security checks:
 * - Allowlisted MIME types only: jpeg/jpg, png, webp, gif (blocks svg, html, etc.)
 * - Magic bytes verification matching declared MIME type
 * - Max decoded image size: 5MB
 * - Safe URL validation for non-data-URI values (only http://, https://, /uploads/ without traversal)
 *
 * @param {string} payload - Base64 data URI string or existing safe URL
 * @param {string} subfolder - Target subfolder inside uploads ('covers', 'proofs', 'avatars', 'general')
 * @param {string} prefix - Filename prefix (e.g. 'cover', 'proof', 'avatar')
 * @returns {Promise<string|null>} Relative path '/uploads/<subfolder>/<filename>' or validated URL
 */
async function saveBase64ToDisk(payload, subfolder = 'general', prefix = 'file') {
    if (!payload || typeof payload !== 'string') {
        return null;
    }

    const trimmed = payload.trim();
    if (!trimmed) {
        return null;
    }

    // Nếu không phải Data URI: chỉ chấp nhận đường dẫn nội bộ /uploads/ an toàn hoặc link http(s)
    if (!trimmed.toLowerCase().startsWith('data:')) {
        if (trimmed.startsWith('/uploads/') && !trimmed.includes('..') && !trimmed.includes('\\')) {
            return trimmed;
        }
        if (/^https?:\/\//i.test(trimmed)) {
            return trimmed;
        }
        throw createValidationError('Đường dẫn hình ảnh không hợp lệ (chỉ chấp nhận URL http/https, /uploads/ hoặc ảnh Base64 hợp lệ)');
    }

    const match = trimmed.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) {
        throw createValidationError('Định dạng ảnh Base64 không hợp lệ');
    }

    const mime = match[1].toLowerCase();
    const declaredExt = ALLOWED_MIME_TO_EXT[mime];
    if (!declaredExt) {
        throw createValidationError(`Định dạng ảnh "${mime}" không được phép. Chỉ chấp nhận PNG, JPG/JPEG, WEBP hoặc GIF!`);
    }

    const base64Data = match[2].replace(/\s+/g, '');
    const buffer = Buffer.from(base64Data, 'base64');

    if (buffer.length === 0) {
        throw createValidationError('Dữ liệu hình ảnh rỗng');
    }
    if (buffer.length > MAX_IMAGE_BYTES) {
        throw createValidationError('Kích thước hình ảnh vượt quá giới hạn tối đa 5MB');
    }

    const detectedExt = detectImageExtFromMagicBytes(buffer);
    if (!detectedExt || detectedExt !== declaredExt) {
        throw createValidationError('Nội dung tệp tin không khớp với định dạng ảnh hợp lệ (Magic bytes mismatch)');
    }

    const safeSubfolder = ALLOWED_SUBFOLDERS.has(subfolder) ? subfolder : 'general';
    const targetFolder = path.join(BASE_UPLOAD_DIR, safeSubfolder);
    ensureDirExists(targetFolder);

    const safePrefix = String(prefix || 'file').replace(/[^a-zA-Z0-9_-]/g, '') || 'file';
    const filename = `${safePrefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${detectedExt}`;
    const filePath = path.join(targetFolder, filename);

    await fs.promises.writeFile(filePath, buffer);
    return `/uploads/${safeSubfolder}/${filename}`;
}

/**
 * Safely removes a file from disk if it points to a local upload path.
 *
 * @param {string} relativePath - Path such as '/uploads/proofs/file_123.jpg'
 * @returns {Promise<boolean>}
 */
async function deleteDiskFile(relativePath) {
    if (!relativePath || typeof relativePath !== 'string' || !relativePath.startsWith('/uploads/')) {
        return false;
    }

    try {
        const cleanPath = relativePath.replace(/^\/uploads\//, '');
        const targetPath = path.resolve(BASE_UPLOAD_DIR, cleanPath);

        // Kiểm tra bảo mật: đảm bảo đường dẫn tệp nằm gọn trong thư mục uploads (chống truy cập trái phép thư mục cha)
        if (!targetPath.startsWith(path.resolve(BASE_UPLOAD_DIR))) {
            return false;
        }

        if (fs.existsSync(targetPath)) {
            await fs.promises.unlink(targetPath);
            return true;
        }
    } catch (err) {
        // Bỏ qua lỗi nhẹ nếu tệp không tồn tại khi xóa
    }
    return false;
}

module.exports = {
    BASE_UPLOAD_DIR,
    saveBase64ToDisk,
    deleteDiskFile
};

