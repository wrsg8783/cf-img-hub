/**
 * 极简 S3 客户端：WebCrypto 手写 AWS SigV4 签名，path-style 寻址。
 * 不依赖 aws-sdk —— Workers 上体积、冷启动、供应链都更优。
 * 对象 key 已在 util.sanitizeName 白名单净化，encodeURIComponent 后与签名一致。
 */
import type { Env } from './types';

const enc = new TextEncoder();
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(data: ArrayBuffer | string): Promise<string> {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  return toHex(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
}

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}

function encodeKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}

export class S3Client {
  constructor(private env: Env) {}

  private endpoint(): string {
    return this.env.S3_ENDPOINT.replace(/\/+$/, '');
  }

  private async request(
    method: string,
    key: string,
    opts: { body?: ArrayBuffer; contentType?: string; extraHeaders?: Record<string, string>; range?: string } = {},
  ): Promise<Response> {
    const url = new URL(`${this.endpoint()}/${this.env.S3_BUCKET}/${encodeKey(key)}`);
    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = opts.body ? await sha256Hex(opts.body) : EMPTY_SHA256;

    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...(opts.contentType ? { 'content-type': opts.contentType } : {}),
      ...(opts.extraHeaders ?? {}),
    };
    const signedKeys = Object.keys(headers).map((h) => h.toLowerCase()).sort();
    const canonicalHeaders = signedKeys.map((k) => `${k}:${headers[k].trim()}\n`).join('');
    const signedHeaders = signedKeys.join(';');
    const canonicalRequest = [method, url.pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');

    const scope = `${dateStamp}/${this.env.S3_REGION}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');

    let keyBuf = await hmac(enc.encode('AWS4' + this.env.S3_SECRET_ACCESS_KEY), dateStamp);
    keyBuf = await hmac(keyBuf, this.env.S3_REGION);
    keyBuf = await hmac(keyBuf, 's3');
    keyBuf = await hmac(keyBuf, 'aws4_request');
    const signature = toHex(await hmac(keyBuf, stringToSign));

    const reqHeaders = new Headers();
    for (const [k, v] of Object.entries(headers)) {
      if (k !== 'host') reqHeaders.set(k, v); // Host 由 fetch 自动设置
    }
    reqHeaders.set('authorization', `AWS4-HMAC-SHA256 Credential=${this.env.S3_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`);
    if (opts.range) reqHeaders.set('range', opts.range);

    return fetch(url.toString(), { method, headers: reqHeaders, body: opts.body ?? undefined });
  }

  private async mustOk(res: Response, op: string, key: string): Promise<void> {
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new Error(`S3 ${op} ${key} -> ${res.status}: ${detail}`);
    }
  }

  async put(key: string, body: ArrayBuffer, contentType: string): Promise<void> {
    const res = await this.request('PUT', key, { body, contentType });
    await this.mustOk(res, 'PUT', key);
  }

  /** 返回原始响应（200/206/404），由调用方决定如何流式转发。 */
  async get(key: string, range?: string): Promise<Response> {
    return this.request('GET', key, { range });
  }

  async delete(key: string): Promise<void> {
    const res = await this.request('DELETE', key);
    if (!res.ok && res.status !== 404) await this.mustOk(res, 'DELETE', key);
  }

  /** 服务端复制（不经过 Worker 内存），用于管理员改日期/孩子名时跨目录迁移。 */
  async copy(srcKey: string, destKey: string): Promise<void> {
    const res = await this.request('PUT', destKey, {
      extraHeaders: { 'x-amz-copy-source': `/${this.env.S3_BUCKET}/${encodeKey(srcKey)}` },
    });
    await this.mustOk(res, 'COPY', `${srcKey} -> ${destKey}`);
  }
}