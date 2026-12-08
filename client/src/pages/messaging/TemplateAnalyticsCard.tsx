import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BarChart3, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getAuthToken } from "@/hooks/use-auth";

/**
 * Template analytics (like WhatsApp's): per template, how many were sent,
 * delivered and read, and how many people tapped a reply button or opened a
 * website button. Server: server/modules/messaging/template-analytics.ts.
 */
type Row = {
  templateId: number; name: string | null; category: string | null;
  sent: number; delivered: number; read: number; failed: number; quickReplyTaps: number; linkClicks: number;
  deliveredRate: number; readRate: number; clickRate: number;
};

export default function TemplateAnalyticsCard({ base }: { base: string }) {
  const [days, setDays] = useState("30");
  const q = useQuery<{ templates: Row[] }>({
    queryKey: [base, "template-analytics", days],
    queryFn: async () => {
      const res = await fetch(`${base}/template-analytics?days=${days}`, { headers: { Authorization: `Bearer ${getAuthToken()}` } });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || "Couldn't load analytics");
      return j;
    },
  });
  const n = (v: number) => v.toLocaleString("en-IN");
  return (
    <Card data-testid="template-analytics">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base"><BarChart3 className="h-4 w-4" /> Template analytics</CardTitle>
          <CardDescription>How each template did: delivered, read, and taps on its buttons (reply buttons and website links).</CardDescription>
        </div>
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-[140px]" aria-label="Period" data-testid="select-analytics-days"><SelectValue /></SelectTrigger>
          <SelectContent>
            {["7", "30", "90"].map((d) => <SelectItem key={d} value={d}>Last {d} days</SelectItem>)}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {q.isLoading ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : q.error ? (
          <p className="text-sm text-destructive">{(q.error as Error).message}</p>
        ) : (q.data?.templates.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">No template messages sent in this period.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Template</th>
                  <th className="py-2 pr-3 text-right font-medium">Sent</th>
                  <th className="py-2 pr-3 text-right font-medium">Delivered</th>
                  <th className="py-2 pr-3 text-right font-medium">Read</th>
                  <th className="py-2 pr-3 text-right font-medium">Button taps</th>
                  <th className="py-2 text-right font-medium">Not delivered</th>
                </tr>
              </thead>
              <tbody>
                {q.data!.templates.map((t) => (
                  <tr key={t.templateId} className="border-b last:border-0" data-testid={`analytics-row-${t.templateId}`}>
                    <td className="py-2 pr-3">
                      <span className="font-medium">{t.name ?? `Template ${t.templateId}`}</span>
                      {t.category && <span className="ml-2 text-xs text-muted-foreground">{t.category}</span>}
                    </td>
                    <td className="py-2 pr-3 text-right">{n(t.sent)}</td>
                    <td className="py-2 pr-3 text-right">{n(t.delivered)} <span className="text-xs text-muted-foreground">{t.deliveredRate}%</span></td>
                    <td className="py-2 pr-3 text-right">{n(t.read)} <span className="text-xs text-muted-foreground">{t.readRate}%</span></td>
                    <td className="py-2 pr-3 text-right">{n(t.quickReplyTaps + t.linkClicks)} <span className="text-xs text-muted-foreground">{t.clickRate}%</span></td>
                    <td className="py-2 text-right">{n(t.failed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
