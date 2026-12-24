import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getAuthToken } from "@/hooks/use-auth";

export type ServiceState = "working" | "failing" | "key_set" | "off";
export interface ServiceCheck { id: string; label: string; state: ServiceState; detail: string; latencyMs?: number }
interface ServiceStatusResponse { success: boolean; checkedAt: string; checks: ServiceCheck[] }

/** What each state means, in words an owner reads at a glance. */
export const SERVICE_STATE: Record<ServiceState, { word: string; box: string; dot: string; text: string }> = {
  working: { word: "Working", box: "bg-green-500/10 border-green-500/20", dot: "bg-green-500", text: "text-green-700 dark:text-green-400" },
  failing: { word: "Not working", box: "bg-red-500/10 border-red-500/20", dot: "bg-red-500", text: "text-red-700 dark:text-red-400" },
  key_set: { word: "Set up, not tested", box: "bg-amber-500/10 border-amber-500/20", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" },
  off: { word: "Off", box: "bg-muted/40 border-border", dot: "bg-muted-foreground", text: "text-muted-foreground" },
};

async function fetchStatus(fresh: boolean): Promise<ServiceStatusResponse> {
  const res = await fetch(`/api/admin/service-status${fresh ? "?fresh=1" : ""}`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
  if (!res.ok) throw new Error(`Service check failed (${res.status})`);
  return res.json();
}

export function useServiceStatus() {
  return useQuery({ queryKey: ["/api/admin/service-status"], queryFn: () => fetchStatus(false), refetchInterval: 60_000 });
}

/**
 * Real service checks (the server calls each service just now), shown as
 * cards. Used by Overview and System Health so both pages always agree.
 */
export function ServiceStatusGrid({ showDetail = false, showRefresh = false }: { showDetail?: boolean; showRefresh?: boolean }) {
  const q = useServiceStatus();
  if (q.isError) return <p className="text-sm text-destructive">Couldn't check the services right now. {String((q.error as Error)?.message || "")}</p>;
  const checks = q.data?.checks;
  return (
    <div className="space-y-3">
      {(showRefresh || q.data?.checkedAt) && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground" data-testid="service-checked-at">
            {q.data?.checkedAt ? `Checked ${new Date(q.data.checkedAt).toLocaleTimeString()}. Each service is called for real, not just "key is set".` : "Checking…"}
          </p>
          {showRefresh && (
            <Button variant="outline" size="sm" disabled={q.isFetching}
              onClick={async () => { await fetchStatus(true); await q.refetch(); }}>
              <RefreshCw className={`w-4 h-4 mr-2 ${q.isFetching ? "animate-spin" : ""}`} />Check again
            </Button>
          )}
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" data-testid="admin-health">
        {(checks ?? Array.from({ length: 8 }, (_, i) => null)).map((s, i) => {
          if (!s) return <div key={i} className="p-4 rounded-lg border bg-muted/40 h-[76px] animate-pulse" />;
          const st = SERVICE_STATE[s.state];
          return (
            <div key={s.id} className={`p-4 rounded-lg border ${st.box}`} data-testid={`service-${s.id}`} title={s.detail}>
              <div className="flex items-center gap-2 mb-1">
                <div className={`w-2 h-2 rounded-full shrink-0 ${st.dot}`} />
                <span className="text-sm font-medium">{s.label}</span>
              </div>
              <p className={`text-lg font-semibold ${st.text}`}>{st.word}</p>
              {showDetail && <p className="text-xs text-muted-foreground mt-1 break-words">{s.detail}{s.latencyMs !== undefined && s.state === "working" ? ` · ${s.latencyMs} ms` : ""}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
