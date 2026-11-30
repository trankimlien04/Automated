const db = require('../config/db');

/**
 * Service cấp số thứ tự biên bản bàn giao nguyên tử theo Năm (Handover Sequence Service)
 * Đảm bảo:
 * - Mã biên bản chuẩn: BB-DEN-YYYY-XXXX
 * - Năm được tính theo múi giờ Thư viện (Asia/Ho_Chi_Minh).
 * - Cấp số tuần tự nguyên tử bằng LAST_INSERT_ID, an toàn tuyệt đối khi nhiều thủ thư thao tác đồng thời.
 * - Hoạt động trên cùng một kết nối MySQL trong transaction.
 */
class HandoverSequenceService {
    /**
     * Lấy năm hiện tại theo múi giờ thư viện (Asia/Ho_Chi_Minh)
     * @param {string} [timeZone='Asia/Ho_Chi_Minh']
     * @param {Date} [referenceDate=new Date()]
     * @returns {number}
     */
    static getLibraryYear(timeZone = 'Asia/Ho_Chi_Minh', referenceDate = new Date()) {
        try {
            const formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' });
            return parseInt(formatter.format(referenceDate), 10);
        } catch (e) {
            return referenceDate.getFullYear();
        }
    }

    /**
     * Sinh mã biên bản bàn giao tiếp theo dạng BB-DEN-YYYY-XXXX trên một kết nối DB
     * @param {object} connection - Bắt buộc là MySQL Connection (để bảo toàn LAST_INSERT_ID)
     * @param {string} [timeZone='Asia/Ho_Chi_Minh']
     * @returns {Promise<{protocolCode: string, prefixYear: number, sequenceNum: number}>}
     */
    static async generateNextProtocolCode(connection, timeZone = 'Asia/Ho_Chi_Minh') {
        if (!connection || typeof connection.execute !== 'function') {
            throw new Error('HandoverSequenceService requires an active MySQL connection to guarantee atomic sequence allocation.');
        }

        const prefixYear = this.getLibraryYear(timeZone);

        // Cấp phát số nguyên tử bằng LAST_INSERT_ID trong bảng handover_sequences
        await connection.execute(
            `INSERT INTO handover_sequences (prefix_year, current_seq)
             VALUES (?, LAST_INSERT_ID(1))
             ON DUPLICATE KEY UPDATE current_seq = LAST_INSERT_ID(current_seq + 1)`,
            [prefixYear]
        );

        const [res] = await connection.execute('SELECT LAST_INSERT_ID() AS seq');
        const sequenceNum = Number(res[0]?.seq || 1);
        const protocolCode = `BB-DEN-${prefixYear}-${String(sequenceNum).padStart(4, '0')}`;

        return {
            protocolCode,
            prefixYear,
            sequenceNum
        };
    }
}

module.exports = HandoverSequenceService;

