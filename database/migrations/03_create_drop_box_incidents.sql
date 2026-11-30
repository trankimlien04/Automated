-- ============================================================================
-- DDL MIGRATION: 03_create_drop_box_incidents.sql
-- TƯƠNG THÍCH: MySQL 8.0.45 (InnoDb Engine, UTF8MB4, UTC Timezone)
-- GIAI ĐOẠN 3.2: PHÂN HỆ QUẢN LÝ SỰ CỐ HÒM TRẢ SÁCH 24/7 & LƯU THÔNG PHI TÀI CHÍNH
-- ============================================================================

-- 1. Bổ sung trạng thái 'closed_unreturned' vào bảng borrow_records (Bảo lưu toàn bộ enum cũ)
ALTER TABLE borrow_records 
MODIFY COLUMN status ENUM('borrowing', 'returned', 'overdue', 'returned_drop_box', 'closed_unreturned') 
NOT NULL DEFAULT 'borrowing';

-- 2. Bổ sung các trường Outbox Idempotency vào bảng notification_dispatches
ALTER TABLE notification_dispatches
MODIFY COLUMN status ENUM('pending', 'sending', 'sent', 'delivered', 'failed', 'simulated', 'undetermined') NOT NULL DEFAULT 'pending',
ADD COLUMN idempotency_key VARCHAR(120) NULL UNIQUE AFTER content_preview,
ADD COLUMN smtp_accepted_at DATETIME NULL AFTER status,
ADD COLUMN smtp_response_code VARCHAR(100) NULL AFTER smtp_accepted_at,
ADD COLUMN attempt_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER smtp_response_code,
ADD COLUMN last_attempt_at DATETIME NULL AFTER attempt_count;

-- 3. Bảng cấp số thứ tự sự cố nguyên tử theo Năm (incident_sequences)
CREATE TABLE IF NOT EXISTS incident_sequences (
    prefix_year INT NOT NULL,
    current_seq INT UNSIGNED NOT NULL DEFAULT 0,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (prefix_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3b. Bảng cấp số thứ tự biên bản bàn giao nguyên tử theo Năm (handover_sequences)
CREATE TABLE IF NOT EXISTS handover_sequences (
    prefix_year INT NOT NULL,
    current_seq INT UNSIGNED NOT NULL DEFAULT 0,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (prefix_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Bảng hồ sơ sự cố Hòm trả sách (drop_box_incidents)
CREATE TABLE IF NOT EXISTS drop_box_incidents (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    incident_code VARCHAR(50) NOT NULL UNIQUE,
    event_id VARCHAR(64) NOT NULL UNIQUE,
    event_payload_hash CHAR(64) NOT NULL,
    borrow_record_id INT NOT NULL,
    book_copy_id INT NOT NULL,
    audit_session_id INT NULL,
    incident_type ENUM('damaged', 'missing') NOT NULL,
    status ENUM('investigating', 'awaiting_reader', 'resolved') NOT NULL DEFAULT 'investigating',
    resolution_type ENUM('internal_library_loss', 'reader_physical_replacement', 'unrepairable_written_off', 'damage_restored') NULL,
    assigned_to INT NULL,
    
    -- SLA Fields (Lưu theo phút làm việc hiệu dụng và mốc UTC)
    sla_config_snapshot JSON NOT NULL,
    sla_consumed_work_minutes INT UNSIGNED NOT NULL DEFAULT 0,
    sla_remaining_work_minutes INT UNSIGNED NOT NULL DEFAULT 1440,
    sla_paused_at DATETIME NULL,
    sla_pause_count INT UNSIGNED NOT NULL DEFAULT 0,
    last_active_at DATETIME NOT NULL,
    sla_internal_deadline DATETIME NOT NULL,
    sla_internal_warning_at DATETIME NOT NULL,
    warning_sent_at DATETIME NULL,
    
    -- SLA Phản hồi độc giả 48 giờ liên tục
    first_successful_dispatch_id INT NULL,
    first_smtp_accepted_at DATETIME NULL,
    sla_reader_deadline DATETIME NULL,
    reader_response_status ENUM('pending', 'responded', 'timeout') NOT NULL DEFAULT 'pending',
    reader_responded_at DATETIME NULL,
    reader_response_note TEXT NULL,
    
    -- Quản lý Mở lại hồ sơ (Reopen)
    reopen_count INT UNSIGNED NOT NULL DEFAULT 0,
    last_reopened_at DATETIME NULL,
    last_reopened_reason TEXT NULL,
    reopened_by INT NULL,
    
    initial_notes TEXT NULL,
    resolution_notes TEXT NULL,
    resolved_by INT NULL,
    resolved_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    
    -- Khóa ngoại an toàn
    CONSTRAINT fk_dbi_borrow_record FOREIGN KEY (borrow_record_id) REFERENCES borrow_records(id) ON DELETE RESTRICT,
    CONSTRAINT fk_dbi_book_copy FOREIGN KEY (book_copy_id) REFERENCES book_copies(id) ON DELETE RESTRICT,
    CONSTRAINT fk_dbi_assigned_to FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT fk_dbi_resolved_by FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT fk_dbi_reopened_by FOREIGN KEY (reopened_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT fk_dbi_first_dispatch FOREIGN KEY (first_successful_dispatch_id) REFERENCES notification_dispatches(id) ON DELETE RESTRICT,
    
    -- Chỉ mục hiệu năng
    INDEX idx_dbi_status (status),
    INDEX idx_dbi_borrow_record (borrow_record_id),
    INDEX idx_dbi_deadlines (status, sla_internal_deadline, sla_reader_deadline),
    INDEX idx_dbi_warning (status, warning_sent_at, sla_internal_warning_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Bảng tệp đính kèm chứng cứ hiện trường (incident_attachments)
-- Lưu ý an toàn kiểm toán: Dùng ON DELETE RESTRICT để không bị xóa mất bằng chứng khi xóa hồ sơ hoặc tài khoản
CREATE TABLE IF NOT EXISTS incident_attachments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    incident_id BIGINT UNSIGNED NOT NULL,
    original_filename VARCHAR(255) NOT NULL,
    stored_filename VARCHAR(255) NOT NULL UNIQUE,
    mime_type VARCHAR(100) NOT NULL,
    file_size INT UNSIGNED NOT NULL,
    sha256_hash CHAR(64) NOT NULL,
    caption VARCHAR(500) NULL,
    uploaded_by INT NOT NULL,
    moderation_status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
    moderation_reason TEXT NULL,
    moderated_by INT NULL,
    moderated_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    
    CONSTRAINT fk_att_incident FOREIGN KEY (incident_id) REFERENCES drop_box_incidents(id) ON DELETE RESTRICT,
    CONSTRAINT fk_att_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT fk_att_moderated_by FOREIGN KEY (moderated_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT chk_att_file_size CHECK (file_size > 0 AND file_size <= 10485760),
    INDEX idx_att_incident (incident_id),
    INDEX idx_att_hash (sha256_hash),
    INDEX idx_att_moderation (moderation_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Bảng nhật ký kiểm toán bất biến (incident_logs)
-- Lưu ý an toàn kiểm toán: Dùng ON DELETE RESTRICT để không bị xóa mất lịch sử kiểm toán bất biến
CREATE TABLE IF NOT EXISTS incident_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    incident_id BIGINT UNSIGNED NOT NULL,
    action_type ENUM(
        'created',
        'status_changed',
        'assigned',
        'reassigned',
        'sla_paused',
        'sla_resumed',
        'sla_warning_sent',
        'reader_notification_dispatched',
        'smtp_accepted',
        'smtp_failed',
        'reader_responded',
        'reader_response_timeout',
        'evidence_uploaded',
        'evidence_approved',
        'evidence_rejected',
        'physical_remediation_received',
        'replacement_copy_created',
        'physical_book_status_updated',
        'resolved',
        'reopened'
    ) NOT NULL,
    old_state VARCHAR(50) NULL,
    new_state VARCHAR(50) NULL,
    reason TEXT NOT NULL,
    actor_type ENUM('user', 'system_scheduler') NOT NULL,
    actor_id INT NULL,
    metadata JSON NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT fk_log_incident FOREIGN KEY (incident_id) REFERENCES drop_box_incidents(id) ON DELETE RESTRICT,
    CONSTRAINT fk_log_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT chk_log_actor_shape CHECK (
        (actor_type = 'system_scheduler' AND actor_id IS NULL) OR
        (actor_type = 'user' AND actor_id IS NOT NULL)
    ),
    INDEX idx_log_incident_time (incident_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Bảng biên bản tiếp nhận sách bồi hoàn hiện vật (handover_protocols)
CREATE TABLE IF NOT EXISTS handover_protocols (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    protocol_code VARCHAR(50) NOT NULL UNIQUE,
    incident_id BIGINT UNSIGNED NOT NULL,
    giver_user_id INT NOT NULL,
    receiver_user_id INT NOT NULL,
    handover_date DATETIME NOT NULL,
    replacement_book_title VARCHAR(255) NOT NULL,
    replacement_isbn VARCHAR(50) NOT NULL,
    replacement_condition_status ENUM('brand_new', 'like_new', 'very_good') NOT NULL,
    new_book_copy_id INT NULL,
    notes TEXT NULL,
    status ENUM('created', 'pending_handover', 'received', 'completed') NOT NULL DEFAULT 'completed',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT fk_hp_incident FOREIGN KEY (incident_id) REFERENCES drop_box_incidents(id) ON DELETE RESTRICT,
    CONSTRAINT fk_hp_giver FOREIGN KEY (giver_user_id) REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT fk_hp_receiver FOREIGN KEY (receiver_user_id) REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT fk_hp_new_copy FOREIGN KEY (new_book_copy_id) REFERENCES book_copies(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Triggers chống sửa và chống xóa bảo đảm Append-Only cho incident_logs
DELIMITER //
CREATE TRIGGER trg_incident_logs_no_update
BEFORE UPDATE ON incident_logs
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUDIT_LOG_IMMUTABLE: UPDATE operations are strictly prohibited on incident_logs.';
END;
//

CREATE TRIGGER trg_incident_logs_no_delete
BEFORE DELETE ON incident_logs
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUDIT_LOG_IMMUTABLE: DELETE operations are strictly prohibited on incident_logs.';
END;
//
DELIMITER ;

