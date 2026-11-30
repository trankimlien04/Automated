/**
 * Động cơ Tính toán SLA Đa ca làm việc & Thời gian Vật lý Hiệu dụng (SLA Calculator)
 * Hỗ trợ:
 * - Múi giờ IANA chuẩn (mặc định Asia/Ho_Chi_Minh).
 * - Nhiều ca làm việc trong ngày (ví dụ 08:00-12:00 và 13:30-17:30).
 * - Ca làm việc xuyên đêm qua nửa đêm (ví dụ 20:00-02:00 sáng hôm sau).
 * - Nghỉ trưa, ngày nghỉ cuối tuần và ngày lễ tùy biến.
 * - Tính toán chính xác theo phút làm việc hiệu dụng (working minutes).
 * - Tính toán xuôi (deadline từ working minutes) và tính toán ngược (working minutes giữa 2 mốc thời gian).
 */

/**
 * Trích xuất các thành phần ngày giờ địa phương theo múi giờ
 * @param {Date} date - Mốc thời gian UTC
 * @param {string} timeZone - IANA Timezone
 * @returns {object}
 */
function getZonedParts(date, timeZone = 'Asia/Ho_Chi_Minh') {
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        weekday: 'short'
    });
    const parts = {};
    formatter.formatToParts(date).forEach(p => { parts[p.type] = p.value; });

    const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    let hour = parseInt(parts.hour, 10);
    if (hour === 24) hour = 0;
    const minute = parseInt(parts.minute, 10);
    const second = parseInt(parts.second, 10);

    return {
        year: parseInt(parts.year, 10),
        month: parts.month,
        day: parts.day,
        isoDate: `${parts.year}-${parts.month}-${parts.day}`,
        dayOfWeek: dayMap[parts.weekday],
        secondOfDay: hour * 3600 + minute * 60 + second,
        hour,
        minute,
        second
    };
}

/**
 * Tìm mốc thời gian UTC cho một thời điểm địa phương (isoDate + hour:minute:second)
 * @param {string} isoDate - YYYY-MM-DD
 * @param {number} hour
 * @param {number} minute
 * @param {number} second
 * @param {number} millisecond
 * @param {string} timeZone
 * @returns {Date}
 */
function getUtcDateForLocalTime(isoDate, hour, minute, second = 0, millisecond = 0, timeZone = 'Asia/Ho_Chi_Minh') {
    const [y, m, d] = isoDate.split('-').map(Number);
    const targetSec = hour * 3600 + minute * 60 + second;

    const baseUtc = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
    // Quét cửa sổ tìm kiếm quanh ngày đó (từ -15h đến +39h)
    const searchStart = baseUtc - 15 * 3600 * 1000;
    const searchEnd = baseUtc + 39 * 3600 * 1000;

    let bestCandidate = null;

    for (let t = searchStart; t <= searchEnd; t += 1800 * 1000) {
        const z = getZonedParts(new Date(t), timeZone);
        if (z.isoDate === isoDate) {
            const diffSec = z.secondOfDay - targetSec;
            const candidateUtc = t - diffSec * 1000;
            const checkZoned = getZonedParts(new Date(candidateUtc), timeZone);

            if (
                checkZoned.isoDate === isoDate &&
                checkZoned.hour === hour &&
                checkZoned.minute === minute &&
                checkZoned.second === second
            ) {
                bestCandidate = candidateUtc;
                break;
            }
        }
    }

    if (bestCandidate !== null) {
        return new Date(bestCandidate + millisecond);
    }

    // Fallback nếu có bước nhảy hoặc khoảng cách
    return new Date(Date.UTC(y, m - 1, d, hour, minute, second, millisecond) - 7 * 3600 * 1000);
}

/**
 * Chuẩn hóa và phân tách các ca làm việc trong ngày (Hỗ trợ ca xuyên đêm qua nửa đêm)
 * @param {Array<{start: string, end: string}>} rawShifts
 * @returns {Array<object>}
 */
function normalizeShifts(rawShifts = []) {
    const parsed = [];
    const shiftTimeRegex = /^([01]\d|2[0-3]):([0-5]\d)(:([0-5]\d))?$/;

    for (const s of rawShifts) {
        if (!shiftTimeRegex.test(s.start) || !shiftTimeRegex.test(s.end)) {
            throw new Error(`Định dạng giờ ca không hợp lệ: ${s.start} - ${s.end}`);
        }
        const [sh, sm, ss = 0] = s.start.split(':').map(Number);
        const [eh, em, es = 0] = s.end.split(':').map(Number);
        const startSec = sh * 3600 + sm * 60 + ss;
        const endSec = eh * 3600 + em * 60 + es;

        if (startSec < endSec) {
            // Ca ban ngày tiêu chuẩn trong cùng ngày
            parsed.push({
                startH: sh, startM: sm, startS: ss,
                endH: eh, endM: em, endS: es,
                startSec, endSec,
                isOvernight: false,
                name: `${s.start}-${s.end}`
            });
        } else {
            // Ca xuyên đêm qua nửa đêm (Overnight): Ví dụ 20:00 -> 02:00
            // Chia thành: Part 1: startSec -> 86400 (hôm nay), Part 2: 0 -> endSec (sáng hôm sau)
            parsed.push({
                startH: sh, startM: sm, startS: ss,
                endH: 24, endM: 0, endS: 0,
                startSec, endSec: 86400,
                isOvernight: true,
                overnightPart: 1,
                nextDayEndH: eh, nextDayEndM: em, nextDayEndS: es, nextDayEndSec: endSec,
                name: `${s.start}-24:00`
            });
            parsed.push({
                startH: 0, startM: 0, startS: 0,
                endH: eh, endM: em, endS: es,
                startSec: 0, endSec,
                isOvernight: true,
                overnightPart: 2,
                name: `00:00-${s.end}`
            });
        }
    }

    return parsed.sort((a, b) => a.startSec - b.startSec);
}

/**
 * Tạo một snapshot cấu hình SLA mặc định chuẩn cho thư viện
 * @param {object} [customConfig={}]
 * @returns {object} Snapshot độc lập
 */
function createDefaultSlaSnapshot(customConfig = {}) {
    return {
        timeZone: customConfig.timeZone || 'Asia/Ho_Chi_Minh',
        totalWorkMinutes: Number(customConfig.totalWorkMinutes || 1440), // 24h hiệu dụng
        warningWorkMinutes: Number(customConfig.warningWorkMinutes || 720), // 12h cảnh báo
        workingDays: Array.isArray(customConfig.workingDays)
            ? [...customConfig.workingDays]
            : [1, 2, 3, 4, 5, 6], // Thứ 2 đến Thứ 7
        shifts: Array.isArray(customConfig.shifts) && customConfig.shifts.length > 0
            ? JSON.parse(JSON.stringify(customConfig.shifts))
            : [
                { start: '08:00', end: '12:00' },
                { start: '13:30', end: '17:30' }
            ],
        holidays: Array.isArray(customConfig.holidays)
            ? [...customConfig.holidays]
            : ['2026-01-01', '2026-04-30', '2026-05-01', '2026-09-02']
    };
}

/**
 * Lấy danh sách các khoảng làm việc hiệu dụng (UTC intervals) trong một ngày địa phương cụ thể
 * @param {string} isoDate - YYYY-MM-DD
 * @param {object} snapshot - Cấu hình SLA
 * @returns {Array<{startUtc: Date, endUtc: Date, durationMs: number, name: string}>}
 */
function getWorkingIntervalsForDay(isoDate, snapshot) {
    const timeZone = snapshot.timeZone || 'Asia/Ho_Chi_Minh';
    const holidays = new Set(snapshot.holidays || []);
    const workingDays = new Set(snapshot.workingDays || [1, 2, 3, 4, 5, 6]);

    if (holidays.has(isoDate)) {
        return [];
    }

    const testMidnightUtc = getUtcDateForLocalTime(isoDate, 12, 0, 0, 0, timeZone);
    const dayOfWeek = getZonedParts(testMidnightUtc, timeZone).dayOfWeek;

    if (!workingDays.has(dayOfWeek)) {
        return [];
    }

    const shifts = normalizeShifts(snapshot.shifts || []);
    const intervals = [];

    for (const shift of shifts) {
        let startUtc, endUtc;
        if (shift.endH === 24) {
            startUtc = getUtcDateForLocalTime(isoDate, shift.startH, shift.startM, shift.startS, 0, timeZone);
            // 24:00 chính là 00:00 ngày tiếp theo
            const [y, m, d] = isoDate.split('-').map(Number);
            const nextDayDate = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
            const nextIso = getZonedParts(nextDayDate, timeZone).isoDate;
            endUtc = getUtcDateForLocalTime(nextIso, 0, 0, 0, 0, timeZone);
        } else {
            startUtc = getUtcDateForLocalTime(isoDate, shift.startH, shift.startM, shift.startS, 0, timeZone);
            endUtc = getUtcDateForLocalTime(isoDate, shift.endH, shift.endM, shift.endS, 0, timeZone);
        }

        const durationMs = endUtc.getTime() - startUtc.getTime();
        if (durationMs > 0) {
            intervals.push({
                startUtc,
                endUtc,
                durationMs,
                name: shift.name
            });
        }
    }

    return intervals;
}

/**
 * Tính toán mốc hạn chót (Deadline) chính xác theo số phút làm việc hiệu dụng
 * @param {Date|string|number} startTime - Mốc thời gian bắt đầu (UTC)
 * @param {number} targetWorkingMinutes - Số phút làm việc cần tích lũy
 * @param {object} snapshot - Bản snapshot cấu hình SLA
 * @returns {Date} Mốc thời gian Deadline (UTC)
 */
function calculateDeadlineFromWorkingMinutes(startTime, targetWorkingMinutes, snapshot) {
    const start = new Date(startTime);
    if (isNaN(start.getTime())) {
        throw new TypeError('Mốc thời gian startTime không hợp lệ');
    }

    let remainingMs = Math.round(Number(targetWorkingMinutes) * 60 * 1000);
    if (remainingMs <= 0) {
        return start;
    }

    const timeZone = snapshot.timeZone || 'Asia/Ho_Chi_Minh';
    let currentUtcMs = start.getTime();
    let daysScanned = 0;
    const MAX_DAYS = 365;

    while (remainingMs > 0 && daysScanned < MAX_DAYS) {
        const zoned = getZonedParts(new Date(currentUtcMs), timeZone);
        const intervals = getWorkingIntervalsForDay(zoned.isoDate, snapshot);

        for (const interval of intervals) {
            const shiftStartMs = interval.startUtc.getTime();
            const shiftEndMs = interval.endUtc.getTime();

            if (currentUtcMs >= shiftEndMs) {
                continue; // Đã qua ca này
            }

            const effectiveStartMs = Math.max(currentUtcMs, shiftStartMs);
            const availableMs = shiftEndMs - effectiveStartMs;

            if (remainingMs <= availableMs) {
                return new Date(effectiveStartMs + remainingMs);
            } else {
                remainingMs -= availableMs;
                currentUtcMs = shiftEndMs;
            }
        }

        daysScanned++;
        // Tiến tới 00:00 ngày tiếp theo
        const [y, m, d] = zoned.isoDate.split('-').map(Number);
        const nextDayMid = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
        const nextZoned = getZonedParts(nextDayMid, timeZone);
        const nextMidnight = getUtcDateForLocalTime(nextZoned.isoDate, 0, 0, 0, 0, timeZone);
        currentUtcMs = Math.max(currentUtcMs, nextMidnight.getTime());
    }

    throw new Error('Không thể tìm thấy deadline SLA: Lịch thư viện không đủ thời gian làm việc trong 365 ngày!');
}

/**
 * Tính số phút làm việc hiệu dụng thực tế đã trôi qua giữa 2 mốc thời gian
 * @param {Date|string|number} startTime - Mốc bắt đầu
 * @param {Date|string|number} endTime - Mốc kết thúc
 * @param {object} snapshot - Cấu hình SLA snapshot
 * @returns {number} Số phút làm việc hiệu dụng (làm tròn nguyên)
 */
function getEffectiveWorkingMinutes(startTime, endTime, snapshot) {
    const start = new Date(startTime);
    const end = new Date(endTime);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        throw new TypeError('Thời gian startTime hoặc endTime không hợp lệ');
    }

    if (end.getTime() <= start.getTime()) {
        return 0;
    }

    const timeZone = snapshot.timeZone || 'Asia/Ho_Chi_Minh';
    let accumulatedMs = 0;
    let currentUtcMs = start.getTime();
    const endUtcMs = end.getTime();
    let daysScanned = 0;
    const MAX_DAYS = 365;

    while (currentUtcMs < endUtcMs && daysScanned < MAX_DAYS) {
        const zoned = getZonedParts(new Date(currentUtcMs), timeZone);
        const intervals = getWorkingIntervalsForDay(zoned.isoDate, snapshot);

        for (const interval of intervals) {
            const shiftStartMs = interval.startUtc.getTime();
            const shiftEndMs = interval.endUtc.getTime();

            if (currentUtcMs >= shiftEndMs) {
                continue;
            }

            const effectiveStartMs = Math.max(currentUtcMs, shiftStartMs);
            const effectiveEndMs = Math.min(endUtcMs, shiftEndMs);

            if (effectiveEndMs > effectiveStartMs) {
                accumulatedMs += (effectiveEndMs - effectiveStartMs);
            }
        }

        daysScanned++;
        const [y, m, d] = zoned.isoDate.split('-').map(Number);
        const nextDayMid = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
        const nextZoned = getZonedParts(nextDayMid, timeZone);
        const nextMidnight = getUtcDateForLocalTime(nextZoned.isoDate, 0, 0, 0, 0, timeZone);
        currentUtcMs = Math.max(currentUtcMs, nextMidnight.getTime());
    }

    return Math.floor(accumulatedMs / (60 * 1000));
}

module.exports = {
    getZonedParts,
    getUtcDateForLocalTime,
    normalizeShifts,
    createDefaultSlaSnapshot,
    getWorkingIntervalsForDay,
    calculateDeadlineFromWorkingMinutes,
    getEffectiveWorkingMinutes
};

