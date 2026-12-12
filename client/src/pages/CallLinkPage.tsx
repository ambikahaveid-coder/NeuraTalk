import { useState } from "react";
import { useLocation, useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Link2, Loader2, Mic, MicOff, Phone, PhoneOff, Smartphone, Video, VideoOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { useLiveKitCall } from "@/hooks/use-livekit-call";
import { serverMessage } from "@/lib/server-message";

const RETURN_TO_KEY = "neuratalk_return_to";

type LinkPreview = {
  token: string; callType: "voice" | "video"; title: string | null; createdBy: string | null;
  mine: boolean; usable: boolean; inCall: boolean; turnedOff: boolean; expiresAt: string; message?: string;
};

/** A call link (neuratalk.in/call/<token>): join the group call here or in the app. */
export default function CallLinkPage() {
  const [, params] = useRoute("/call/:token");
  const [, navigate] = useLocation();
  const { isAuthenticated } = useAuth();
  const token = params?.token ?? "";
  const call = useLiveKitCall();
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = useQuery<{ link: LinkPreview }>({
    queryKey: ["/api/call-links", token],
    queryFn: async () => (await apiRequest("GET", `/api/call-links/${encodeURIComponent(token)}`)).json(),
    enabled: !!token && isAuthenticated,
    retry: false,
  });

  const isAndroid = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
  const appLink = isAndroid
    ? `intent://call/${token}#Intent;scheme=neuratalk;package=com.Mindwhile.neuratalk;S.browser_fallback_url=${encodeURIComponent("https://play.google.com/store/apps/details?id=com.Mindwhile.neuratalk")};end`
    : `neuratalk://call/${token}`;

  async function join() {
    setJoining(true);
    setError(null);
    try {
      const r = await (await apiRequest("POST", `/api/call-links/${encodeURIComponent(token)}/join`)).json();
      await call.joinPreparedCall({ callId: r.callId, livekitUrl: r.livekitUrl, livekitToken: r.livekitToken, callType: r.callType });
    } catch (e) {
      setError(serverMessage(e, "Couldn't join the call."));
    } finally {
      setJoining(false);
    }
  }

  function signIn() {
    try { sessionStorage.setItem(RETURN_TO_KEY, `/call/${token}`); } catch { /* storage unavailable */ }
    navigate("/login");
  }

  const l = preview.data?.link;
  const name = l?.title || (l?.createdBy ? `${l.createdBy}'s call` : "NeuraTalk call");
  const inRoom = call.status === "connecting" || call.status === "ringing" || call.status === "active";
  const people = call.participants?.length ?? 0;

  return (
    <div className="min-h-screen bg-muted/30 flex items-center justify-center p-4">
      <audio ref={call.remoteAudioRef} autoPlay playsInline className="hidden" />
      <Card className="max-w-sm w-full">
        <CardContent className="py-8 px-6 text-center space-y-4">
          <div className="mx-auto w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center">
            {l?.callType === "video" ? <Video className="w-8 h-8 text-primary" aria-hidden /> : <Phone className="w-8 h-8 text-primary" aria-hidden />}
          </div>
          {!isAuthenticated ? (
            <>
              <div>
                <h1 className="text-xl font-bold">You're invited to a call</h1>
                <p className="text-sm text-muted-foreground mt-1">Everyone speaks and hears their own language on NeuraTalk.</p>
              </div>
              <Button asChild className="w-full" data-testid="call-link-open-app">
                <a href={appLink}><Smartphone className="w-4 h-4 mr-2" />Open in the NeuraTalk app</a>
              </Button>
              <Button variant="outline" className="w-full" onClick={signIn} data-testid="call-link-sign-in">
                Sign in to join on the web
              </Button>
            </>
          ) : preview.isLoading ? (
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground mx-auto" aria-label="Loading" />
          ) : preview.isError || !l ? (
            <div data-testid="call-link-invalid">
              <Link2 className="w-6 h-6 text-destructive mx-auto" aria-hidden />
              <p className="font-medium mt-2">This call link isn't valid</p>
              <p className="text-sm text-muted-foreground mt-1">Ask the person who sent it for a new one.</p>
            </div>
          ) : !l.usable ? (
            <div data-testid="call-link-gone">
              <Link2 className="w-6 h-6 text-destructive mx-auto" aria-hidden />
              <p className="font-medium mt-2">{l.message ?? "This call link can't be used."}</p>
            </div>
          ) : inRoom ? (
            <div className="space-y-4" data-testid="call-link-in-call">
              <div>
                <h1 className="text-xl font-bold">{name}</h1>
                <p className="text-sm text-muted-foreground mt-1" data-testid="call-link-status">
                  {call.status === "active" ? (people > 0 ? `${people + 1} people on the call` : "Waiting for others to join…") : "Joining…"}
                </p>
              </div>
              {l.callType === "video" && (
                <div className="grid grid-cols-2 gap-2">
                  <video ref={call.remoteVideoRef} autoPlay playsInline className="w-full aspect-video rounded bg-black" />
                  <video ref={call.localVideoRef} autoPlay playsInline muted className="w-full aspect-video rounded bg-black" />
                </div>
              )}
              <div className="flex justify-center gap-3">
                <Button variant="outline" size="icon" onClick={call.toggleMute} aria-label={call.isMuted ? "Unmute" : "Mute"} data-testid="call-link-mute">
                  {call.isMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
                </Button>
                {l.callType === "video" && (
                  <Button variant="outline" size="icon" onClick={call.toggleVideo} aria-label={call.isVideoOn ? "Turn camera off" : "Turn camera on"}>
                    {call.isVideoOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
                  </Button>
                )}
                <Button variant="destructive" size="icon" onClick={() => void call.endCall()} aria-label="Leave call" data-testid="call-link-leave">
                  <PhoneOff className="w-5 h-5" />
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div>
                <h1 className="text-xl font-bold" data-testid="call-link-name">{name}</h1>
                <p className="text-sm text-muted-foreground mt-1" data-testid="call-link-meta">
                  {l.callType === "video" ? "Video call" : "Voice call"}{l.inCall ? " · going on now" : ""}{l.createdBy ? ` · link by ${l.createdBy}` : ""}
                </p>
              </div>
              {(error || call.error) && <p className="text-sm text-destructive" role="alert">{error || call.error}</p>}
              <Button className="w-full" onClick={join} disabled={joining} data-testid="call-link-join">
                {joining ? "Joining…" : l.inCall ? "Join call" : "Start call"}
              </Button>
              <a href={appLink} className="block text-sm text-primary underline underline-offset-4">Open in the app instead</a>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
