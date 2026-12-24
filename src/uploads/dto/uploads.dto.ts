import { IsString, IsEnum, IsIn, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export enum FileType {
  VEHICLE_IMAGE = 'vehicle-image',
  LICENSE = 'license',
  HOLDER_PHOTO = 'holder-photo',
}

/**
 * Content types accepted per upload kind. Anything else (e.g. text/html,
 * image/svg+xml) is refused so the public bucket can't host active content.
 */
export const IMAGE_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
];
export const ALLOWED_CONTENT_TYPES: Record<FileType, string[]> = {
  [FileType.VEHICLE_IMAGE]: IMAGE_CONTENT_TYPES,
  [FileType.HOLDER_PHOTO]: IMAGE_CONTENT_TYPES,
  [FileType.LICENSE]: [...IMAGE_CONTENT_TYPES, 'application/pdf'],
};

export const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf',
};

export class GetPresignedUrlDto {
  @ApiProperty({ example: 'image.jpg' })
  @IsString()
  @MaxLength(255)
  fileName: string;

  @ApiProperty({ example: 'image/jpeg', enum: Object.keys(CONTENT_TYPE_EXTENSIONS) })
  @IsString()
  @IsIn(Object.keys(CONTENT_TYPE_EXTENSIONS), {
    message: `contentType must be one of: ${Object.keys(CONTENT_TYPE_EXTENSIONS).join(', ')}`,
  })
  contentType: string;

  @ApiProperty({ enum: FileType, example: FileType.VEHICLE_IMAGE })
  @IsEnum(FileType)
  fileType: FileType;
}
