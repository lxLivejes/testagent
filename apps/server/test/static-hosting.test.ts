import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Kysely } from 'kysely';
import type { Database } from '@testagent/db';
import { buildApp } from '../src/app';

/**
 * 静态托管与压缩契约：
 * - 带 hash 的 assets 长缓存，index.html 每次回源校验；
 * - 缺失静态资源必须 404，不能回退成 HTML（否则旧页面拿到 MIME 错误）；
 * - 页面导航才回退 index.html；
 * - 文本/JSON 响应按 Accept-Encoding 压缩。
 */
describe('静态托管与压缩', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let webDist: string;

  beforeAll(async () => {
    webDist = await fs.mkdtemp(path.join(os.tmpdir(), 'testagent-web-'));
    await fs.mkdir(path.join(webDist, 'assets'));
    await fs.writeFile(path.join(webDist, 'index.html'), '<!doctype html><div id="root"></div>');
    // 超过压缩阈值（1024B），且内容高度可压缩
    await fs.writeFile(path.join(webDist, 'assets', 'app-abc123.js'), 'x'.repeat(4096));

    app = await buildApp({
      db: {} as unknown as Kysely<Database>,
      logger: false,
      webDist,
    });
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(webDist, { recursive: true, force: true });
  });

  it('带 hash 的静态资源返回 immutable 长缓存', async () => {
    const res = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('index.html 返回 no-cache', async () => {
    const res = await app.inject({ method: 'GET', url: '/index.html' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  it('页面导航（Accept: text/html）回退 index.html', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/cases',
      headers: { accept: 'text/html' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('id="root"');
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  it('缺失静态资源返回 404，不回退 HTML', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/assets/app-missing.js',
      headers: { accept: '*/*' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ success: false, error: 'NOT_FOUND' });
  });

  it('按 Accept-Encoding 压缩静态资源', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/assets/app-abc123.js',
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers['content-length']).toBeUndefined();
  });
});
