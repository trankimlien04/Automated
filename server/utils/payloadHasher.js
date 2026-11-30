const crypto = require('crypto');

/**
 * Tiện ích Chuẩn hóa Payload Nghiệp vụ và Sinh Mã Băm Idempotency (SHA-256)
 * Giúp phát hiện chính xác:
 * - Gửi lại cùng event_id và cùng dữ liệu -> 200 OK Replay
 * - Gửi lại cùng event_id nhưng sai khác dữ liệu sự kiện -> 409 Conflict
 */

/**
 * Chuẩn hóa payload nghiệp vụ thành cấu trúc JSON với các khóa sắp xếp theo thứ tự bảng chữ cái
 * @param {object} payload - Dữ liệu sự kiện gửi lên từ client
 * @returns {string} Chuỗi JSON canonicalized
 */
function canonicalizeBusinessPayload(payload = {}) {
    const canonicalObj = {
        audit_session_id: payload.audit_session_id !== undefined && payload.audit_session_id !== null && payload.audit_session_id !== ''
            ? Number(payload.audit_session_id)
            : null,
        book_copy_id: Number(payload.book_copy_id || 0),
        borrow_record_id: Number(payload.borrow_record_id || 0),
        incident_type: payload.incident_type ? String(payload.incident_type).trim().toLowerCase() : '',
        initial_notes: payload.initial_notes !== undefined && payload.initial_notes !== null && String(payload.initial_notes).trim() !== ''
            ? String(payload.initial_notes).trim()
            : null,
        reported_condition: payload.reported_condition !== undefined && payload.reported_condition !== null && String(payload.reported_condition).trim() !== ''
            ? String(payload.reported_condition).trim()
            : null
    };

    const sortedKeys = Object.keys(canonicalObj).sort();
    return JSON.stringify(canonicalObj, sortedKeys);
}

/**
 * Tính toán mã băm SHA-256 (64 ký tự hex viết thường) từ payload nghiệp vụ đã chuẩn hóa
 * @param {object} payload - Dữ liệu sự kiện
 * @returns {string} Mã băm 64 ký tự hex
 */
function computeBusinessPayloadHash(payload) {
    const canonicalJson = canonicalizeBusinessPayload(payload);
    return crypto.createHash('sha256').update(canonicalJson).digest('hex');
}

/**
 * Kiểm tra xem payload mới có khớp với mã băm đã lưu trước đó không
 * @param {string} existingHash - Mã băm đã lưu trong CSDL
 * @param {object} newPayload - Dữ liệu sự kiện mới
 * @returns {boolean} True nếu hoàn toàn trùng khớp
 */
function validatePayloadMatch(existingHash, newPayload) {
    if (!existingHash) return false;
    const newHash = computeBusinessPayloadHash(newPayload);
    return existingHash.toLowerCase() === newHash.toLowerCase();
}

module.exports = {
    canonicalizeBusinessPayload,
    computeBusinessPayloadHash,
    validatePayloadMatch
};

