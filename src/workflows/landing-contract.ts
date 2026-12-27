import { z } from "zod";

export const landingPrefix = "landing:v1:";
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const proof = z.object({
  buildPath: z.string().startsWith("/"), buildDigest: digest, commitSha: sha,
  verifiedAt: z.iso.datetime(), undoHandle: z.string().startsWith("/"),
}).strict();
export const landingRecord = z.object({
  threadId: z.string().min(1), hostId: z.string(), revision: digest, path: z.string(),
  state: z.enum(["approved", "integrating", "testing", "installing", "verified_live", "rolled_back", "superseded", "failed"]),
  started: z.number(), commitSha: sha.optional(), undoHandle: z.string().optional(),
  proof: proof.optional(), error: z.string().optional(), replacedBy: z.string().optional(),
}).strict().refine(r => r.state !== "verified_live" ||
  (r.proof && r.proof.buildPath === r.path && r.proof.commitSha === r.commitSha && r.proof.undoHandle === r.undoHandle))
  .refine(r => r.state !== "superseded" || !!r.replacedBy);
export type Landing = z.infer<typeof landingRecord>;
export const landingKey = (id: string, revision: string) => landingPrefix + id + ":" + revision;

export async function shippedState(
  kv: { get(key: string): Promise<unknown> }, id: string,
  target: { hostId: string; pluginId: string; installPath: string },
  review: { stage: string; localGate?: boolean; packet?: { revision: string; hostId: string } } | null,
) {
  if (!review?.localGate || review.stage !== "passed" || !review.packet ||
      review.packet.hostId !== target.hostId || target.pluginId !== "running-threads-plus") return;
  const revision = review.packet.revision;
  const r = landingRecord.safeParse(await kv.get(landingKey(id, revision))).data;
  if (r && r.threadId === id && r.revision === revision && r.hostId === target.hostId &&
      r.path === target.installPath && (r.state === "verified_live" || r.state === "superseded")) return r.state;
}
