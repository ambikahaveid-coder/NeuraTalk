import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Cookie, X } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

/**
 * Storage notice for the public website.
 *
 * The site only uses storage it needs to work (sign-in, theme, this notice;
 * see CookiePolicyPage). It loads no analytics, advertising or third-party
 * trackers, so there is nothing optional to accept or reject: the notice says
 * so and asks for nothing. If optional storage is ever added, it must stay off
 * until the visitor turns it on here, and the Cookie Policy must be updated.
 */
const COOKIE_CONSENT_KEY = "neuratalk_cookie_consent";
/** Written by the old banner, which offered switches that changed nothing. */
const OLD_PREFERENCES_KEY = "neuratalk_cookie_preferences";

/** Signed-in work areas: the notice is for website visitors, not staff tools. */
const HIDDEN_PREFIXES = ["/app-login", "/admin", "/sys", "/company", "/enterprise", "/partner", "/investor"];

export function hideCookieNoticeOn(pathname: string): boolean {
  return HIDDEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

export function CookieConsent() {
  const [showBanner, setShowBanner] = useState(false);

  useEffect(() => {
    localStorage.removeItem(OLD_PREFERENCES_KEY);
    if (!localStorage.getItem(COOKIE_CONSENT_KEY)) {
      const timer = setTimeout(() => setShowBanner(true), 1000);
      return () => clearTimeout(timer);
    }
  }, []);

  const dismiss = () => {
    localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify({ timestamp: new Date().toISOString(), noticeSeen: true, essentialOnly: true }));
    setShowBanner(false);
  };

  if (!showBanner || hideCookieNoticeOn(window.location.pathname)) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ y: 100, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 100, opacity: 0 }}
        className="fixed bottom-0 left-0 right-0 z-[60] p-4 md:p-6"
        role="region"
        aria-label="Cookie notice"
      >
        <Card className="max-w-3xl mx-auto p-5 shadow-lg border-primary/20">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3 flex-1">
              <Cookie className="w-6 h-6 text-primary mt-0.5 flex-shrink-0" aria-hidden="true" />
              <div>
                <h3 className="font-semibold">Only what the site needs</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  We store only what keeps you signed in and remembers your settings. No analytics, advertising or tracking
                  cookies, so there is nothing to accept or reject. Details in our{" "}
                  <a href="/cookie-policy" className="text-primary underline-offset-2 hover:underline">Cookie Policy</a>.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 justify-end">
              <Button onClick={dismiss} className="min-h-11 px-6" data-testid="button-cookie-accept">
                Got it
              </Button>
              <Button variant="ghost" size="icon" onClick={dismiss} aria-label="Close cookie notice" className="h-11 w-11" data-testid="button-cookie-close">
                <X className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </Card>
      </motion.div>
    </AnimatePresence>
  );
}
