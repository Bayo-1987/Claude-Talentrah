import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "./types";

/**
 * Server-side Supabase client (Server Components, Route Handlers, Server
 * Actions). Still RLS-scoped to the signed-in user via their session cookie —
 * this is NOT the service-role client.
 *
 * `limit` is for a page that must answer in time (the job page): each call is abandoned after `readMs`, none waits past
 * `totalMs` from now however many follow one another, and none is retried. Without it the library waits as long as the
 * server does, and retries a failed read three times (1 + 2 + 4 s).
 */
export async function createClient(options: { limit?: { readMs: number; totalMs: number } } = {}) {
  const cookieStore = await cookies();

  const limit = options.limit;
  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      ...(limit ? { db: { retry: false }, global: { fetch: fetchWithin(limit.readMs, limit.totalMs) } } : {}),
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Called from a Server Component that can't set cookies (no
            // active response) — safe to ignore as long as middleware also
            // refreshes the session, per the @supabase/ssr Next.js guide.
          }
        },
      },
    },
  );
}

/** `fetch` that gives up after `readMs`, or at `totalMs` from now if that comes first, keeping any signal the caller already set. */
function fetchWithin(readMs: number, totalMs: number): typeof fetch {
  const deadline = Date.now() + totalMs;
  return (input, init) => {
    const timeout = AbortSignal.timeout(Math.max(0, Math.min(readMs, deadline - Date.now())));
    return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
  };
}
