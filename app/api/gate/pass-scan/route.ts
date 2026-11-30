import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";

const BASE = (process.env.BACKEND_URL ?? "").replace(/\/+$/, "");
const PRIMARY_PATH = "/admin/gate/pass-scan";
const FALLBACK_PATH = "/admin/gate/scan";
const UPSTREAM_TIMEOUT_MS = 7500;

const failure = (status: number, message: string) =>
  NextResponse.json({ success: false, message }, { status });

const isTimeout = (error: unknown) =>
  error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const forward = (path: string, accessToken: string, payload: string, signal: AbortSignal) =>
  fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: payload,
    cache: "no-store",
    signal,
  });

export async function POST(req: NextRequest) {
  const session = await auth().catch(() => null);
  if (!session?.accessToken) return failure(401, "Unauthorized");

  let payload: string;
  try {
    payload = JSON.stringify(await req.json());
  } catch {
    return failure(400, "Invalid request body");
  }

  const signal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  let status: number;
  let text: string;
  try {
    let upstream = await forward(PRIMARY_PATH, session.accessToken, payload, signal);
    if (upstream.status === 404) {
      upstream = await forward(FALLBACK_PATH, session.accessToken, payload, signal);
    }
    status = upstream.status;
    text = await upstream.text();
  } catch (error) {
    console.error("Gate pass scan upstream error:", error);
    return isTimeout(error)
      ? failure(504, "Gate server timed out")
      : failure(502, "Gate server unreachable");
  }

  const data = parseJson(text);
  if (typeof data !== "object" || data === null) {
    return failure(status >= 500 ? status : 502, "Invalid response from gate server");
  }

  return NextResponse.json(data, { status });
}
