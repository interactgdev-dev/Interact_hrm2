-- Mandatory employee document checklist (resume, CNIC, photo, etc.).
-- Files still live in hrm_employee_documents; this table tracks type + review status.

CREATE TABLE IF NOT EXISTS `hrm_employee_required_documents` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `employee_id` int(11) NOT NULL,
  `doc_type` varchar(32) NOT NULL,
  `document_id` int(10) unsigned DEFAULT NULL,
  `status` enum('submitted','approved','rejected') NOT NULL DEFAULT 'submitted',
  `review_note` varchar(500) DEFAULT NULL,
  `reviewed_by` varchar(128) DEFAULT NULL,
  `reviewed_at` timestamp NULL DEFAULT NULL,
  `submitted_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_hrm_emp_required_doc` (`employee_id`,`doc_type`),
  KEY `idx_hrm_emp_required_status` (`status`),
  KEY `idx_hrm_emp_required_document` (`document_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
