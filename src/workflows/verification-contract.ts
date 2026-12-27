import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const text = z.string().trim().min(1).max(512);
const path = text.refine((value) => value.startsWith("/"), "Use an absolute path");
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const stableTarget = z.object({
  provider: text, bot: text, targetThreadId: text.optional(), hostId: text, pluginId: text, installPath: path,
}).strict();
export const buildIdentity = z.object({ installedDigest: digest, revision: text }).strict();
export const jobTarget = stableTarget.extend({ installedDigest: digest.optional(), revision: text.optional() }).strict()
  .refine((value) => Boolean(value.installedDigest) === Boolean(value.revision), "Supply both build identity fields or neither");
export type JobTarget = z.infer<typeof jobTarget>;
export const verificationTarget = stableTarget.extend({ installedDigest: digest, revision: text }).strict();
export type VerificationTarget = z.infer<typeof verificationTarget>;
export const receiptInput = z.object({
  version: z.literal(1), target: verificationTarget, kind: z.enum(["local", "live"]),
  checkedAt: z.iso.datetime(), evidencePath: path, evidenceDigest: digest,
  description: text,
}).strict().refine((value) => value.kind !== "live" || Boolean(value.target.targetThreadId), "Live receipts need a target thread");
export const verificationStatus = z.enum(["plain", "unverified", "local", "live"]);
export type VerificationStatus = z.infer<typeof verificationStatus>;
export const verificationContract = defineRpcContract({
  verificationStatus: {
    input: z.object({ threadId: text }).strict(),
    output: z.object({ status: verificationStatus }).strict(),
    tags: () => ["verification"],
  },
});
