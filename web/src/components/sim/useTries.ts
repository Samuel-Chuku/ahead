"use client";

/**
 * Runs tries on the simulator worker, one at a time, in the order pressed. Each press builds a fresh practice
 * chain and runs the try's steps on the real contracts and the agent's code. Each follow-up button under an answer
 * starts again from that answer, so the order they are pressed in never changes what they show.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SimRequest } from "@/sim/sim.worker";
import { TRIES, type FollowUp, type Try } from "@/sim/tries";
import type { SimView } from "@/sim/view";

export interface FollowRun {
  label: string;
  fu: FollowUp;
  status: "running" | "done" | "error";
  view?: SimView;
  error?: string;
}

export interface Run {
  key: number;
  tryId: string;
  seed: number;
  status: "running" | "done" | "error";
  /** The chain right after the try: the answer is read from this and never changes. */
  view?: SimView;
  /** The chain after any follow-ups: the steps list shows this. */
  latest?: SimView;
  error?: string;
  follows: FollowRun[];
}

type Reply = { id: number; view?: SimView; error?: string };
type Op = SimRequest extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

export function useTries() {
  const worker = useRef<Worker | null>(null);
  const waiting = useRef(new Map<number, (r: Reply) => void>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextId = useRef(1);
  const [runs, setRuns] = useState<Run[]>([]);

  useEffect(() => {
    const w = new Worker(new URL("../../sim/sim.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<Reply>) => {
      waiting.current.get(e.data.id)?.(e.data);
      waiting.current.delete(e.data.id);
    };
    worker.current = w;
    return () => w.terminate();
  }, []);

  /** Queues one request; the worker handles them strictly in order. */
  const enqueue = useCallback((op: Op, onReply: (r: Reply) => void) => {
    queue.current = queue.current.then(
      () =>
        new Promise<void>((done) => {
          const id = nextId.current++;
          waiting.current.set(id, (r) => {
            onReply(r);
            done();
          });
          worker.current!.postMessage({ ...op, id });
        }),
    );
  }, []);

  const press = useCallback(
    (t: Try) => {
      const key = nextId.current++;
      // A new seed each press: buyers and basket sizes change a little, the rules' answers don't.
      const seed = 100 + key;
      setRuns((r) => [{ key, tryId: t.id, seed, status: "running", follows: [] }, ...r]);
      enqueue({ op: "load", key, data: { scenarioId: t.id, seed, actions: t.actions }, upTo: Infinity }, (reply) =>
        setRuns((r) => r.map((x) => (x.key === key ? { ...x, status: reply.error ? "error" : "done", view: reply.view, error: reply.error } : x))),
      );
    },
    [enqueue],
  );

  /** Runs a follow-up from the chain answer `key` ended on; its result is added under that answer. */
  const follow = useCallback(
    (key: number, fu: FollowUp) => {
      let at = -1;
      setRuns((r) =>
        r.map((x) => {
          if (x.key !== key) return x;
          at = x.follows.length;
          return { ...x, follows: [...x.follows, { label: fu.label, fu, status: "running" }] };
        }),
      );
      enqueue({ op: "act", key, actions: fu.actions }, (reply) =>
        setRuns((r) =>
          r.map((x) =>
            x.key !== key
              ? x
              : {
                  ...x,
                  latest: reply.view ?? x.latest,
                  follows: x.follows.map((f, i) => (i === at ? { ...f, status: reply.error ? "error" : "done", view: reply.view, error: reply.error } : f)),
                },
          ),
        ),
      );
    },
    [enqueue],
  );

  return {
    runs,
    press,
    follow,
    clear: () => setRuns((r) => r.filter((x) => x.status === "running")),
    tryById: (id: string) => TRIES.find((t) => t.id === id)!,
  };
}
