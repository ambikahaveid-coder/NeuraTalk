import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BrandMark } from "@/components/BrandMark";
import { getAuthToken, useAuth } from "@/hooks/use-auth";
import { PARTNER_RETURN_KEY } from "./PartnerSignInPage";

/**
 * A partner's sign-up link (/p/<link name>/join): a business signs in with its
 * mobile number and starts NeuraTalk Business under the partner by itself,
 * like WhatsApp's Embedded Signup through a solution provider.
 */
type Brand = { brandName: string; logoUrl: string | null; primaryColor: string | null; supportEmail: string | null; supportPhone: string | null };

export default function PartnerJoinPage({ slug }: { slug: string }) {
  const { isAuthenticated } = useAuth();
  const [form, setForm] = useState({ name: "", category: "", city: "" });
  const q = useQuery<{ brand: Brand }>({
    queryKey: ["/api/partners/brand", slug],
    queryFn: async () => {
      const r = await fetch(`/api/partners/brand/${encodeURIComponent(slug)}`);
      if (!r.ok) throw new Error("not found");
      return r.json();
    },
    retry: false,
  });
  const join = useMutation({
    mutationFn: async () => {
      const r = await fetch(`/api/partners/${encodeURIComponent(slug)}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getAuthToken()}` },
        body: JSON.stringify({ name: form.name.trim(), category: form.category.trim() || undefined, city: form.city.trim() || undefined }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || "Couldn't create the business.");
      return j;
    },
  });

  if (q.isLoading) return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin" /></div>;
  if (q.error || !q.data) return <div className="flex min-h-screen items-center justify-center p-6"><p className="text-sm text-muted-foreground">This sign-up link isn't active.</p></div>;
  const b = q.data.brand;
  const color = b.primaryColor || "#0f766e";
  const signIn = () => {
    try { sessionStorage.setItem(PARTNER_RETURN_KEY, `/p/${slug}/join`); } catch { /* storage unavailable */ }
    window.location.href = "/login";
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4" style={{ background: `linear-gradient(160deg, ${color}22, transparent 60%)` }} data-testid="partner-join">
      <Card className="w-full max-w-sm">
        <CardContent className="space-y-5 p-6">
          <div className="text-center">
            <div className="flex justify-center"><BrandMark name={b.brandName} logoUrl={b.logoUrl} color={color} className="h-14 w-14 rounded-2xl" textClassName="text-xl" /></div>
            <h1 className="mt-3 text-xl font-semibold">Start your business with {b.brandName}</h1>
            <p className="text-sm text-muted-foreground">Chat, send updates and take calls with your customers in their language.</p>
          </div>
          {join.isSuccess ? (
            <div className="space-y-3 text-center" data-testid="partner-join-done">
              <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
              <p className="font-medium">Your business is ready.</p>
              <p className="text-sm text-muted-foreground">{b.brandName} manages your account and credit.</p>
              <Button className="w-full text-white" style={{ background: color }} onClick={() => { window.location.href = "/company"; }}>Open my business</Button>
            </div>
          ) : !isAuthenticated ? (
            <Button className="w-full text-white" style={{ background: color }} onClick={signIn} data-testid="button-join-signin">Sign in with your mobile number</Button>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1"><Label htmlFor="join-name">Business name</Label><Input id="join-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Sri Sai Sweets" data-testid="input-join-name" /></div>
              <div className="space-y-1"><Label htmlFor="join-cat">What you do (optional)</Label><Input id="join-cat" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="Sweets shop" /></div>
              <div className="space-y-1"><Label htmlFor="join-city">City (optional)</Label><Input id="join-city" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} placeholder="Guntur" /></div>
              {join.error && <p className="text-sm text-destructive" role="alert">{(join.error as Error).message}</p>}
              <Button className="w-full text-white" style={{ background: color }} disabled={form.name.trim().length < 2 || join.isPending} onClick={() => join.mutate()} data-testid="button-join-create">
                {join.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create my business
              </Button>
              <p className="text-xs text-muted-foreground">Your mobile number becomes the business number. A number already used for personal chats can't become a business.</p>
            </div>
          )}
          <p className="text-center text-[11px] text-muted-foreground">Powered by NeuraTalk</p>
        </CardContent>
      </Card>
    </div>
  );
}
