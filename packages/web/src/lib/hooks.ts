import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api, type Status } from "../api.ts";

/** GET a path. The previous result stays on screen while the next one loads. */
export function useGet<T>(path: string | null) {
  return useQuery({
    queryKey: [path],
    queryFn: () => api<T>(path as string),
    enabled: path !== null,
    placeholderData: keepPreviousData,
  });
}

/**
 * Status, polled every 2 seconds while a check runs and every 30 otherwise.
 * When a run ends, everything else is refreshed so new prices show.
 */
export function useStatus() {
  const client = useQueryClient();
  const wasChecking = useRef(false);
  const q = useQuery({
    queryKey: ["/api/status"],
    queryFn: () => api<Status>("/api/status"),
    refetchInterval: (query) => (query.state.data?.checking ? 2000 : 30_000),
  });
  const checking = q.data?.checking ?? false;
  useEffect(() => {
    if (wasChecking.current && !checking) void client.invalidateQueries();
    wasChecking.current = checking;
  }, [checking, client]);
  return q;
}

export function useCheckNow() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { trip?: string | number; watch_ids?: number[] }) => api<{ started: boolean }>("/api/check", body),
    onSettled: () => client.invalidateQueries({ queryKey: ["/api/status"] }),
  });
}

/** A write that refreshes everything on screen when it settles. */
export function useSend<I, T>(fn: (input: I) => Promise<T>) {
  const client = useQueryClient();
  return useMutation<T, Error, I>({ mutationFn: fn, onSettled: () => client.invalidateQueries() });
}
