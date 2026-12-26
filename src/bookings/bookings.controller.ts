import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { BookingsService } from './bookings.service';
import {
  BookingQuoteQueryDto,
  CompleteBookingDto,
  CreateExtensionDto,
  DeclineExtensionDto,
  ReturnQuoteQueryDto,
  CreateBookingDto,
  CreateOfflineBookingDto,
  MerchantBookingsQueryDto,
  UpdateBookingStatusDto,
  MerchantCancelBookingDto,
  UpdateOfflinePaymentDto,
} from './dto/bookings.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { Role } from '../generated/prisma/client';

@ApiTags('bookings')
@Controller('bookings')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class BookingsController {
  constructor(private bookingsService: BookingsService) {}

  @Post()
  @UseGuards(RolesGuard)
  @Roles(Role.RENTER)
  @ApiOperation({ summary: 'Create a new booking (Renter only)' })
  @ApiResponse({ status: 201, description: 'Booking created successfully' })
  @ApiResponse({ status: 403, description: 'License must be approved' })
  async create(@GetUser('id') renterId: string, @Body() dto: CreateBookingDto) {
    return this.bookingsService.create(renterId, dto);
  }

  @Get('quote')
  @ApiOperation({
    summary: 'Price quote with tax breakup and availability for a vehicle and dates',
    description: 'The renter pays priceBreakup.total (taxes included). Nothing is held.',
  })
  async quote(@Query() query: BookingQuoteQueryDto) {
    return this.bookingsService.quote(query);
  }

  @Post('offline')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({
    summary:
      'Create an offline/walk-in booking (Merchant only). Shares inventory with online bookings.',
  })
  @ApiResponse({ status: 201, description: 'Offline booking created successfully' })
  @ApiResponse({ status: 400, description: 'Overlap, invalid dates, or vehicle unavailable' })
  @ApiResponse({ status: 403, description: 'Merchant does not own this vehicle' })
  async createOffline(@GetUser('id') merchantId: string, @Body() dto: CreateOfflineBookingDto) {
    return this.bookingsService.createOffline(merchantId, dto);
  }

  @Get('renter')
  @UseGuards(RolesGuard)
  @Roles(Role.RENTER)
  @ApiOperation({ summary: 'Get my bookings as renter' })
  @ApiResponse({ status: 200, description: 'Bookings retrieved successfully' })
  async getRenterBookings(@GetUser('id') renterId: string) {
    return this.bookingsService.findRenterBookings(renterId);
  }

  @Get('merchant')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({ summary: 'Get my bookings as merchant (optionally filtered by source)' })
  @ApiQuery({ name: 'source', enum: ['ONLINE', 'OFFLINE'], required: false })
  @ApiResponse({ status: 200, description: 'Bookings retrieved successfully' })
  async getMerchantBookings(
    @GetUser('id') merchantId: string,
    @Query() query: MerchantBookingsQueryDto,
  ) {
    return this.bookingsService.findMerchantBookings(merchantId, query.source);
  }

  @Patch(':id/accept')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({ summary: 'Accept a booking (Merchant only)' })
  @ApiResponse({ status: 200, description: 'Booking accepted' })
  @ApiResponse({
    status: 403,
    description: 'Can only manage your own bookings',
  })
  async acceptBooking(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') merchantId: string,
    @Body() dto?: UpdateBookingStatusDto,
  ) {
    return this.bookingsService.acceptBooking(id, merchantId, dto);
  }

  @Patch(':id/reject')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({ summary: 'Reject a booking (Merchant only)' })
  @ApiResponse({ status: 200, description: 'Booking rejected' })
  @ApiResponse({
    status: 403,
    description: 'Can only manage your own bookings',
  })
  async rejectBooking(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') merchantId: string,
    @Body() dto?: UpdateBookingStatusDto,
  ) {
    return this.bookingsService.rejectBooking(id, merchantId, dto);
  }

  @Patch(':id/complete')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({
    summary: 'Mark booking as completed (Merchant only). Works for online and offline bookings.',
  })
  @ApiResponse({ status: 200, description: 'Booking completed' })
  @ApiResponse({
    status: 403,
    description: 'Can only manage your own bookings',
  })
  async completeBooking(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') merchantId: string,
    @Body() dto: CompleteBookingDto = {},
  ) {
    return this.bookingsService.completeBooking(id, merchantId, dto);
  }

  @Get(':id/return-quote')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({
    summary: 'Late charge for a return at a given time (Merchant only)',
    description: '30 minutes of grace after the return due time, then hourly (capped at the day price) or by the day. Nothing is saved.',
  })
  async returnQuote(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') merchantId: string,
    @Query() query: ReturnQuoteQueryDto,
  ) {
    return this.bookingsService.returnQuote(id, merchantId, query.returnedAt);
  }

  @Post(':id/extensions')
  @UseGuards(RolesGuard)
  @Roles(Role.RENTER)
  @ApiOperation({
    summary: 'Ask to return later (Renter only)',
    description:
      'For a confirmed booking before its return time. The merchant accepts or declines; on accept the renter pays the difference via POST /payments/bookings/:id/order with { extensionId }.',
  })
  @ApiResponse({ status: 409, description: 'A request is already open, or the vehicle is not free' })
  async requestExtension(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') renterId: string,
    @Body() dto: CreateExtensionDto,
  ) {
    return this.bookingsService.requestExtension(id, renterId, dto);
  }

  @Patch(':id/extensions/:extensionId/accept')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({ summary: 'Accept an extension request (Merchant only); the renter then pays online' })
  async acceptExtension(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('extensionId', ParseUUIDPipe) extensionId: string,
    @GetUser('id') merchantId: string,
  ) {
    return this.bookingsService.acceptExtension(id, extensionId, merchantId);
  }

  @Patch(':id/extensions/:extensionId/decline')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({ summary: 'Decline an extension request (Merchant only)' })
  async declineExtension(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('extensionId', ParseUUIDPipe) extensionId: string,
    @GetUser('id') merchantId: string,
    @Body() dto: DeclineExtensionDto = {},
  ) {
    return this.bookingsService.declineExtension(id, extensionId, merchantId, dto.reason);
  }

  @Patch(':id/cancel')
  @UseGuards(RolesGuard)
  @Roles(Role.RENTER)
  @ApiOperation({ summary: 'Cancel a booking (Renter only)' })
  @ApiResponse({ status: 200, description: 'Booking cancelled' })
  @ApiResponse({ status: 400, description: 'Cancellation window expired or invalid status' })
  @ApiResponse({ status: 403, description: 'Can only cancel your own bookings' })
  async cancelBooking(@Param('id', ParseUUIDPipe) id: string, @GetUser('id') renterId: string) {
    return this.bookingsService.cancelBooking(id, renterId);
  }

  @Patch(':id/merchant-cancel')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({
    summary: 'Cancel an accepted online booking before the trip starts (Merchant only)',
    description:
      'The renter is refunded in full, the invoice is cancelled and the booking drops out of earnings. The reason is shown to the renter.',
  })
  @ApiResponse({ status: 200, description: 'Booking cancelled and refund started' })
  @ApiResponse({
    status: 400,
    description: 'Not an accepted online booking, or the trip has started',
  })
  @ApiResponse({ status: 403, description: 'Can only manage your own bookings' })
  @ApiResponse({ status: 409, description: 'Booking changed in the meantime' })
  async cancelByMerchant(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') merchantId: string,
    @Body() dto: MerchantCancelBookingDto,
  ) {
    return this.bookingsService.cancelByMerchant(id, merchantId, dto.reason);
  }

  @Patch(':id/offline/payment')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({
    summary: 'Update collected payment details on an offline booking (Merchant only)',
  })
  @ApiResponse({ status: 200, description: 'Payment details updated' })
  @ApiResponse({ status: 400, description: 'Booking is not offline' })
  @ApiResponse({ status: 403, description: 'Can only manage your own bookings' })
  async updateOfflinePayment(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') merchantId: string,
    @Body() dto: UpdateOfflinePaymentDto,
  ) {
    return this.bookingsService.updateOfflinePayment(id, merchantId, dto);
  }

  @Patch(':id/offline/cancel')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({ summary: 'Cancel an offline booking (Merchant only)' })
  @ApiResponse({ status: 200, description: 'Offline booking cancelled' })
  @ApiResponse({ status: 400, description: 'Booking not offline or not in an ACCEPTED state' })
  @ApiResponse({ status: 403, description: 'Can only manage your own bookings' })
  async cancelOfflineBooking(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') merchantId: string,
  ) {
    return this.bookingsService.cancelOfflineBooking(id, merchantId);
  }

  @Get('merchant/stats')
  @UseGuards(RolesGuard)
  @Roles(Role.MERCHANT)
  @ApiOperation({ summary: 'Get merchant earnings and booking statistics' })
  @ApiResponse({ status: 200, description: 'Statistics retrieved successfully' })
  async getMerchantStats(@GetUser('id') merchantId: string) {
    return this.bookingsService.getMerchantStats(merchantId);
  }

  // Keep this last so static routes like /bookings/renter match first.
  @Get(':id')
  @ApiOperation({
    summary: 'Get one of my bookings (its renter or its merchant)',
    description:
      'Includes vehicle, merchant contact, renter, review, payment status and unreadMessages.',
  })
  @ApiResponse({ status: 200, description: 'Booking retrieved' })
  @ApiResponse({ status: 403, description: 'Not your booking' })
  @ApiResponse({ status: 404, description: 'Booking not found' })
  async findOne(@Param('id', ParseUUIDPipe) id: string, @GetUser('id') userId: string) {
    return this.bookingsService.findOneForUser(id, userId);
  }
}
