-- ============================================================================
-- DDL MIGRATION: 01_discipline_schema.sql
-- TƯƠNG THÍCH: MySQL 8.0+ (InnoDb Engine, UTF8MB4)
-- GIAI ĐOẠN 1 & 2: PHÂN HỆ KỶ LUẬT LƯU THÔNG PHI TIỀN MẶT & ĐÌNH CHỈ MƯỢN TẠM THỜI
-- ============================================================================

-- 1. Bổ sung trường tạm ngưng quyền mượn (suspended_until) vào bảng users
-- Dùng để tạm khóa quyền mượn sách mới khi độc giả trả sách muộn
ALTER TABLE users 
ADD COLUMN IF NOT EXISTS suspended_until DATETIME NULL DEFAULT NULL AFTER status;

-- 2. Chỉ mục tối ưu tra cứu trạng thái thẻ độc giả
CREATE INDEX IF NOT EXISTS idx_users_role_suspension ON users(role, suspended_until);

-- 3. Cấu hình quy chế kỷ luật phi tiền mặt trong system_configs
INSERT INTO system_configs (key_name, value, description)
VALUES 
    ('suspension_days_per_late_day', '1', 'Số ngày tạm ngưng quyền mượn trên mỗi ngày trả trễ'),
    ('max_suspension_days', '14', 'Số ngày tạm ngưng quyền mượn tối đa cho một lượt trả muộn'),
    ('grace_days', '0', 'Số ngày ân hạn trước khi áp dụng tạm ngưng mượn'),
    ('block_reserve_when_suspended', '1', 'Khóa tính năng đặt trước sách khi thẻ đang bị tạm ngưng (1: Có, 0: Không)')
ON DUPLICATE KEY UPDATE 
    value = VALUES(value),
    description = VALUES(description);

