import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { autoApprovalReceipt, autonomyMode, policyRule, policyState, setModeInput } from "./autonomy-policy-contract";

const target = z.object({ id: z.string().min(1).max(100) }).strict();
export const autonomyContract = defineRpcContract({
  getAutonomy: {
    input: z.null(),
    output: z.object({
      mode: autonomyMode, policy: policyState, rules: z.array(policyRule), receipts: z.array(autoApprovalReceipt),
    }).strict(),
    tags: () => ["autonomy"],
  },
  setAutonomyMode: { input: setModeInput, output: policyState },
  revokeAutonomyRule: { input: target, output: z.object({ revoked: z.boolean() }) },
  revokeAutonomyReceipt: {
    input: target,
    output: z.object({ status: z.enum(["revoked", "already_revoked", "not_revocable", "not_found"]) }),
  },
});
