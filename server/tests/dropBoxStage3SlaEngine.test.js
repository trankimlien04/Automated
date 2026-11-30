const test = require('node:test');
const assert = require('node:assert/strict');
const slaCalculator = require('../utils/slaCalculator');
const IncidentSlaService = require('../services/incidentSlaService');

test('Phân hệ Giai đoạn 3.2.2 - SLA Engine Đa ca, Snapshot, Pause/Resume & Cron Sweep', async (t) => {
    // Cấu hình snapshot chuẩn cho kiểm thử: Giờ hành chính VN (UTC+7)
    // Ca sáng: 08:00 - 12:00 (240 phút = 4h)
    // Nghỉ trưa: 12:00 - 13:30 (90 phút)
    // Ca chiều: 13:30 - 17:30 (240 phút = 4h)
    // Tổng 1 ngày làm việc: 8h = 480 phút
    const standardSnapshot = slaCalculator.createDefaultSlaSnapshot({
        timeZone: 'Asia/Ho_Chi_Minh',
        totalWorkMinutes: 1440, // 3 ngày làm việc (480 * 3)
        warningWorkMinutes: 720, // 1.5 ngày làm việc (12h hiệu dụng)
        workingDays: [1, 2, 3, 4, 5, 6], // T2 -> T7
        shifts: [
            { start: '08:00', end: '12:00' },
            { start: '13:30', end: '17:30' }
        ],
        holidays: ['2026-04-30', '2026-05-01']
    });

    await t.test('1. Tính SLA trong một ca làm việc duy nhất', () => {
        // Thứ 2, 2026-06-01: Bắt đầu lúc 09:00 sáng (giờ VN = 02:00 UTC)
        // Cần làm 120 phút (2 giờ) -> Dự kiến xong lúc 11:00 sáng cùng ngày (04:00 UTC)
        const startUtc = new Date('2026-06-01T02:00:00.000Z'); // 09:00 VN
        const deadline = slaCalculator.calculateDeadlineFromWorkingMinutes(startUtc, 120, standardSnapshot);

        const expectedUtc = new Date('2026-06-01T04:00:00.000Z'); // 11:00 VN
        assert.equal(deadline.toISOString(), expectedUtc.toISOString(), 'Deadline phải rơi đúng vào 11:00 sáng VN');

        const elapsed = slaCalculator.getEffectiveWorkingMinutes(startUtc, deadline, standardSnapshot);
        assert.equal(elapsed, 120, 'Số phút làm việc hiệu dụng tính ngược lại phải đúng 120 phút');
    });

    await t.test('2. Tính SLA qua nhiều ca làm việc trong ngày (Bỏ qua giờ nghỉ trưa)', () => {
        // Bắt đầu lúc 11:00 sáng VN (04:00 UTC). Cần 180 phút (3 giờ) làm việc.
        // Ca 1 (11:00 -> 12:00): Tiêu thụ 60 phút. Còn 120 phút.
        // Nghỉ trưa (12:00 -> 13:30): 0 phút làm việc.
        // Ca 2 (13:30 -> 15:30): Tiêu thụ 120 phút.
        // Dự kiến xong lúc 15:30 chiều VN (08:30 UTC)
        const startUtc = new Date('2026-06-01T04:00:00.000Z'); // 11:00 VN
        const deadline = slaCalculator.calculateDeadlineFromWorkingMinutes(startUtc, 180, standardSnapshot);

        const expectedUtc = new Date('2026-06-01T08:30:00.000Z'); // 15:30 VN
        assert.equal(deadline.toISOString(), expectedUtc.toISOString(), 'Deadline phải nhảy qua giờ nghỉ trưa và đến 15:30');

        const elapsed = slaCalculator.getEffectiveWorkingMinutes(startUtc, deadline, standardSnapshot);
        assert.equal(elapsed, 180, 'Số phút làm việc hiệu dụng phải đúng 180 phút');
    });

    await t.test('3. Tính SLA qua ngày nghỉ cuối tuần', () => {
        // Cấu hình chỉ làm từ Thứ 2 đến Thứ 5 [1, 2, 3, 4]. Thứ 6, Thứ 7, Chủ Nhật nghỉ.
        const weekdaySnapshot = slaCalculator.createDefaultSlaSnapshot({
            ...standardSnapshot,
            workingDays: [1, 2, 3, 4]
        });

        // Thứ 5 (2026-06-04) lúc 16:30 chiều VN (09:30 UTC). Ca chiều hết lúc 17:30 (còn 60 phút).
        // Cần tích lũy 120 phút làm việc.
        // Thứ 5: 16:30 -> 17:30 = 60 phút. Còn 60 phút.
        // T6, T7, CN nghỉ hoàn toàn.
        // Thứ 2 tuần sau (2026-06-08): 08:00 -> 09:00 = 60 phút.
        // Dự kiến xong lúc 09:00 sáng Thứ 2 (02:00 UTC ngày 08/06/2026).
        const startUtc = new Date('2026-06-04T09:30:00.000Z'); // Thứ 5 16:30 VN
        const deadline = slaCalculator.calculateDeadlineFromWorkingMinutes(startUtc, 120, weekdaySnapshot);

        const expectedUtc = new Date('2026-06-08T02:00:00.000Z'); // Thứ 2 tuần sau 09:00 VN
        assert.equal(deadline.toISOString(), expectedUtc.toISOString(), 'Deadline phải vượt qua ngày nghỉ cuối tuần chính xác');
    });

    await t.test('4. Tính SLA qua ngày nghỉ lễ (Holidays)', () => {
        // Ngày 2026-04-30 (Thứ 5) và 2026-05-01 (Thứ 6) là ngày lễ.
        // Bắt đầu lúc 16:30 ngày 2026-04-29 (Thứ 4). Ca chiều hết lúc 17:30 (tiêu thụ 60 phút).
        // Cần 120 phút làm việc.
        // Thứ 5 (30/04) nghỉ lễ.
        // Thứ 6 (01/05) nghỉ lễ.
        // Thứ 7 (02/05) là ngày làm việc: từ 08:00 -> 09:00 = 60 phút.
        // Dự kiến xong lúc 09:00 sáng Thứ 7 ngày 02/05/2026 (02:00 UTC).
        const startUtc = new Date('2026-04-29T09:30:00.000Z'); // Thứ 4 16:30 VN
        const deadline = slaCalculator.calculateDeadlineFromWorkingMinutes(startUtc, 120, standardSnapshot);

        const expectedUtc = new Date('2026-05-02T02:00:00.000Z'); // Thứ 7 09:00 VN
        assert.equal(deadline.toISOString(), expectedUtc.toISOString(), 'Deadline phải nhảy qua 2 ngày lễ 30/04 và 01/05');
    });

    await t.test('5. Ca làm việc qua nửa đêm (Overnight shift: 20:00 -> 02:00 sáng hôm sau)', () => {
        const overnightSnapshot = slaCalculator.createDefaultSlaSnapshot({
            timeZone: 'Asia/Ho_Chi_Minh',
            workingDays: [1, 2, 3, 4, 5, 6],
            shifts: [{ start: '20:00', end: '02:00' }], // Ca 6 tiếng xuyên đêm
            holidays: []
        });

        // Bắt đầu lúc 22:00 đêm VN (15:00 UTC ngày 2026-06-01). Cần 180 phút (3 giờ) làm việc.
        // 22:00 -> 24:00 (đêm hôm nay): 120 phút.
        // 00:00 -> 01:00 (sáng hôm sau 02/06): 60 phút.
        // Dự kiến xong lúc 01:00 sáng ngày 02/06/2026 (18:00 UTC ngày 01/06/2026).
        const startUtc = new Date('2026-06-01T15:00:00.000Z'); // 22:00 VN
        const deadline = slaCalculator.calculateDeadlineFromWorkingMinutes(startUtc, 180, overnightSnapshot);

        const expectedUtc = new Date('2026-06-01T18:00:00.000Z'); // 01:00 sáng VN ngày 02/06
        assert.equal(deadline.toISOString(), expectedUtc.toISOString(), 'Ca làm việc qua nửa đêm phải được chia tách và tính toán chính xác');
    });

    await t.test('6. Pause giữa ca làm việc (Lưu consumed và remaining working minutes)', async () => {
        // Giả lập incident: Bắt đầu lúc 08:00 sáng VN (01:00 UTC), đến 09:15 thì Pause (75 phút trôi qua)
        const startUtc = new Date('2026-06-01T01:00:00.000Z'); // 08:00 VN
        const pauseUtc = new Date('2026-06-01T02:15:00.000Z'); // 09:15 VN

        let updatedData = {};
        let logData = null;

        const mockConn = {
            execute: async (sql, params) => {
                if (sql.includes('SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE')) {
                    return [[{
                        id: 50,
                        status: 'investigating',
                        sla_consumed_work_minutes: 0,
                        sla_remaining_work_minutes: 1440,
                        sla_paused_at: null,
                        sla_pause_count: 0,
                        last_active_at: startUtc.toISOString(),
                        created_at: startUtc.toISOString(),
                        sla_config_snapshot: JSON.stringify(standardSnapshot)
                    }]];
                }
                if (sql.includes('UPDATE drop_box_incidents')) {
                    updatedData = {
                        status: 'awaiting_reader',
                        consumed: params[0],
                        remaining: params[1],
                        pausedAt: params[2],
                        pauseCount: params[3]
                    };
                    return [{ affectedRows: 1 }];
                }
                if (sql.includes('INSERT INTO incident_logs')) {
                    logData = { action: 'sla_paused', reason: params[1], metadata: JSON.parse(params[4]) };
                    return [{ insertId: 1 }];
                }
                return [{ affectedRows: 1 }];
            }
        };

        const result = await IncidentSlaService.pauseSla(50, pauseUtc, { type: 'user', id: 2 }, 'Chờ độc giả nộp giải trình', mockConn);

        assert.equal(result.success, true);
        assert.equal(result.elapsedMinutes, 75, 'Khoảng từ 08:00 đến 09:15 phải tính đúng 75 phút');
        assert.equal(result.consumedMinutes, 75);
        assert.equal(result.remainingMinutes, 1365);
        assert.equal(updatedData.remaining, 1365);
        assert.equal(logData.action, 'sla_paused');
    });

    await t.test('7. Resume sau nhiều ngày chờ độc giả (Bảo toàn 100% phút làm việc còn lại)', async () => {
        // Incident đã bị Pause khi còn lại 1.365 phút làm việc.
        // Độc giả phản hồi sau 4 ngày (Thứ 6, 2026-06-05 lúc 08:00 sáng VN = 01:00 UTC).
        // Khi Resume, deadline mới phải tính từ 08:00 Thứ 6 cho đúng 1.365 phút làm việc còn lại.
        const resumeUtc = new Date('2026-06-05T01:00:00.000Z'); // Thứ 6 08:00 VN

        let updatedData = {};
        const mockConn = {
            execute: async (sql, params) => {
                if (sql.includes('SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE')) {
                    return [[{
                        id: 50,
                        status: 'awaiting_reader',
                        sla_consumed_work_minutes: 75,
                        sla_remaining_work_minutes: 1365,
                        sla_paused_at: '2026-06-01T02:15:00.000Z',
                        sla_config_snapshot: JSON.stringify(standardSnapshot)
                    }]];
                }
                if (sql.includes('UPDATE drop_box_incidents')) {
                    updatedData = {
                        status: 'investigating',
                        lastActiveAt: params[0],
                        newDeadline: params[1],
                        newWarningAt: params[2]
                    };
                    return [{ affectedRows: 1 }];
                }
                if (sql.includes('INSERT INTO incident_logs')) {
                    return [{ insertId: 2 }];
                }
                return [{ affectedRows: 1 }];
            }
        };

        const result = await IncidentSlaService.resumeSla(50, resumeUtc, { type: 'user', id: 3 }, 'Độc giả đã gửi bản giải trình', mockConn);

        assert.equal(result.success, true);
        assert.equal(result.remainingMinutes, 1365);
        assert.equal(updatedData.status, 'investigating');

        // Kiểm tra thời lượng làm việc từ resumeUtc đến newDeadline phải chính xác bằng 1.365 phút
        const elapsed = slaCalculator.getEffectiveWorkingMinutes(resumeUtc, updatedData.newDeadline, standardSnapshot);
        assert.equal(elapsed, 1365, 'Hạn chót mới phải chứa chính xác số phút làm việc còn lại');
    });

    await t.test('8. Thay đổi lịch hiện tại nhưng snapshot cũ không thay đổi', () => {
        // Snapshot cũ tạo cho incident INC-2026-0001 (lịch 8h/ngày)
        const oldSnapshot = slaCalculator.createDefaultSlaSnapshot({
            totalWorkMinutes: 1440,
            shifts: [{ start: '08:00', end: '12:00' }, { start: '13:30', end: '17:30' }]
        });

        // Giám đốc thư viện sau đó đổi lịch hoạt động toàn trường sang chỉ làm buổi sáng (4h/ngày)
        const newSystemConfig = slaCalculator.createDefaultSlaSnapshot({
            totalWorkMinutes: 1440,
            shifts: [{ start: '08:00', end: '12:00' }]
        });

        const startUtc = new Date('2026-06-01T01:00:00.000Z');
        const deadlineOldSnapshot = slaCalculator.calculateDeadlineFromWorkingMinutes(startUtc, 1440, oldSnapshot);
        const deadlineNewConfig = slaCalculator.calculateDeadlineFromWorkingMinutes(startUtc, 1440, newSystemConfig);

        // Hồ sơ cũ theo snapshot cũ mất 3 ngày làm việc (xong ngày 03/06).
        // Nếu theo cấu hình mới mất 6 ngày làm việc (xong ngày 06/06).
        assert.notEqual(
            deadlineOldSnapshot.toISOString(),
            deadlineNewConfig.toISOString(),
            'Hai cấu hình khác nhau phải cho deadline khác nhau'
        );

        // Xác nhận hồ sơ cũ tính toán bằng oldSnapshot luôn ra ngày 03/06 bất chấp hệ thống thay đổi
        const expectedOldUtc = new Date('2026-06-03T10:30:00.000Z'); // 17:30 VN ngày 03/06
        assert.equal(deadlineOldSnapshot.toISOString(), expectedOldUtc.toISOString(), 'Snapshot cũ hoàn toàn bất biến');
    });

    await t.test('9. Cron sweep chạy lặp không tạo cảnh báo trùng (Idempotent Sentinel warning_sent_at)', async () => {
        let warningSentCount = 0;
        let warningSentAtDb = null;

        const mockConn = {
            execute: async (sql, params) => {
                if (/FROM drop_box_incidents\s+WHERE status = 'investigating'/i.test(sql)) {
                    return [[{
                        id: 99,
                        incident_code: 'INC-2026-0099',
                        sla_remaining_work_minutes: 600, // < 720 phút
                        sla_internal_warning_at: '2026-06-01T04:00:00.000Z',
                        sla_internal_deadline: '2026-06-02T04:00:00.000Z',
                        warning_sent_at: warningSentAtDb,
                        is_escalated: 0,
                        assigned_to: 5
                    }]];
                }
                if (/UPDATE drop_box_incidents\s+SET warning_sent_at = \?/i.test(sql)) {
                    if (warningSentAtDb === null) {
                        warningSentAtDb = params[0];
                        warningSentCount++;
                        return [{ affectedRows: 1 }];
                    } else {
                        return [{ affectedRows: 0 }]; // Không khớp WHERE warning_sent_at IS NULL
                    }
                }
                return [{ affectedRows: 1 }];
            }
        };

        const now = new Date('2026-06-01T05:00:00.000Z'); // Đã quá mốc cảnh báo

        // Lần chạy 1: Phải phát cảnh báo
        const run1 = await IncidentSlaService.runSlaSweep(now, mockConn);
        assert.equal(run1.warningsSent, 1, 'Lần chạy đầu tiên phải phát 1 cảnh báo');
        assert.equal(warningSentCount, 1);

        // Lần chạy 2 (Cron 5 phút sau): Đã có sentinel warning_sent_at -> KHÔNG GỬI TRÙNG
        const run2 = await IncidentSlaService.runSlaSweep(new Date(now.getTime() + 5 * 60000), mockConn);
        assert.equal(run2.warningsSent, 0, 'Lần chạy thứ 2 tuyệt đối không gửi lại cảnh báo');
        assert.equal(warningSentCount, 1, 'Tổng số lần phát thông báo cảnh báo phải giữ nguyên là 1');
    });

    await t.test('10. Cron và phản hồi độc giả xảy ra đồng thời (Pessimistic lock & Guard clause)', async () => {
        // Giả lập tình huống: Incident đang ở trạng thái investigating
        // Khi một worker cố gọi resumeSla lần thứ hai (sau khi đã resume rồi)
        const mockConn = {
            execute: async (sql) => {
                if (sql.includes('SELECT * FROM drop_box_incidents WHERE id = ? FOR UPDATE')) {
                    return [[{
                        id: 77,
                        status: 'investigating', // Đã được resume trước đó bởi worker khác
                        sla_paused_at: null,
                        sla_remaining_work_minutes: 500,
                        sla_config_snapshot: JSON.stringify(standardSnapshot)
                    }]];
                }
                return [{ affectedRows: 1 }];
            }
        };

        const resumeResult = await IncidentSlaService.resumeSla(77, new Date(), { type: 'user', id: 1 }, 'Test race', mockConn);
        assert.equal(resumeResult.success, false);
        assert.equal(resumeResult.reason, 'NOT_PAUSED', 'Worker thứ 2 bị chặn lại an toàn, không tính trừ thời gian hai lần');
    });

    await t.test('11. Khởi động lại cron không làm mất tiến độ SLA', async () => {
        // Dữ liệu SLA được bảo tồn hoàn toàn trên MySQL trong drop_box_incidents
        const incidentDbRow = {
            id: 88,
            incident_code: 'INC-2026-0088',
            sla_consumed_work_minutes: 750,
            sla_remaining_work_minutes: 690,
            last_active_at: '2026-06-01T04:00:00.000Z',
            sla_internal_warning_at: '2026-06-01T03:00:00.000Z',
            sla_internal_deadline: '2026-06-02T10:00:00.000Z',
            warning_sent_at: '2026-06-01T03:05:00.000Z', // Đã gửi trước khi cron tắt
            is_escalated: 0,
            assigned_to: 1
        };

        const mockConn = {
            execute: async () => [[incidentDbRow]]
        };

        // Sau khi hệ thống khởi động lại, cron sweep đọc lại dữ liệu:
        const sweepResult = await IncidentSlaService.runSlaSweep(new Date('2026-06-01T05:00:00.000Z'), mockConn);

        // Do warning_sent_at đã có và chưa tới deadline -> Không phát cảnh báo thừa, không leo thang sai
        assert.equal(sweepResult.scannedCount, 1);
        assert.equal(sweepResult.warningsSent, 0);
        assert.equal(sweepResult.escalatedCount, 0);
    });

    await t.test('12. Tính toán SLA tại thời điểm sát ranh giới ngày và năm', () => {
        // Mốc sát giao thừa: 2026-12-31 lúc 17:29:59 (giờ VN)
        // 1 giây sau là hết ca làm việc chiều
        const startUtc = new Date('2026-12-31T10:29:59.000Z'); // 17:29:59 VN
        const zoned = slaCalculator.getZonedParts(startUtc, 'Asia/Ho_Chi_Minh');

        assert.equal(zoned.year, 2026);
        assert.equal(zoned.month, '12');
        assert.equal(zoned.day, '31');
        assert.equal(zoned.hour, 17);
        assert.equal(zoned.minute, 29);
        assert.equal(zoned.second, 59);

        // Sau 1 giây chuyển sang 17:30 (hết ca)
        const afterOneSecUtc = new Date(startUtc.getTime() + 1000);
        const zonedAfter = slaCalculator.getZonedParts(afterOneSecUtc, 'Asia/Ho_Chi_Minh');
        assert.equal(zonedAfter.hour, 17);
        assert.equal(zonedAfter.minute, 30);
        assert.equal(zonedAfter.second, 0);
    });
});
