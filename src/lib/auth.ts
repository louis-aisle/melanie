// Session du back-office : un mot de passe unique (ADMIN_PASSWORD), cookie signé HMAC.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AstroCookies } from 'astro';

const COOKIE = 'bo_session';
const DUREE = 60 * 60 * 24 * 7; // 7 jours

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s && process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET manquant');
  return s || 'dev-secret-a-changer';
}

function sign(v: string): string {
  return createHmac('sha256', secret()).update(v).digest('base64url');
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function checkPassword(pw: string): boolean {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return false;
  return same(sign(pw), sign(expected));
}

export function login(cookies: AstroCookies, secure: boolean): void {
  const exp = String(Math.floor(Date.now() / 1000) + DUREE);
  cookies.set(COOKIE, `${exp}.${sign(exp)}`, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: DUREE,
  });
}

export function logout(cookies: AstroCookies): void {
  cookies.delete(COOKIE, { path: '/' });
}

export function isLoggedIn(cookies: AstroCookies): boolean {
  const v = cookies.get(COOKIE)?.value;
  if (!v) return false;
  const [exp, sig] = v.split('.');
  if (!exp || !sig || !same(sig, sign(exp))) return false;
  return Number(exp) > Date.now() / 1000;
}
