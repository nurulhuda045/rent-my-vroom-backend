import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { UsersModule } from '../users/users.module';
import { KYCModule } from '../kyc/kyc.module';
import { MessagingModule } from '../messaging/messaging.module';
import { UploadsModule } from '../uploads/uploads.module';

@Module({
  imports: [UsersModule, KYCModule, MessagingModule, UploadsModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
