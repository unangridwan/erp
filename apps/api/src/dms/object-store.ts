import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";

/** Penyimpanan objek untuk isi file (S3, MinIO, Cloudflare R2, Wasabi, dsb.). */
export interface ObjectStore {
  put(key: string, data: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Ukuran objek, atau null bila tidak ada. */
  size(key: string): Promise<number | null>;
  delete(keys: string[]): Promise<void>;
  /** Cek bucket terjangkau (readiness). */
  ping(): Promise<void>;
}

export type StorageConfig =
  | { driver: "db" }
  | {
      driver: "s3";
      endpoint: string | null;
      region: string;
      bucket: string;
      accessKey: string;
      secretKey: string;
      forcePathStyle: boolean;
      prefix: string;
    };

/** Baca konfigurasi penyimpanan dari env; driver `s3` tanpa bucket/kunci ditolak saat start. */
export function storageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const driver = (env.STORAGE_DRIVER || "db").toLowerCase();
  if (driver === "db") return { driver: "db" };
  if (driver !== "s3") throw new Error(`STORAGE_DRIVER tidak dikenal: ${driver} (pakai "db" atau "s3")`);
  const missing = ["S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`STORAGE_DRIVER=s3 butuh ${missing.join(", ")}`);
  const prefix = env.S3_PREFIX ?? "dms/";
  return {
    driver: "s3",
    endpoint: env.S3_ENDPOINT || null,
    region: env.S3_REGION || "auto",
    bucket: env.S3_BUCKET!,
    accessKey: env.S3_ACCESS_KEY!,
    secretKey: env.S3_SECRET_KEY!,
    forcePathStyle: ["1", "true", "yes"].includes((env.S3_FORCE_PATH_STYLE ?? "").toLowerCase()),
    prefix: prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix,
  };
}

export class S3ObjectStore implements ObjectStore {
  private readonly client: S3Client;

  constructor(private readonly cfg: Extract<StorageConfig, { driver: "s3" }>) {
    this.client = new S3Client({
      region: cfg.region,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
      forcePathStyle: cfg.forcePathStyle,
      credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
      // Kirim/validasi checksum hanya bila diminta: sebagian layanan S3-compatible belum mendukung checksum CRC baru.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }

  async put(key: string, data: Buffer, mime: string) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        Body: data,
        ContentType: mime,
        ContentLength: data.length,
        ContentMD5: createHash("md5").update(data).digest("base64"),
      }),
    );
  }

  async get(key: string) {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async size(key: string) {
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
      return res.ContentLength ?? 0;
    } catch (e) {
      const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404) return null;
      throw e;
    }
  }

  async delete(keys: string[]) {
    for (let i = 0; i < keys.length; i += 1000) {
      const chunk = keys.slice(i, i + 1000);
      if (!chunk.length) continue;
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.cfg.bucket,
          Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
        }),
      );
    }
  }

  async ping() {
    await this.client.send(new HeadBucketCommand({ Bucket: this.cfg.bucket }));
  }

  close() {
    this.client.destroy();
  }
}

/** Penyimpanan objek di memori (test). */
export class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, { data: Buffer; mime: string }>();
  async put(key: string, data: Buffer, mime: string) {
    this.objects.set(key, { data: Buffer.from(data), mime });
  }
  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) throw Object.assign(new Error(`NoSuchKey: ${key}`), { $metadata: { httpStatusCode: 404 } });
    return o.data;
  }
  async size(key: string) {
    return this.objects.get(key)?.data.length ?? null;
  }
  async delete(keys: string[]) {
    for (const k of keys) this.objects.delete(k);
  }
  async ping() {}
}

/** Kunci objek blob: per tenant & sha256, sehingga unggah ulang isi yang sama idempoten. */
export const blobKey = (prefix: string, tenantId: string, sha256: string) => `${prefix}${tenantId}/${sha256}`;
