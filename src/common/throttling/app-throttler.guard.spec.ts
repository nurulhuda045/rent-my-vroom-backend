import { ExecutionContext } from '@nestjs/common';
import {
  CLIENT_IP_HEADER,
  PROXY_KEY_HEADER,
  ThrottleBySubject,
  resolveClientIp,
  skipUnlessSubjectThrottled,
  subjectTracker,
} from './app-throttler.guard';

const KEY = 'portal-secret-0123456789abcdef0123456789';

class Routes {
  @ThrottleBySubject('phone', { limit: 5, ttl: 60000 })
  sendOtp() {}

  plain() {}
}

const contextFor = (handler: () => void) =>
  ({ getHandler: () => handler, getClass: () => Routes }) as unknown as ExecutionContext;

describe('resolveClientIp', () => {
  const original = process.env.TRUSTED_PROXY_KEY;
  afterEach(() => {
    process.env.TRUSTED_PROXY_KEY = original;
  });

  it('uses the socket/proxy IP by default', () => {
    expect(resolveClientIp({ ip: '10.0.0.5', headers: {} })).toBe('10.0.0.5');
  });

  it('ignores the client IP header without the trusted key', () => {
    process.env.TRUSTED_PROXY_KEY = KEY;
    const req = { ip: '10.0.0.5', headers: { [CLIENT_IP_HEADER]: '203.0.113.7' } };
    expect(resolveClientIp(req)).toBe('10.0.0.5');
  });

  it('ignores the header when the key is wrong', () => {
    process.env.TRUSTED_PROXY_KEY = KEY;
    const req = {
      ip: '10.0.0.5',
      headers: { [PROXY_KEY_HEADER]: 'guess', [CLIENT_IP_HEADER]: '203.0.113.7' },
    };
    expect(resolveClientIp(req)).toBe('10.0.0.5');
  });

  it('ignores the header when no key is configured', () => {
    delete process.env.TRUSTED_PROXY_KEY;
    const req = {
      ip: '10.0.0.5',
      headers: { [PROXY_KEY_HEADER]: '', [CLIENT_IP_HEADER]: '203.0.113.7' },
    };
    expect(resolveClientIp(req)).toBe('10.0.0.5');
  });

  it("uses the portal's forwarded IP when the key matches", () => {
    process.env.TRUSTED_PROXY_KEY = KEY;
    const req = {
      ip: '10.0.0.5',
      headers: { [PROXY_KEY_HEADER]: KEY, [CLIENT_IP_HEADER]: '2001:db8::1' },
    };
    expect(resolveClientIp(req)).toBe('2001:db8::1');
  });

  it('falls back when the forwarded value is not an IP', () => {
    process.env.TRUSTED_PROXY_KEY = KEY;
    const req = {
      ip: '10.0.0.5',
      headers: { [PROXY_KEY_HEADER]: KEY, [CLIENT_IP_HEADER]: '203.0.113.7, 10.0.0.1' },
    };
    expect(resolveClientIp(req)).toBe('10.0.0.5');
  });
});

describe('subject throttling', () => {
  const routes = new Routes();

  it('only runs on routes that opt in', () => {
    expect(skipUnlessSubjectThrottled(contextFor(routes.sendOtp))).toBe(false);
    expect(skipUnlessSubjectThrottled(contextFor(routes.plain))).toBe(true);
  });

  it('counts the same phone together and different phones apart, whatever the IP', () => {
    const ctx = contextFor(routes.sendOtp);
    const a1 = subjectTracker({ ip: '1.1.1.1', body: { phone: '+919800000001' } }, ctx);
    const a2 = subjectTracker({ ip: '2.2.2.2', body: { phone: ' +919800000001 ' } }, ctx);
    const b = subjectTracker({ ip: '1.1.1.1', body: { phone: '+919800000002' } }, ctx);
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
    expect(a1).not.toContain('+9198');
  });

  it('counts a missing phone per IP', () => {
    const ctx = contextFor(routes.sendOtp);
    expect(subjectTracker({ ip: '1.1.1.1', headers: {}, body: {} }, ctx)).toBe(
      'phone:missing:1.1.1.1',
    );
  });
});
