import { UploadsService } from '../uploads/uploads.service';

/** A real UploadsService with fake R2 config, for unit tests. */
export const makeUploadsService = () =>
  new UploadsService({
    get: (key: string) =>
      ({
        R2_ENDPOINT: 'https://test-account.r2.cloudflarestorage.com',
        R2_ACCESS_KEY: 'key',
        R2_SECRET_KEY: 'secret',
        R2_BUCKET_NAME: 'bucket',
        R2_PUBLIC_URL: 'https://cdn.example.com',
      })[key],
  } as any);
