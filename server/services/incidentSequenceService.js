const db = require('../config/db');

/**
 * Service cấp số thứ tự sự cố nguyên tử theo Năm (Incident Sequence Service)
 * Đảm bảo:
 * - Năm sinh mã được tính chuẩn xác theo múi giờ Thư viện (mặc định Asia/Ho_Chi_Minh).
 * - Hoàn toàn độc lập với múi giờ của máy chủ CSDL MySQL (loại trừ lỗi giao thừa).
 * - Cấp số tuần tự nguyên tử an toàn tuyệt đối khi nhiều luồng/kết nối đồng thời.
 */
class IncidentSequenceService {
    /**
     * Lấy năm hiện tại theo múi giờ thư viện đã cấu hình
     * @param {string} [timeZone='Asia/Ho_Chi_Minh']
     * @param {Date} [referenceDate=new Date()]
     * @returns {number} Năm theo lịch thư viện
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
     * Sinh mã sự cố tiếp theo dạng INC-YYYY-XXXX trên một kết nối DB
     * @param {object} connection - Bắt buộc là MySQL Connection (để bảo toàn LAST_INSERT_ID)
     * @param {string} [timeZone='Asia/Ho_Chi_Minh']
     * @returns {Promise<{incidentCode: string, prefixYear: number, sequenceNum: number}>}
     */
    static async generateNextIncidentCode(connection, timeZone = 'Asia/Ho_Chi_Minh') {
        if (!connection || typeof connection.execute !== 'function') {
            throw new Error('IncidentSequenceService requires an active MySQL connection to guarantee atomic sequence allocation.');
        }

        const prefixYear = this.getLibraryYear(timeZone);

        // Atomic allocation using LAST_INSERT_ID in InnoDB
        await connection.execute(
            `INSERT INTO incident_sequences (prefix_year, current_seq)
             VALUES (?, LAST_INSERT_ID(1))
             ON DUPLICATE KEY UPDATE current_seq = LAST_INSERT_ID(current_seq + 1)`,
            [prefixYear]
        );

        const [res] = await connection.execute('SELECT LAST_INSERT_ID() AS seq');
        const sequenceNum = Number(res[0]?.seq || 1);
        const incidentCode = `INC-${prefixYear}-${String(sequenceNum).padStart(4, '0')}`;

        return {
            incidentCode,
            prefixYear,
            sequenceNum
        };
    }
}

module.exports = IncidentSequenceService;

