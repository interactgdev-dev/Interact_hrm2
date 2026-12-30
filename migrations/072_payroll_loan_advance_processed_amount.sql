-- Keep processed loan/advance amounts after Reports Process marks the page installment Paid.

SET @col_amt := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'payroll_loan_advance_processed'
    AND COLUMN_NAME = 'amount'
);

SET @sql_amt := IF(
  @col_amt = 0,
  'ALTER TABLE payroll_loan_advance_processed ADD COLUMN amount decimal(12,2) NOT NULL DEFAULT 0 AFTER item_type',
  'SELECT 1'
);

PREPARE stmt_amt FROM @sql_amt;
EXECUTE stmt_amt;
DEALLOCATE PREPARE stmt_amt;
