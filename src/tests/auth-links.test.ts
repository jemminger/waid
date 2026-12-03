import { describe, it, expect, vi } from 'vitest';

vi.mock('#lib/firebase.ts', () => ({ getFirebaseAuth: () => ({}) }));
vi.mock('#lib/sync-settings.ts', () => ({ getSyncEmail: vi.fn(), setSyncEmail: vi.fn() }));

const { extractSignInLink } = await import('#lib/auth.ts');

const SIGN_IN_LINK =
  'https://waid-19eea.web.app/auth-callback?apiKey=k&oobCode=abc&mode=signIn&continueUrl=https%3A%2F%2Fwaid-19eea.web.app%2Fauth-callback';

describe('extractSignInLink', () => {
  it('unwraps the link from the waid:// redirect without double-decoding it', () => {
    const url = 'waid://auth-callback?link=' + encodeURIComponent(SIGN_IN_LINK);
    expect(extractSignInLink(url)).toBe(SIGN_IN_LINK);
  });

  it('returns an https App Link URL as-is', () => {
    expect(extractSignInLink(SIGN_IN_LINK)).toBe(SIGN_IN_LINK);
  });

  it('ignores unrelated URLs', () => {
    expect(extractSignInLink('waid://something-else')).toBeNull();
    expect(extractSignInLink('https://example.com/auth-callback?oobCode=x')).toBeNull();
    expect(extractSignInLink('waid://auth-callback')).toBeNull();
  });
});
