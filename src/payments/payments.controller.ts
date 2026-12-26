import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { Role } from '../generated/prisma/client';
import { PaymentsService } from './payments.service';
import { CreatePaymentOrderDto, VerifyPaymentDto } from './dto/payments.dto';

@ApiTags('payments')
@Controller('payments')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('bookings/:bookingId/order')
  @UseGuards(RolesGuard)
  @Roles(Role.RENTER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start payment for my unpaid booking (Renter only)',
    description:
      'Returns a gateway order and the params the app passes to the checkout SDK. Calling again before paying returns the same open order.',
  })
  @ApiResponse({ status: 200, description: 'Order ready' })
  @ApiResponse({ status: 409, description: 'Already paid, or the booking is no longer open' })
  async createOrder(
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @GetUser('id') renterId: string,
    @Body() dto: CreatePaymentOrderDto = {},
  ) {
    return this.paymentsService.createOrder(bookingId, renterId, dto?.extensionId);
  }

  @Post(':paymentId/verify')
  @UseGuards(RolesGuard)
  @Roles(Role.RENTER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm a payment with the checkout result (Renter only)',
    description:
      'On success the booking becomes PAID and is sent to the merchant to accept. With the mock gateway, send signature "mock_success".',
  })
  @ApiResponse({ status: 200, description: 'Payment succeeded' })
  @ApiResponse({ status: 400, description: 'Payment failed verification' })
  @ApiResponse({ status: 409, description: 'Payment not open, or booking expired (refunded)' })
  async verify(
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @GetUser('id') renterId: string,
    @Body() dto: VerifyPaymentDto,
  ) {
    return this.paymentsService.verifyPayment(paymentId, renterId, dto);
  }

  @Get('bookings/:bookingId')
  @ApiOperation({ summary: 'List payments on one of my bookings (renter or merchant)' })
  async findForBooking(
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @GetUser('id') userId: string,
  ) {
    return this.paymentsService.findForBooking(bookingId, userId);
  }
}
