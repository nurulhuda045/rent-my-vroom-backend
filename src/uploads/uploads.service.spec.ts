import { BadRequestException } from '@nestjs/common';
import { UploadsService } from './uploads.service';
import { FileType } from './dto/uploads.dto';

describe('UploadsService', () => {
  const makeService = () => {
    const config = {
      get: (key: string) => {
        const map: Record<string, string> = {
          R2_ENDPOINT: 'https://test-account.r2.cloudflarestorage.com',
          R2_ACCESS_KEY: 'key',
          R2_SECRET_KEY: 'secret',
          R2_BUCKET_NAME: 'bucket',
          R2_PUBLIC_URL: 'https://cdn.example.com',
        };

        return map[key];
      },
    } as any;

    return new UploadsService(config);
  };

  it('builds a normalized public url from key', () => {
    const service = makeService();

    expect(service.buildPublicUrl('/vehicle-image/1/file.jpg')).toBe(
      'https://cdn.example.com/vehicle-image/1/file.jpg',
    );
  });

  it('builds a list of public urls from keys', () => {
    const service = makeService();

    expect(service.buildPublicUrls(['license/2/doc.jpg', '/vehicle-image/2/one.png'])).toEqual([
      'https://cdn.example.com/license/2/doc.jpg',
      'https://cdn.example.com/vehicle-image/2/one.png',
    ]);
  });

  it('throws when key is empty', () => {
    const service = makeService();

    expect(() => service.buildPublicUrl('   ')).toThrow(BadRequestException);
  });

  it('throws when full URL is provided instead of object key', () => {
    const service = makeService();

    expect(() => service.buildPublicUrl('https://example.com/file.jpg')).toThrow(
      BadRequestException,
    );
  });
});

describe('UploadsService upload rules', () => {
  const service = new UploadsService({
    get: (key: string) =>
      ({
        R2_ENDPOINT: 'https://test-account.r2.cloudflarestorage.com',
        R2_ACCESS_KEY: 'key',
        R2_SECRET_KEY: 'secret',
        R2_BUCKET_NAME: 'bucket',
        R2_PUBLIC_URL: 'https://cdn.example.com',
      })[key],
  } as any);

  it('accepts a key issued to the same user', () => {
    expect(service.assertKeyOwnedBy('license/u1/a.jpg', 'u1', [FileType.LICENSE])).toBe(
      'license/u1/a.jpg',
    );
  });

  it("rejects another user's key, the wrong type and path tricks", () => {
    expect(() => service.assertKeyOwnedBy('license/u2/a.jpg', 'u1', [FileType.LICENSE])).toThrow(
      BadRequestException,
    );
    expect(() =>
      service.assertKeyOwnedBy('vehicle-image/u1/a.jpg', 'u1', [FileType.LICENSE]),
    ).toThrow(BadRequestException);
    expect(() =>
      service.assertKeyOwnedBy('license/u1/../u2/a.jpg', 'u1', [FileType.LICENSE]),
    ).toThrow(BadRequestException);
  });

  it('refuses content types not allowed for the upload kind', async () => {
    await expect(
      service.getPresignedUrl('u1', {
        fileName: 'x.pdf',
        contentType: 'application/pdf',
        fileType: FileType.VEHICLE_IMAGE,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('derives the extension from the content type, not the file name', async () => {
    const { key } = await service.getPresignedUrl('u1', {
      fileName: 'evil.html',
      contentType: 'image/png',
      fileType: FileType.HOLDER_PHOTO,
    });
    expect(key).toMatch(/^holder-photo\/u1\/\d+-[0-9a-f]{16}\.png$/);
  });
});
