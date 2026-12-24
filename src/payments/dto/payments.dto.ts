import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class VerifyPaymentDto {
  @ApiProperty({
    example: 'pay_29QQoUBi66xm2f',
    description: "The gateway's payment id returned by its checkout SDK",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  providerPaymentId: string;

  @ApiProperty({
    example: 'mock_success',
    description:
      'Signature returned by the gateway checkout. With the mock gateway send "mock_success" (or anything else to simulate a failure).',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  signature: string;
}
