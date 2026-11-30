-- Migration: 02_add_page_count_to_books.sql
-- Thêm cột page_count vào bảng books để hỗ trợ phân loại thời lượng đọc (Đọc nhanh, vừa phải, chuyên sâu)
-- Mặc định là NULL (chưa có thông tin số trang thực tế), không tự động sinh số trang giả.

ALTER TABLE books ADD COLUMN page_count INT NULL DEFAULT NULL AFTER published_year;
