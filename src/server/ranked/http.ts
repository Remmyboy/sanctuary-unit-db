// The /api/v2 wire conventions (docs/ranked-v2-game-spec.md, "Errors"):
// every body carries apiVersion, errors are { error, message, ...extra }.
// Server only.

import { authenticate, type ModPlayer } from '../mm';
import { sql } from '../db';
import { API_VERSION } from '../../lib/ranked/types';
import { rankedState } from './core';

export const v2 = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify({ apiVersion: API_VERSION, ...body }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

export const v2Error = (
  status: number,
  error: string,
  message: string,
  extra: Record<string, unknown> = {},
) => v2(status, { error, message, ...extra });

export const unauthorized = () =>
  v2Error(401, 'unauthorized', 'Session expired or unknown — mint a new one.');
export const notFound = () => v2Error(404, 'not_found', 'No such match.');
export const badRequest = (field: string) => v2Error(400, 'bad_request', `Malformed request: ${field}.`);

// The game's player, or a 401 response to return.
export async function gamePlayer(request: Request): Promise<ModPlayer | Response> {
  return (await authenticate(request)) ?? unauthorized();
}

// Before the cutover (the first season's start) the v2 surface is closed.
export async function closedBeforeLaunch(): Promise<Response | null> {
  const state = await rankedState(sql());
  if (state.launched) return null;
  return v2Error(403, 'ranked_not_open', 'Ranked has not opened yet.', {
    opensAt: state.next?.startsAt ?? null,
  });
}

export async function readBody(request: Request, maxBytes = 16_384): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return null;
  const text = await request.text().catch(() => null);
  if (text === null || Buffer.byteLength(text) > maxBytes) return null;
  if (text.trim() === '') return {};
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export const isMatchId = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export const isSteamId = (v: unknown): v is string => typeof v === 'string' && /^\d{17}$/.test(v);

export const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
