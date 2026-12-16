import { createClient } from "@/lib/supabase/server";
import { anthropic, computeCost } from "@/lib/ai/client";
import { buildInsightRequest, parseInsightPayload } from "@/lib/ai/insights";
import { buildOnboardingSnapshot, buildPortfolioSnapshot, hashSnapshot, hashPortfolioSnapshot } from "@/lib/ai/context";
import { saveInsight, logAICall } from "@/lib/db";
import { readJsonCapped } from "@/lib/request-safety";

const MAX_SNAPSHOT_BYTES = 256 * 1024;

export async function POST(req: Request, { params }: { params: Promise<{ scope: string; id: string }> }) {
  const { scope, id } = await params;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (scope !== "onboarding" && scope !== "portfolio") {
    return Response.json({ error: "Invalid scope" }, { status: 400 });
  }
  if (scope === "portfolio" ? id !== "all" : !/^\d+$/.test(id)) {
    return Response.json({ error: "Invalid scope id" }, { status: 400 });
  }
  // Older clients send the whole snapshot. Only their selected filter is used.
  const body = await readJsonCapped<{ statusFilter?: string; snapshot?: { portfolio?: { statusFilter?: string } } }>(req, MAX_SNAPSHOT_BYTES);
  if (!body.ok) return Response.json({ error: "Invalid request" }, { status: body.tooLarge ? 413 : 400 });
  const filter = body.value?.statusFilter ?? body.value?.snapshot?.portfolio?.statusFilter ?? "Active";
  if (typeof filter !== "string" || filter.length > 80) return Response.json({ error: "Invalid filter" }, { status: 400 });
  const snapshot = scope === "portfolio"
    ? await buildPortfolioSnapshot({ statusFilter: filter })
    : await buildOnboardingSnapshot(id);
  if (!snapshot) return Response.json({ error: "Onboarding not found" }, { status: 404 });
  const contextHash = "portfolio" in snapshot ? hashPortfolioSnapshot(snapshot) : hashSnapshot(snapshot);

  const startedAt = Date.now();
  const today = new Date();

  let claudeStream;
  try {
    claudeStream = anthropic.messages.stream(buildInsightRequest(scope, snapshot, today));
  } catch (err) {
    return new Response(
      JSON.stringify({ error: `Claude call failed to start: ${(err as Error).message}` }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const ev of claudeStream) {
          if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ delta: ev.delta.text })}\n\n`)
            );
          }
        }
        const final = await claudeStream.finalMessage();
        const payload = parseInsightPayload(final, scope);
        const durationMs = Date.now() - startedAt;

        const usage = final.usage ?? {};

        try {
          const costUsd = computeCost(final.model, usage);
          await Promise.all([
            saveInsight({
              scope,
              scopeId: String(id),
              contextHash,
              payload,
              model: final.model,
              durationMs,
            }),
            logAICall({
              kind: `insight_${scope}`,
              scopeId: id,
              model: final.model,
              inputTokens: usage.input_tokens ?? 0,
              cacheReadTokens: usage.cache_read_input_tokens ?? 0,
              cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
              outputTokens: usage.output_tokens ?? 0,
              costUsd,
              durationMs,
              requestId: final.id,
            }),
          ]);
        } catch (persistErr) {
          console.warn("[POST /api/insights/[scope]/[id]] persist failed", persistErr);
          // Non-fatal — still send the payload to the client.
        }

        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ done: true, payload, contextHash })}\n\n`));
        controller.close();
      } catch (err) {
        console.error("[POST /api/insights/[scope]/[id]] stream error", err);
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ error: (err as Error).message })}\n\n`)
        );
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Context-Hash": contextHash,
    },
  });
}
