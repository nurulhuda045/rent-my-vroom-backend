import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomBytes } from 'crypto';
import {
  ALLOWED_CONTENT_TYPES,
  CONTENT_TYPE_EXTENSIONS,
  FileType,
  GetPresignedUrlDto,
} from './dto/uploads.dto';

@Injectable()
export class UploadsService {
  private s3Client: S3Client;
  private bucketName: string;
  private publicUrl: string;

  constructor(private config: ConfigService) {
    this.s3Client = new S3Client({
      region: 'auto',
      endpoint: this.config.get<string>('R2_ENDPOINT'),
      credentials: {
        accessKeyId: this.config.get<string>('R2_ACCESS_KEY'),
        secretAccessKey: this.config.get<string>('R2_SECRET_KEY'),
      },
      // Disable SDK-level checksum to prevent x-amz-checksum-* headers
      // being added to presigned URLs (browsers can't send them via fetch PUT).
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      // Local S3-compatible storage (MinIO in docker-compose.dev.yml) serves
      // buckets as a path (localhost:9000/bucket), not as a subdomain.
      forcePathStyle: this.config.get<string>('R2_FORCE_PATH_STYLE') === 'true',
    });

    this.bucketName = this.config.get<string>('R2_BUCKET_NAME') || '';
    this.publicUrl = this.config.get<string>('R2_PUBLIC_URL') || '';

    if (!this.bucketName || !this.publicUrl) {
      throw new InternalServerErrorException('R2 configuration is incomplete');
    }
  }

  async getPresignedUrl(userId: string, dto: GetPresignedUrlDto) {
    if (!ALLOWED_CONTENT_TYPES[dto.fileType]?.includes(dto.contentType)) {
      throw new BadRequestException(
        `contentType ${dto.contentType} is not allowed for ${dto.fileType} uploads`,
      );
    }

    const timestamp = Date.now();
    const randomString = randomBytes(8).toString('hex');
    // Derive the extension from the validated content type, never from the
    // client-supplied file name.
    const fileExtension = CONTENT_TYPE_EXTENSIONS[dto.contentType];
    const key = `${dto.fileType}/${userId}/${timestamp}-${randomString}.${fileExtension}`;

    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: key,
      ContentType: dto.contentType,
    });

    const uploadUrl = await getSignedUrl(this.s3Client, command, {
      expiresIn: 3600,
    });

    const publicUrl = this.buildPublicUrl(key);

    return {
      uploadUrl,
      publicUrl,
      key,
    };
  }

  buildPublicUrl(key: string): string {
    const normalizedKey = this.normalizeKey(key);
    return `${this.publicUrl}/${normalizedKey}`;
  }

  buildPublicUrls(keys: string[] = []): string[] {
    return keys.map((key) => this.buildPublicUrl(key));
  }

  /**
   * Ensure a storage key was issued to this user (via POST /uploads/presign)
   * for one of the allowed upload kinds. Prevents a user from attaching
   * another user's uploaded file (e.g. someone else's licence photo).
   */
  assertKeyOwnedBy(key: string, userId: string, allowedTypes: FileType[]): string {
    const normalizedKey = this.normalizeKey(key);

    if (normalizedKey.includes('..') || normalizedKey.includes('//')) {
      throw new BadRequestException('Invalid file key');
    }

    const owned = allowedTypes.some((type) => normalizedKey.startsWith(`${type}/${userId}/`));
    if (!owned) {
      throw new BadRequestException(
        'File key must be one you uploaded via /uploads/presign for this purpose',
      );
    }

    return normalizedKey;
  }

  private normalizeKey(key: string): string {
    const trimmedKey = key?.trim();
    if (!trimmedKey) {
      throw new BadRequestException('File key is required');
    }

    if (/^https?:\/\//i.test(trimmedKey)) {
      throw new BadRequestException('Expected a storage key, received a full URL');
    }

    return trimmedKey.replace(/^\/+/, '');
  }
}
