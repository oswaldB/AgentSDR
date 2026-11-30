import "server-only";

import { S3Client } from "@aws-sdk/client-s3";
import type { PlatformCredentials } from "./catalog";

/** Pure builders from stored credentials to the shapes each SDK wants. */
export function r2Client(credentials: PlatformCredentials["r2"]): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: `https://${credentials.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    },
  });
}
