// GET /api/providers — returns the client-safe model list and, for the
// pre-run estimate, each model's output profile (its output limit, whether
// it thinks, whether it reasons outside that limit, its effort). Caches results in memory for 60
// seconds to avoid hitting provider APIs on every page load.
import { NextResponse } from "next/server";
import { getModelCatalogAsync } from "@/lib/providers";
import type { ModelCatalog } from "@/lib/types";

export const dynamic = "force-dynamic";

let cache: { catalog: ModelCatalog; timestamp: number } | null = null;
const CACHE_TTL_MS = 60_000; // 1 minute

export async function GET() {
  const now = Date.now();

  if (!cache || now - cache.timestamp >= CACHE_TTL_MS) {
    cache = { catalog: await getModelCatalogAsync(), timestamp: now };
  }
  return NextResponse.json(cache.catalog);
}
