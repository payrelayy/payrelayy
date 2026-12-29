/** Shared customer wording for the same payment state across immediate and delayed replies. */
export const TELEGRAM_PAYMENT_RECEIVED_TEXT = '⏳ Payment details received. We’ll update you here.';

export const TELEGRAM_PAYMENT_SUBMISSION_UNCONFIRMED_TEXT =
  '⚠️ I couldn’t confirm this submission right now. Please wait for an update here or contact /support before sending it again.';

export const TELEGRAM_PAYMENT_ALREADY_USED_TEXT =
  '❌ This payment reference has already been used. It can’t be submitted again.';

export const TELEGRAM_PAYMENT_ALREADY_CREDITED_TEXT =
  '❌ This payment was already credited. It can’t be credited again.';

export const TELEGRAM_PAYMENT_ALREADY_SUBMITTED_WAIT_TEXT =
  '⏳ This payment is already submitted. Please wait for an update here.';

export const TELEGRAM_CBE_BANK_ORIGINAL_PLAYER_PENDING_TEXT =
  '⏳ This payment stays linked to the original Player ID. It can’t be moved to another Player ID. If we asked for more proof, select the original Player ID and send it here.';

export const TELEGRAM_PAYMENT_ALREADY_SUBMITTED_OTHER_TEXT =
  '❌ This payment was already submitted. It can’t be submitted again.';

export const TELEGRAM_PAYMENT_ALREADY_CLOSED_TEXT =
  '❌ This payment was already closed. Contact support if you need help.';

export const TELEGRAM_PAYMENT_ALREADY_RECORDED_TEXT =
  '❌ This payment is already being handled. It can’t be submitted again.';

export const TELEGRAM_CBE_BANK_PDF_ALTERNATE_TEXT =
  '⚠️ I couldn’t open the CBE Bank receipt PDF. Please send the official v2 receipt link or paste the full CBE SMS containing it. We’ll update you here.';

export const TELEGRAM_CBE_BANK_V2_ALTERNATE_TEXT =
  '⚠️ I couldn’t open the CBE Bank v2 receipt. Please send its 12-character transaction ID beginning FT. We’ll update you here.';

export const TELEGRAM_CBE_BANK_SUPPORT_UNAVAILABLE_TEXT =
  '⚠️ CBE Bank verification is unavailable right now. Please contact support. We’ll update you here.';

export const TELEGRAM_DEPOSIT_REVIEW_NEEDED_TEXT =
  '⚠️ Your deposit needs review. Please contact support. We’ll update you here.';

export const TELEGRAM_DEPOSIT_REVIEW_CORRECTION_TEXT =
  '⚠️ Correction: an earlier “not credited” message was premature. Your deposit needs review. Please contact support. We’ll update you here.';

export const TELEGRAM_INVALID_PAYMENT_REFERENCE_TEXT =
  '⚠️ I couldn’t find a valid payment reference. Send one reference or receipt.';

export const TELEGRAM_MULTIPLE_PAYMENT_REFERENCES_TEXT =
  '⚠️ I found more than one reference. Send just one.';
