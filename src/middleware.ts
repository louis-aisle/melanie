import { defineMiddleware } from 'astro:middleware';
import { isLoggedIn } from './lib/auth';

export const onRequest = defineMiddleware((ctx, next) => {
  const p = ctx.url.pathname;
  if (p.startsWith('/admin') && p !== '/admin/connexion' && !isLoggedIn(ctx.cookies)) {
    return ctx.redirect('/admin/connexion');
  }
  return next();
});
