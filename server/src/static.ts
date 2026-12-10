/**
 * 빌드된 게임 화면(client/dist)을 게임 서버와 같은 주소에서 내보낸다.
 * 주소 하나(터널 하나, 클라우드 서비스 하나)만 열면 폰에서 바로 들어와 플레이할 수 있다.
 *
 * - 텍스트 파일(js·css·html 등)은 brotli/gzip으로 한 번 압축해 메모리에 두고 재사용한다
 *   (번들이 760KB → 약 200KB, 모바일 데이터로 첫 접속이 빨라진다).
 * - 압축은 스레드 풀에서 비동기로 돌려 게임 틱을 막지 않고, 서버 시작 때 미리 해 둔다.
 * - 파일이 바뀌면(다시 빌드) 크기·수정 시각으로 알아채고 새로 읽는다.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlib, gzip } from "node:zlib";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".glb": "model/gltf-binary",
  ".wasm": "application/wasm",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".svg", ".json", ".webmanifest", ".txt", ".wasm"]);

interface Loaded {
  version: string;
  type: string;
  raw: Buffer;
  br?: Buffer;
  gz?: Buffer;
}

type Next = (err?: unknown) => void;

export function serveClient(root: string) {
  const base = path.resolve(root);
  const cache = new Map<string, Promise<Loaded>>();

  async function load(file: string, size: number, mtimeMs: number): Promise<Loaded> {
    const version = `${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}`;
    const cached = cache.get(file);
    if (cached) {
      const hit = await cached.catch(() => null);
      if (hit && hit.version === version) return hit;
    }
    const pending = (async (): Promise<Loaded> => {
      const ext = path.extname(file).toLowerCase();
      const raw = await readFile(file);
      const loaded: Loaded = { version, type: TYPES[ext] ?? "application/octet-stream", raw };
      if (COMPRESSIBLE.has(ext) && raw.length > 1024) {
        const [br, gz] = await Promise.all([
          brotliAsync(raw, { params: { [zlib.BROTLI_PARAM_QUALITY]: 10, [zlib.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
          gzipAsync(raw, { level: 9 }),
        ]);
        if (br.length < raw.length) loaded.br = br;
        if (gz.length < raw.length) loaded.gz = gz;
      }
      return loaded;
    })();
    cache.set(file, pending);
    pending.catch(() => cache.delete(file));
    return pending;
  }

  /** 요청 경로 → dist 안의 실제 파일 (밖으로 나가는 경로는 거절) */
  function resolve(url: string | undefined): string | null {
    let rel: string;
    try {
      rel = decodeURIComponent(new URL(url ?? "/", "http://localhost").pathname);
    } catch {
      return null;
    }
    if (rel.includes("\0")) return null;
    if (rel.endsWith("/")) rel += "index.html";
    const file = path.join(base, rel);
    return file.startsWith(base + path.sep) ? file : null;
  }

  const handler = async (req: IncomingMessage, res: ServerResponse, next: Next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const file = resolve(req.url);
    if (!file) return next();

    let loaded: Loaded;
    try {
      const info = await stat(file);
      if (!info.isFile()) return next();
      loaded = await load(file, info.size, info.mtimeMs);
    } catch {
      return next();
    }

    const accept = String(req.headers["accept-encoding"] ?? "");
    let body = loaded.raw;
    let encoding: "br" | "gzip" | null = null;
    if (loaded.br && /\bbr\b/.test(accept)) {
      body = loaded.br;
      encoding = "br";
    } else if (loaded.gz && /\bgzip\b/.test(accept)) {
      body = loaded.gz;
      encoding = "gzip";
    }

    // 해시가 붙은 빌드 산출물은 내용이 바뀌면 이름도 바뀌므로 오래 캐시하고, 나머지는 매번 확인한다
    const rel = path.relative(base, file).split(path.sep).join("/");
    const immutable = rel.startsWith("assets/");
    const etag = `"${loaded.version}${encoding ? `-${encoding}` : ""}"`;

    res.setHeader("Content-Type", loaded.type);
    res.setHeader("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "no-cache");
    res.setHeader("ETag", etag);
    if (loaded.br || loaded.gz) res.setHeader("Vary", "Accept-Encoding");

    if (req.headers["if-none-match"] === etag) {
      res.statusCode = 304;
      res.end();
      return;
    }
    if (encoding) res.setHeader("Content-Encoding", encoding);
    res.setHeader("Content-Length", body.length);
    res.statusCode = 200;
    res.end(req.method === "HEAD" ? undefined : body);
  };

  /** 서버 시작 때 미리 읽고 압축해 둔다 (첫 접속자가 기다리지 않게) */
  async function warm(dir = base): Promise<number> {
    let count = 0;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) count += await warm(full);
      else if (entry.isFile()) {
        const info = await stat(full);
        await load(full, info.size, info.mtimeMs);
        count++;
      }
    }
    return count;
  }

  return { handler, warm };
}
