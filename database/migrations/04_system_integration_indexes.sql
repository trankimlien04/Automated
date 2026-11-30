-- ============================================================================
-- DDL MIGRATION: 04_system_integration_indexes.sql
-- TƯƠNG THÍCH: MySQL 8.0+ (InnoDb Engine, UTF8MB4)
-- GIAI ĐOẠN 5: TÍCH HỢP TỔNG THỂ HỆ THỐNG & CHỈ MỤC TỐI ƯU HÓA HIỆU NĂNG LƯU THÔNG
-- ============================================================================

-- 1. Chỉ mục tổng hợp tính hạn ngạch mượn (Circulation Quota) siêu tốc
-- Hỗ trợ truy vấn: WHERE user_id = ? AND (status = 'borrowing' OR (status = 'returned_drop_box' AND drop_box_status = 'pending_audit'))
CREATE INDEX IF NOT EXISTS idx_br_user_quota 
ON borrow_records (user_id, status, drop_box_status);

-- 2. Chỉ mục truy vấn hàng đợi đặt trước FIFO (First-In, First-Out)
-- Hỗ trợ truy vấn: WHERE book_id = ? AND status IN ('waiting', 'pending') ORDER BY reservation_date ASC, id ASC
CREATE INDEX IF NOT EXISTS idx_resv_book_fifo 
ON reservations (book_id, status, reservation_date, id);

-- 3. Chỉ mục kiểm tra hồ sơ sự cố bảo vệ phiếu mượn (Borrow Record Incident Protection)
-- Hỗ trợ truy vấn: WHERE borrow_record_id = ? AND status IN ('investigating', 'awaiting_reader')
CREATE INDEX IF NOT EXISTS idx_dbi_borrow_active 
ON drop_box_incidents (borrow_record_id, status);

-- 4. Chỉ mục tra cứu biên bản bàn giao theo sự cố
CREATE INDEX IF NOT EXISTS idx_hp_incident_status 
ON handover_protocols (incident_id, status);

-- 5. Chỉ mục Outbox Dispatcher xử lý hàng đợi thông báo SMTP
CREATE INDEX IF NOT EXISTS idx_nd_status_dispatch 
ON notification_dispatches (status, created_at);

