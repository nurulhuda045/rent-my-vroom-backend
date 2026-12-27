import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomBytes } from 'crypto';
import {
  ALLOWED_CONTENT_TYPES,
  CONTENT_TYPE_EXTENSIONS,
  FileType,
  GetPresignedUrlDto,
} from './dto/uploads.dto';

/** How long an admin's link to a licence photo or selfie works. */
export const KYC_LINK_SECONDS = 15 * 60;

@Injectable()
export class UploadsService {
  private s3Client: S3Client;
  private bucketName: string;
  /** Bucket for licence photos and selfies; private when R2_KYC_BUCKET_NAME is set. */
  private kycBucketName: string;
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
    this.kycBucketName = this.config.get<string>('R2_KYC_BUCKET_NAME')?.trim() || this.bucketName;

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
      Bucket: this.bucketFor(dto.fileType),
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

  /** Identity documents go to the KYC bucket; vehicle photos stay public. */
  private bucketFor(fileType: FileType | string): string {
    return fileType === FileType.LICENSE || fileType === FileType.HOLDER_PHOTO
      ? this.kycBucketName
      : this.bucketName;
  }

  /**
   * A short-lived link to a licence photo or selfie, from the URL stored on
   * the KYC record. Works whether the KYC bucket is private or not, so admins
   * never need the permanent public address. Returns null for anything that
   * isn't a KYC upload.
   */
  async signedKycUrl(storedUrl: string | null | undefined): Promise<string | null> {
    if (!storedUrl) return null;
    const match = /(?:^|\/)((?:license|holder-photo)\/[0-9a-f-]{36}\/[A-Za-z0-9.-]+)$/.exec(
      storedUrl.split('?')[0],
    );
    if (!match) return null;
    const command = new GetObjectCommand({ Bucket: this.kycBucketName, Key: match[1] });
    return getSignedUrl(this.s3Client, command, { expiresIn: KYC_LINK_SECONDS });
  }

  /** Swap a KYC record's stored image URLs for short-lived signed links. */
  async withSignedKycImages<
    T extends { licenseImageUrl?: string | null; holderPhotoUrl?: string | null },
  >(kyc: T): Promise<T> {
    if (!kyc) return kyc;
    const [licenseImageUrl, holderPhotoUrl] = await Promise.all([
      this.signedKycUrl(kyc.licenseImageUrl),
      this.signedKycUrl(kyc.holderPhotoUrl),
    ]);
    return {
      ...kyc,
      ...('licenseImageUrl' in kyc ? { licenseImageUrl } : {}),
      ...('holderPhotoUrl' in kyc ? { holderPhotoUrl } : {}),
    };
  }

  /** Swap a user's legacy licence photo URL (User.licenseUrl) for a signed link. */
  async withSignedLicenseUrl<T extends { licenseUrl?: string | null }>(user: T): Promise<T> {
    if (!user || !('licenseUrl' in user)) return user;
    return { ...user, licenseUrl: await this.signedKycUrl(user.licenseUrl) };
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
