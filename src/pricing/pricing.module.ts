import { Module } from '@nestjs/common';
import { SystemConfigModule } from '../system-config/system-config.module';
import { PricingService } from './pricing.service';

@Module({
  imports: [SystemConfigModule],
  providers: [PricingService],
  exports: [PricingService],
})
export class PricingModule {}
