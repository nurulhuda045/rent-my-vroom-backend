import { Controller, Get, Header, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { Role } from '../generated/prisma/client';
import { InvoicesService } from './invoices.service';
import { MerchantStatementQueryDto } from './dto/invoices.dto';

@ApiTags('invoices')
@Controller('invoices')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class InvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Get('merchant/statement')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({
    summary: 'Earnings statement with platform fee and payout per booking (Merchant only)',
  })
  @ApiQuery({ name: 'from', required: false, description: 'ISO date; default start of this month' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO date; default now' })
  async statement(@GetUser('id') merchantId: string, @Query() query: MerchantStatementQueryDto) {
    return this.invoicesService.merchantStatement(merchantId, query.from, query.to);
  }

  @Get('bookings/:bookingId')
  @ApiOperation({ summary: "Invoice for one of my paid bookings (renter or merchant)" })
  async getForBooking(
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @GetUser('id') userId: string,
  ) {
    return this.invoicesService.getForBooking(bookingId, userId);
  }

  @Get('bookings/:bookingId/html')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
  @ApiProduces('text/html')
  @ApiOperation({ summary: 'Printable HTML invoice (open in a web view or share as PDF)' })
  async getHtml(
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @GetUser('id') userId: string,
  ) {
    return this.invoicesService.getHtmlForBooking(bookingId, userId);
  }
}
