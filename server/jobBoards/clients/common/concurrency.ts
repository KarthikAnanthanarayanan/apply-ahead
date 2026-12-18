import { setTimeout as sleep } from "node:timers/promises";
import { settings } from "../../../../project/env/server.js";
import type { JobBoard } from "./types.js";

// Boards where companies have own websites and thus a single rate limit to each, so we can allow 5 (so we don't rate limit the server)
const OWN_HOST_BOARDS = new Set<JobBoard>(["workday", "bamboohr", "teamtailor", "oracle"]);

// In memory ds for queues for each board host
const boardQueues = new Map<JobBoard, { running: number; waiting: (() => void)[] }>();
const nextSlotAt = new Map<string, number>();

// The key a fetcher paces its requests by: the company on own-host boards, else the board's shared host
export function paceKey(board: JobBoard, companyBoardId: string): string {
  return OWN_HOST_BOARDS.has(board) ? `${board}/${companyBoardId}` : board;
}

// Runs fn for a board and constraints after waiting using below AND manages queue
export async function withBoardTurn<T>(jobBoard: JobBoard, task: () => Promise<T>): Promise<T> {
  const boardQueue = boardQueues.get(jobBoard) ?? { running: 0, waiting: [] };
  boardQueues.set(jobBoard, boardQueue);
  if (boardQueue.running < syncConcurrency(jobBoard)) boardQueue.running++;
  else await new Promise<void>((resolve) => boardQueue.waiting.push(resolve)); // the finishing run hands over its place below in next() and --

  try {
    await waitForBoardSlot(jobBoard);
    return await task();
  } finally {
    const next = boardQueue.waiting.shift();
    if (next) next();
    else boardQueue.running--;
  }
}

// Waits for the key's next slot for a specific company (spaces out reqs)
export async function waitForBoardSlot(key: string): Promise<void> {
  const now = performance.now();
  const slot = Math.max(nextSlotAt.get(key) ?? now, now);
  nextSlotAt.set(key, slot + settings.syncStartIntervalMs);
  if (slot > now) await sleep(slot - now);
}

// Limit for each board host (1 or 5)
export function syncConcurrency(board: JobBoard): number {
  return Math.min(OWN_HOST_BOARDS.has(board) ? settings.syncOwnHostConcurrency : 1, settings.syncConcurrencyMax ?? Infinity);
}
