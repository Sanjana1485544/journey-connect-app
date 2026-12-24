import http from 'node:http';

export class HttpError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
export type Ctx = { req: http.IncomingMessage; params: Record<string, string>; query: URLSearchParams; body: any; userId: string; userName: string };
type Handler = (c: Ctx) => Promise<unknown> | unknown;
type Route = { method: string; parts: string[]; open: boolean; handler: Handler };

export async function readBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'too_large', 'Request body is too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}
export function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': buf.length, ...headers });
  res.end(buf);
}

export class Router {
  private routes: Route[] = [];
  private authenticate: (req: http.IncomingMessage) => { sub: string; name: string } | null;
  constructor(authenticate: Router['authenticate']) { this.authenticate = authenticate; }
  /** `open` routes skip the login check. */
  on(method: string, path: string, handler: Handler, open = false) {
    this.routes.push({ method, parts: path.split('/').slice(1), open, handler });
  }
  async handle(req: http.IncomingMessage): Promise<unknown> {
    const url = new URL(req.url!, 'http://local');
    const parts = url.pathname.split('/').slice(1);
    for (const r of this.routes) {
      if (r.method !== req.method || r.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      if (!r.parts.every((p, i) => (p[0] === ':' ? ((params[p.slice(1)] = parts[i]), true) : p === parts[i]))) continue;
      const who = this.authenticate(req);
      if (!who && !r.open) throw new HttpError(401, 'unauthorized', 'Please sign in');
      const raw = req.method === 'GET' ? '' : (await readBody(req)).toString();
      let body: any = {};
      if (raw) try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'bad_json', 'Body is not valid JSON'); }
      if (body === null || typeof body !== 'object') throw new HttpError(400, 'bad_json', 'Body must be a JSON object');
      return r.handler({ req, params, query: url.searchParams, body, userId: who?.sub ?? '', userName: who?.name ?? '' });
    }
    throw new HttpError(404, 'not_found', 'No such endpoint');
  }
}
