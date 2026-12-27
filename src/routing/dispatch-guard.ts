import { PluginCliError, type BbPluginApi, type PluginCliContext } from "@get-bb/plugin-sdk";
import { dirname, isAbsolute, resolve } from "node:path";

export async function readBrief(bb: BbPluginApi, file: string, ctx: PluginCliContext) {
  if (!isAbsolute(file) && !ctx.cwd) throw new PluginCliError("Pass an absolute brief path.", { code: "absolute_path_required" });
  if (!ctx.threadId) throw new PluginCliError("A brief file requires a calling thread to identify its machine.", { code: "brief_host_unknown" });
  const caller = await bb.sdk.threads.get({ threadId: ctx.threadId, signal: ctx.signal });
  if (!caller.environmentId) throw new PluginCliError("Cannot identify the brief's machine.", { code: "brief_host_unknown" });
  const environment = await bb.sdk.environments.get({ environmentId: caller.environmentId, signal: ctx.signal });
  if (!environment.hostId) throw new PluginCliError("Cannot identify the brief's machine.", { code: "brief_host_unknown" });
  const path = isAbsolute(file) ? file : resolve(ctx.cwd!, file);
  let result: Awaited<ReturnType<BbPluginApi["sdk"]["files"]["read"]>>;
  try {
    result = await bb.sdk.files.read({ path, rootPath: dirname(path), hostId: environment.hostId, signal: ctx.signal });
  } catch {
    throw new PluginCliError(`Cannot read brief at ${path}.`, { code: "brief_unreadable", hint: "Create the file on the calling thread's machine before spawning." });
  }
  if (result.contentEncoding !== "utf8" || result.sizeBytes > 64 * 1024 || !result.content.trim()) {
    throw new PluginCliError("The brief must be nonempty UTF-8 text up to 64 KB.", { code: "invalid_brief" });
  }
  return result.content;
}

/** Only check an unambiguous brief reference when the calling host is known. */
export async function validateReferencedBrief(bb: BbPluginApi, prompt: string, ctx: PluginCliContext) {
  if (!ctx.threadId) return;
  const opening = prompt.match(/^\s*(?:(?:please|first)\s+)*read\s+the\s+brief\s+at\s+/i);
  if (!opening) return;
  const rest = prompt.slice(opening[0].length);
  const quoted = rest.match(/^([`"'])(\/[^\n]*?\.md)\1(?=\s|[.,;:]|$)/i);
  const plain = rest.match(/^(\/[^\s`"']+?\.md)(?=\s|[.,;:]|$)/i);
  const path = quoted?.[2] ?? plain?.[1];
  if (!path) return;
  try {
    await readBrief(bb, path, ctx);
  } catch (error) {
    if (error instanceof PluginCliError && error.code === "brief_unreadable") throw error;
  }
}

export async function guardDispatch(bb: BbPluginApi, threadId: string, override: boolean) {
  if (override) return;
  const [context, outline] = await Promise.all([
    bb.sdk.threads.context({ threadId }),
    bb.sdk.threads.conversationOutline({ threadId, role: "user" }),
  ]);
  if (!context.usage) throw new PluginCliError("Context usage is unavailable for this helper.", { code: "context_unknown", hint: "Start a fresh helper, or use --same-task or --compact-first explicitly." });
  if (outline.items.length > 15 || context.usage.usedTokens > 60_000) {
    throw new PluginCliError("This helper has a long history.", { code: "helper_context_large", hint: "Start a fresh helper, or use --same-task or --compact-first explicitly." });
  }
}
