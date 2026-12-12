import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../../config/env.js";

const client = new S3Client({
  region: "auto",
  endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

export function assetKey(workspaceId: string, assetId: string, extension: string): string {
  return `workspaces/${workspaceId}/assets/${assetId}${extension}`;
}

export function deliverableKey(workspaceId: string, deliverableId: string, extension: string): string {
  return `workspaces/${workspaceId}/deliverables/${deliverableId}${extension}`;
}

export function signedUploadUrl(key: string, contentType: string, expiresInSeconds: number): Promise<string> {
  return getSignedUrl(client, new PutObjectCommand({ Bucket: env.R2_BUCKET, Key: key, ContentType: contentType }), {
    expiresIn: expiresInSeconds,
  });
}

export function signedDownloadUrl(key: string, expiresInSeconds: number, downloadName?: string): Promise<string> {
  const disposition = downloadName
    ? `attachment; filename*=UTF-8''${encodeURIComponent(downloadName.replace(/[\\/\r\n]/g, "_"))}`
    : undefined;
  return getSignedUrl(client, new GetObjectCommand({
    Bucket: env.R2_BUCKET,
    Key: key,
    ...(disposition ? { ResponseContentDisposition: disposition } : {}),
  }), {
    expiresIn: expiresInSeconds,
  });
}

export async function headObject(key: string): Promise<{ size: number; contentType: string | null } | null> {
  try {
    const result = await client.send(new HeadObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
    return { size: Number(result.ContentLength ?? 0), contentType: result.ContentType ?? null };
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404) return null;
    throw err;
  }
}

export async function getObjectBytes(key: string): Promise<Buffer> {
  const result = await client.send(new GetObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
  if (!result.Body) throw new Error(`Objeto vacio: ${key}`);
  return Buffer.from(await result.Body.transformToByteArray());
}

export async function getObjectHead(key: string, bytes: number): Promise<Buffer> {
  const result = await client.send(new GetObjectCommand({ Bucket: env.R2_BUCKET, Key: key, Range: `bytes=0-${bytes - 1}` }));
  if (!result.Body) throw new Error(`Objeto vacio: ${key}`);
  return Buffer.from(await result.Body.transformToByteArray());
}

export async function putObject(key: string, body: Buffer | Uint8Array, contentType: string): Promise<void> {
  await client.send(new PutObjectCommand({ Bucket: env.R2_BUCKET, Key: key, Body: body, ContentType: contentType }));
}

export async function deleteObjects(keys: string[]): Promise<void> {
  const unique = [...new Set(keys)];
  for (let index = 0; index < unique.length; index += 1000) {
    const chunk = unique.slice(index, index + 1000);
    await client.send(
      new DeleteObjectsCommand({
        Bucket: env.R2_BUCKET,
        Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
      }),
    );
  }
}
