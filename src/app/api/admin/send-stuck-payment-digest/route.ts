import { NextResponse } from "next/server";
import { runStuckPaymentDigest } from "@/lib/billing/stuck-payment-digest";
import { requireCronSecret, internalError } from "@/lib/api/admin-auth";

/**
 * The daily email listing payments still `pending` (src/lib/billing/stuck-payment-digest.ts). GET only, for the Vercel cron. It reads and emails; it moves no money and writes nothing.
 * The log line and the response carry counts only, never a reference.
 */
export async function GET(request: Request) {
  const denied = requireCronSecret(request);
  if (denied) return denied;

  try {
    const result = await runStuckPaymentDigest();
    console.log(`[stuck-payment-digest] listed=${result.listed} older=${result.older} outcome=${result.outcome}`);
    return NextResponse.json({ result }, { status: result.outcome === "send_failed" ? 500 : 200 });
  } catch (err) {
    return internalError("stuck-payment-digest", err);
  }
}
