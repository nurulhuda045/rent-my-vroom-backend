import { createHash, timingSafeEqual } from 'crypto';
import { isIP } from 'net';
import { ExecutionContext, Injectable, SetMetadata, applyDecorators } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate limiting for Routrip.
 *
 * Two throttlers run on every request:
 *
 * - `default` counts per client IP. Behind Render's load balancer the IP comes
 *   from `trust proxy` (TRUST_PROXY). A trusted server-side caller such as the
 *   merchant portal, which reaches the API from one address for all of its
 *   users, can pass each user's own IP in `X-Routrip-Client-Ip` together with
 *   the shared secret `X-Routrip-Proxy-Key` (= TRUSTED_PROXY_KEY). Without a
 *   matching key the header is ignored, so nobody can pick their own bucket.
 *
 * - `subject` counts per account identifier from the request body (the phone
 *   number on the OTP routes, the refresh token on /auth/refresh). It only runs
 *   on routes marked with `@ThrottleBySubject`. This is what actually protects
 *   a phone number from code spam and guessing, wherever the requests come
 *   from, so the per-IP caps on those routes can stay loose enough for a shared
 *   address (the portal, mobile carrier NAT).
 */

export const PROXY_KEY_HEADER = 'x-routrip-proxy-key';
export const CLIENT_IP_HEADER = 'x-routrip-client-ip';
export const SUBJECT_THROTTLER = 'subject';

const SUBJECT_FIELD_KEY = 'routrip:throttle-subject-field';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function proxyKeyMatches(provided: unknown): boolean {
  const expected = process.env.TRUSTED_PROXY_KEY?.trim();
  if (!expected || typeof provided !== 'string' || !provided) return false;
  // Compare digests so the comparison is constant-time and length-independent.
  return timingSafeEqual(
    Buffer.from(sha256(provided), 'hex'),
    Buffer.from(sha256(expected), 'hex'),
  );
}

function headerValue(req: Record<string, any>, name: string): string | undefined {
  const raw = req.headers?.[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

/** The IP to count a request against (see file comment). */
export function resolveClientIp(req: Record<string, any>): string {
  if (proxyKeyMatches(headerValue(req, PROXY_KEY_HEADER))) {
    const forwarded = headerValue(req, CLIENT_IP_HEADER)?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

/** Tracker for the `subject` throttler: a hash of the named body field. */
export function subjectTracker(req: Record<string, any>, context: ExecutionContext): string {
  const field: string | undefined = Reflect.getMetadata(SUBJECT_FIELD_KEY, context.getHandler());
  const raw = field ? req.body?.[field] : undefined;
  if (typeof raw === 'string' && raw.trim()) {
    return `${field}:${sha256(raw.trim().toLowerCase())}`;
  }
  // Missing or malformed: validation rejects it later; count it per IP.
  return `${field ?? 'none'}:missing:${resolveClientIp(req)}`;
}

/** Skip the `subject` throttler on routes that don't opt in. */
export function skipUnlessSubjectThrottled(context: ExecutionContext): boolean {
  return !Reflect.getMetadata(SUBJECT_FIELD_KEY, context.getHandler());
}

/**
 * Limit a route per account identifier (a body field) as well as per IP.
 * `perSubject` applies to the identifier; `perIp`, when given, replaces the
 * global per-IP limit on this route.
 */
export function ThrottleBySubject(
  field: string,
  perSubject: { limit: number; ttl: number },
  perIp?: { limit: number; ttl: number },
) {
  return applyDecorators(
    SetMetadata(SUBJECT_FIELD_KEY, field),
    Throttle({
      [SUBJECT_THROTTLER]: { ...perSubject, getTracker: subjectTracker },
      ...(perIp ? { default: perIp } : {}),
    }),
  );
}

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return resolveClientIp(req);
  }
}
