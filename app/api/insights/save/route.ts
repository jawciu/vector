// Older clients may still post after a stream. The generation route now persists its own result.
export function POST() {
  return new Response(null, { status: 410 });
}
