/**
 * Centralized error messages to maintain consistency
 * and make updates easier
 */

export const ERROR_MESSAGES = {
  // User errors
  USER_NOT_FOUND: 'User not found',
  USER_ALREADY_EXISTS: 'User already exists',
  PHONE_ALREADY_REGISTERED: 'Phone number already registered',
  EMAIL_ALREADY_REGISTERED: 'Email already registered',
  INVALID_CREDENTIALS: 'Invalid credentials',
  UNAUTHORIZED: 'Unauthorized access',

  // OTP errors
  OTP_SEND_FAILED: 'Failed to send OTP. Please try again.',
  OTP_INVALID: 'Invalid OTP',
  OTP_EXPIRED: 'Invalid or expired OTP',
  OTP_MAX_ATTEMPTS: 'Maximum verification attempts exceeded',
  OTP_RATE_LIMIT: 'Too many OTP requests. Please try again later.',

  // KYC errors
  KYC_NOT_FOUND: 'KYC not found',
  KYC_ALREADY_SUBMITTED: 'KYC already submitted',
  KYC_NOT_PENDING: 'KYC is not pending',
  LICENSE_APPROVAL_NEEDS_KYC:
    "Approve the renter's KYC submission instead. A licence can only be approved after its KYC is approved.",
  KYC_LICENCE_EXPIRED:
    'This driving licence has expired, so it can’t be approved. Reject it and ask for a valid one.',
  KYC_ONLY_FOR_RENTERS: 'KYC is only for renters',
  KYC_PROFILE_INCOMPLETE: 'Please complete your profile first',

  // Registration errors
  INVALID_REGISTRATION_STEP: 'Invalid registration step',
  PHONE_NOT_VERIFIED: 'Phone number not verified',

  // Vehicle errors
  VEHICLE_NOT_FOUND: 'Vehicle not found',
  VEHICLE_LICENSE_EXISTS: 'Vehicle with this license plate already exists',
  VEHICLE_UNAUTHORIZED: 'You can only manage your own vehicles',
  VEHICLE_PLATE_REQUIRED: 'Enter the number plate. Only low-speed EVs can be listed without one.',
  VEHICLE_LOW_SPEED_NO_PLATE: 'A low-speed EV has no number plate. Leave the number plate empty.',
  VEHICLE_LOW_SPEED_TWO_WHEELER: 'Only electric two-wheelers can be listed as low-speed EVs.',
  VEHICLE_LOW_SPEED_ELECTRIC: 'A low-speed EV must be electric. Set the fuel type to Electric.',
  GSTIN_STATE_MISMATCH:
    "The GSTIN doesn't match the business's state. Its first two digits are the state code (for example 27 for Maharashtra).",
  BOOKING_RETURN_IN_FUTURE: "The return time can't be in the future.",
  BOOKING_RETURN_BEFORE_START: "The return time can't be before the pick-up time.",
  EXTENSION_NOT_FOUND: 'Extension request not found.',
  EXTENSION_NOT_ALLOWED: 'Only confirmed online bookings can be extended.',
  EXTENSION_OLD_BOOKING:
    "This booking was made before trips could be extended, so it can't be extended here. Please contact the merchant.",
  EXTENSION_TOO_LATE: 'The return time has passed, so this trip can no longer be extended.',
  EXTENSION_ALREADY_OPEN: 'This booking already has an extension request waiting.',
  EXTENSION_NOT_FREE: "The vehicle isn't free for the extra time.",
  EXTENSION_NOT_LATER: 'Choose a return time later than the current one.',
  EXTENSION_NOT_PENDING: 'This extension request has already been answered.',
  EXTENSION_NOT_AWAITING_PAYMENT: 'This extension is not waiting for payment.',
  VEHICLE_PLATE_INVALID: 'Enter a valid number plate, for example MH01AB1234 or 22BH1234AA.',
  VEHICLE_HOURLY_ABOVE_DAILY: "The hourly price can't be more than the day price.",
  VEHICLE_YEAR_INVALID: "The year can't be in the future.",
  VEHICLE_HELMET_REQUIRED: 'Say whether a helmet is included with this two-wheeler.',
  VEHICLE_TYPE_CHANGE_BLOCKED:
    'This vehicle has upcoming bookings, so its type or number plate can’t change until they finish.',
  VEHICLE_HAS_BOOKINGS:
    'This vehicle has bookings and cannot be deleted. Mark it as unavailable instead to hide it from renters.',

  // License errors
  LICENSE_ONLY_RENTERS: 'Only renters can upload licenses',
  LICENSE_APPROVAL_ADMIN_ONLY: 'Only admins can approve licenses',
  LICENSE_APPROVAL_RENTER_ONLY: 'License approval only applies to renter accounts',

  // Booking errors
  BOOKING_PAST_DATE: 'Start date must be in the future',
  BOOKING_OVERLAP: 'Vehicle is already booked for the selected dates',
  BOOKING_NOT_FOUND: 'Booking not found',
  BOOKING_DATE_RANGE_INVALID: 'End date must be after start date',
  BOOKING_CANCEL_NOT_ALLOWED: 'Only pending or accepted bookings can be cancelled',
  BOOKING_CANCEL_WINDOW_EXPIRED:
    'Cancellation is not allowed within {hours} hours of the start date',
  BOOKING_CANCEL_UNAUTHORIZED: 'You can only cancel your own bookings',
  BOOKING_MANAGE_UNAUTHORIZED: 'You can only manage your own bookings',
  BOOKING_VEHICLE_UNAUTHORIZED: 'You can only create bookings for your own vehicles',
  BOOKING_VEHICLE_UNAVAILABLE: 'Vehicle is not available',
  BOOKING_OFFLINE_ONLY: 'This action is only available for offline bookings',
  BOOKING_OFFLINE_CANCEL_NOT_ALLOWED: 'Only accepted offline bookings can be cancelled',
  BOOKING_ONLINE_ONLY: 'Use the offline cancel action for walk-in bookings',
  BOOKING_MERCHANT_CANCEL_NOT_ALLOWED:
    'Only accepted bookings can be cancelled. Reject a pending request instead.',
  BOOKING_MERCHANT_CANCEL_STARTED:
    'This trip has already started. Mark it completed instead of cancelling it.',
  BOOKING_STATUS_CHANGED: 'This booking was updated by someone else. Please refresh and try again.',
  BOOKING_VIEW_UNAUTHORIZED: 'You can only view your own bookings',
  BOOKING_LICENCE_REQUIRED:
    'Verify your driving licence to book vehicles with a number plate. Low-speed EVs don’t need one.',
  BOOKING_LICENSE_EXPIRES:
    'Your driving licence expires before the end of this booking. Please update your KYC with a valid licence.',
  ACCOUNT_DELETE_NOT_ALLOWED:
    'This account cannot be deleted from the app. Please contact support to close it.',
  ACCOUNT_DELETE_MERCHANT_NEEDS_REVIEW:
    'Merchant accounts are closed after an admin review. Send a deletion request instead.',
  DELETION_REQUEST_MERCHANT_ONLY: 'Only merchant accounts send deletion requests',
  DELETION_REQUEST_ALREADY_PENDING: 'You already have a deletion request waiting for review',
  DELETION_REQUEST_NONE_PENDING: 'There is no deletion request waiting for review',
  DELETION_REQUEST_NOT_FOUND: 'Deletion request not found',
  DELETION_REQUEST_NOT_PENDING: 'This deletion request has already been decided or withdrawn',
  DELETION_REQUEST_ACTIVE_BOOKINGS:
    'This merchant still has bookings that are pending, accepted or waiting for a refund. Ask them to finish or cancel those first, or reject the request with that feedback.',
  ACCOUNT_DELETE_MERCHANT_ACTIVE_BOOKINGS:
    'You have bookings that are pending, accepted or waiting for a refund. Reject, complete or cancel them before deleting your account.',
  ACCOUNT_DELETE_ACTIVE_BOOKINGS:
    'You have a pending or upcoming booking. Cancel it or wait until it is completed before deleting your account.',
  BOOKING_COMPLETED_IN_FUTURE: "A walk-in recorded as already completed must have ended: pick a return on or before today.",
  BOOKING_COLLECTED_OVER_TOTAL: "The amount collected can't be more than the booking total.",
  BOOKING_TOO_MANY_UNPAID:
    'You already have unpaid booking requests. Pay for one or cancel it before booking another vehicle.',
  BOOKING_WALK_IN_RENTER_CANCEL:
    'This walk-in booking was made at the counter. Ask the merchant to change it.',
  BOOKING_WALK_IN_NO_REVIEW: 'Only bookings made and paid in the Routrip app can be reviewed.',
  BOOKING_PAYMENT_PENDING: 'This booking has not been paid yet and cannot be accepted',
  PAYMENT_NOT_FOUND: 'Payment not found',
  PAYMENT_NOT_OPEN: 'This payment is no longer open. Start a new payment for the booking.',
  PAYMENT_FAILED: 'Payment could not be verified. Please try again.',
  PAYMENT_ALREADY_PAID: 'This booking is already paid',
  PAYMENT_ONLINE_ONLY: 'Only online bookings are paid through the app',
  PAYMENT_BOOKING_CLOSED:
    'This booking is no longer waiting for payment (it expired or was cancelled). Any amount paid will be refunded.',
  INVOICE_NOT_FOUND: 'No invoice yet — invoices are issued once a booking is paid',
  MESSAGE_NO_RECIPIENT: 'This booking has no app user to message',
  MESSAGE_RECIPIENT_DELETED: 'This person has closed their account',

  // Role errors
  MERCHANT_ONLY: 'Only merchants can perform this action',
  RENTER_ONLY: 'Only renters can perform this action',
  ADMIN_ONLY: 'Only admins can perform this action',

  // WhatsApp errors
  WHATSAPP_NOT_CONFIGURED: 'WhatsApp Business API is not configured',
  WHATSAPP_SEND_FAILED: 'Failed to send WhatsApp message',
  WHATSAPP_INVALID_PHONE: 'Invalid phone number format. Use E.164 format (e.g., +919876543210)',

  // Token errors
  INVALID_REFRESH_TOKEN: 'Invalid refresh token',
  REFRESH_TOKEN_EXPIRED: 'Refresh token expired',

  // Generic
  UNEXPECTED_ERROR: 'An unexpected error occurred. Please try again later.',
} as const;

export const SUCCESS_MESSAGES = {
  // OTP
  OTP_SENT: 'OTP sent successfully',
  OTP_VERIFIED: 'OTP verified successfully',

  // Profile
  PROFILE_COMPLETED: 'Profile completed successfully',
  PROFILE_UPDATED: 'Profile updated successfully',

  // KYC
  KYC_SUBMITTED: 'KYC submitted successfully',
  KYC_APPROVED: 'KYC approved successfully',
  KYC_REJECTED: 'KYC rejected',

  // Auth
  LOGOUT_SUCCESS: 'Logged out successfully',
  REGISTRATION_SUCCESS: 'Registration completed successfully',

  // Vehicle
  VEHICLE_CREATED: 'Vehicle created successfully',
  VEHICLE_UPDATED: 'Vehicle updated successfully',
  VEHICLE_DELETED: 'Vehicle deleted successfully',
} as const;
