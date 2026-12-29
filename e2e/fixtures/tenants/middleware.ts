import { next, type PageMiddleware } from "borgo-framework";

export const matcher = ["/account"];

export const middleware: PageMiddleware = (_request, { tenant }) => next({ headers: { "X-Seen-By": tenant.id } });
