-- Merchant account deletion keeps an anonymised row (see UsersService.deleteAccount).
ALTER TABLE "User" ADD COLUMN "deletedAt" TIMESTAMP(3);
