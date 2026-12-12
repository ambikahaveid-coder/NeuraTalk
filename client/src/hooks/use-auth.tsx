import { createContext, useContext, useState, useCallback, useEffect, ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type User, type Organization, USER_ROLES } from "@shared/schema";
import { normalizePhoneNumber } from "@shared/phone";
import { useLocation } from "wouter";
import { TwoStepDialog, type TwoStepResult } from "@/components/TwoStepDialog";

export type UserWithOrg = User & {
  organization?: Organization | null;
};

type AuthState = {
  user: UserWithOrg | null;
  token: string | null;
};

type AuthContextType = {
  user: UserWithOrg | null;
  token: string | null;
  isAuthenticated: boolean;
  isSuperAdmin: boolean;
  isCompanyAdmin: boolean;
  isAgent: boolean;
  isConsumer: boolean;
  isInvestor: boolean;
  requestOtp: (data: { identifier: string; channel: "email" | "mobile" }) => Promise<any>;
  isRequestingOtp: boolean;
  requestOtpError: Error | null;
  verifyOtp: (data: { identifier: string; channel: "email" | "mobile"; code: string; firebaseToken?: string }) => Promise<any>;
  isVerifyingOtp: boolean;
  verifyOtpError: Error | null;
  companySignup: (data: any) => Promise<any>;
  isSigningUp: boolean;
  signupError: Error | null;
  setAuth: (token: string, user: UserWithOrg) => void;
  /** Sign in with a passkey (fingerprint / face / screen lock). Throws a readable message on failure. */
  signInWithPasskey: () => Promise<void>;
  logout: () => void;
};

const AUTH_KEY = "neuratalk_auth";

function getStoredAuth(): AuthState {
  try {
    const stored = localStorage.getItem(AUTH_KEY);
    return stored ? JSON.parse(stored) : { user: null, token: null };
  } catch {
    return { user: null, token: null };
  }
}

function setStoredAuth(auth: AuthState) {
  localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
}

function clearStoredAuth() {
  localStorage.removeItem(AUTH_KEY);
}

/** Fired by pages when the server refuses this browser's login (401): check it now. */
export const SESSION_CHECK_EVENT = "neuratalk-session-check";
export function requestSessionCheck() {
  window.dispatchEvent(new Event(SESSION_CHECK_EVENT));
}

/** Where a signed-out browser goes: computers using NeuraTalk Web go back to the QR page, like WhatsApp Web. */
let recentSignOutTarget: { to: string; at: number } | null = null;
function signedOutDestination(reason: "logout" | "ended"): string {
  const onWeb = window.location.pathname.startsWith("/web");
  const to = !onWeb ? "/" : reason === "ended" ? "/login?signedOut=1" : "/login";
  // Protected pages redirect as soon as the login disappears; they read this so the
  // "you were signed out" message isn't lost to their plain "/login" redirect.
  recentSignOutTarget = { to, at: Date.now() };
  return to;
}
export function recentSignOutDestination(): string | null {
  return recentSignOutTarget && Date.now() - recentSignOutTarget.at < 5000 ? recentSignOutTarget.to : null;
}

export function getAuthToken(): string | null {
  return getStoredAuth().token;
}

function normalizeIdentifier(identifier: string, channel: "email" | "mobile"): string {
  return channel === "mobile" ? normalizePhoneNumber(identifier) : identifier.trim();
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const [authState, setAuthState] = useState<AuthState>(getStoredAuth);
  // Two-step verification: the PIN dialog shown in the middle of a sign-in.
  const [twoStep, setTwoStep] = useState<null | {
    ticket: string;
    resetAvailableAt: string | null;
    resolve: (r: TwoStepResult) => void;
    reject: (e: Error) => void;
  }>(null);

  const updateAuth = useCallback((auth: AuthState) => {
    setAuthState(auth);
    setStoredAuth(auth);
  }, []);

  useEffect(() => {
    const stored = getStoredAuth();
    if (stored.token && stored.user) {
      fetch("/api/auth/me", {
        headers: { Authorization: `Bearer ${stored.token}` },
      })
        .then(res => {
          if (res.ok) return res.json();
          throw new Error("Session expired");
        })
        .then(user => {
          setAuthState({ user, token: stored.token });
          setStoredAuth({ user, token: stored.token });
        })
        .catch(() => {
          clearStoredAuth();
          setAuthState({ user: null, token: null });
        });
    }
  }, []);

  // Signed out on this browser only (the phone and other devices stay signed in).
  const signOutLocally = useCallback((reason: "logout" | "ended") => {
    clearStoredAuth();
    setAuthState({ user: null, token: null });
    queryClient.clear();
    setLocation(signedOutDestination(reason));
  }, [queryClient, setLocation]);

  // Keep this browser in step with the account, like WhatsApp Web:
  // - the phone signs this computer out, or the login expires → leave within seconds;
  // - logging in or out in one tab applies to every tab of this browser.
  const activeToken = authState.token;
  useEffect(() => {
    if (!activeToken) return;
    let stopped = false;
    let checking = false;
    const check = async () => {
      if (stopped || checking || getStoredAuth().token !== activeToken) return;
      checking = true;
      try {
        const res = await fetch("/api/auth/me", { headers: { Authorization: `Bearer ${activeToken}` } });
        // Only a definite "not signed in" ends the session; network blips and server errors don't.
        if (res.status === 401 && !stopped && getStoredAuth().token === activeToken) signOutLocally("ended");
      } catch { /* offline: try again later */ } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void check(); }, 30_000);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    const onCheck = () => { void check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(SESSION_CHECK_EVENT, onCheck);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(SESSION_CHECK_EVENT, onCheck);
    };
  }, [activeToken, signOutLocally]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== AUTH_KEY && e.key !== null) return;
      const next = getStoredAuth();
      if (!next.token) {
        if (authState.token) {
          setAuthState({ user: null, token: null });
          queryClient.clear();
          setLocation(signedOutDestination("logout"));
        }
      } else if (next.token !== authState.token) {
        setAuthState(next);
        queryClient.clear();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [authState.token, queryClient, setLocation]);

  const requestOtpMutation = useMutation({
    mutationFn: async ({ identifier, channel }: { identifier: string; channel: "email" | "mobile" }) => {
      const normalizedIdentifier = normalizeIdentifier(identifier, channel);
      const res = await fetch("/api/auth/otp/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: normalizedIdentifier, channel }),
      });
      
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "Failed to send OTP");
      }
      
      return res.json();
    },
  });

  const verifyOtpMutation = useMutation({
    mutationFn: async ({ identifier, channel, code, firebaseToken }: { identifier: string; channel: "email" | "mobile"; code: string; firebaseToken?: string }) => {
      const normalizedIdentifier = normalizeIdentifier(identifier, channel);
      const res = await fetch("/api/auth/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: normalizedIdentifier, channel, code, firebaseToken }),
      });
      
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "Invalid OTP");
      }
      
      const data = await res.json();
      if (data.success && data.twoStepRequired && data.ticket) {
        const done = await new Promise<TwoStepResult>((resolve, reject) => {
          setTwoStep({ ticket: data.ticket, resetAvailableAt: data.resetAvailableAt ?? null, resolve, reject });
        });
        updateAuth({ user: done.user, token: done.token });
        return { success: true, token: done.token, user: done.user, userId: done.user?.id };
      }
      if (data.success && data.token && data.user) {
        updateAuth({ user: data.user, token: data.token });
      }
      return data;
    },
  });

  const companySignupMutation = useMutation({
    mutationFn: async (data: {
      companyName: string;
      contactName: string;
      contactEmail: string;
      contactPhone?: string;
      industry?: string;
      size?: string;
      website?: string;
    }) => {
      const token = authState.token;
      // Map frontend field names to backend schema
      const payload = {
        name: data.companyName,
        email: data.contactEmail,
        adminName: data.contactName,
        phone: data.contactPhone ? normalizePhoneNumber(data.contactPhone) : undefined,
        industry: data.industry,
        website: data.website,
      };
      const res = await fetch("/api/companies/signup", {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "Signup failed");
      }
      
      const result = await res.json();
      if (result.user) {
        updateAuth({ user: result.user, token: authState.token });
      }
      return result;
    },
  });

  const logout = useCallback(async () => {
    const token = authState.token;
    if (token) {
      try {
        await fetch("/api/auth/logout", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {}
    }
    signOutLocally("logout");
  }, [authState.token, signOutLocally]);

  const signInWithPasskey = useCallback(async () => {
    const { startAuthentication, browserSupportsWebAuthn } = await import("@simplewebauthn/browser");
    if (!browserSupportsWebAuthn()) throw new Error("This browser can't use passkeys. Sign in with your phone number.");
    const optRes = await fetch("/api/auth/passkey/options", { method: "POST", headers: { "Content-Type": "application/json" } });
    const opt = await optRes.json().catch(() => ({}));
    if (!optRes.ok) throw new Error(opt?.error || "Passkey sign-in isn't available right now.");
    let response;
    try {
      response = await startAuthentication({ optionsJSON: opt.options });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      throw new Error(name === "NotAllowedError" ? "Passkey sign-in was cancelled." : "No passkey was used. Sign in with your phone number.");
    }
    const res = await fetch("/api/auth/passkey/verify", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ flowId: opt.flowId, response }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data?.error || "This passkey didn't work.");
    if (data.twoStepRequired && data.ticket) {
      const done = await new Promise<TwoStepResult>((resolve, reject) => {
        setTwoStep({ ticket: data.ticket, resetAvailableAt: data.resetAvailableAt ?? null, resolve, reject });
      });
      updateAuth({ user: done.user, token: done.token });
      return;
    }
    updateAuth({ user: data.user, token: data.token });
  }, [updateAuth]);

  const user = authState.user;
  const token = authState.token;

  const setAuth = useCallback((newToken: string, newUser: UserWithOrg) => {
    updateAuth({ user: newUser, token: newToken });
  }, [updateAuth]);

  const value: AuthContextType = {
    user,
    token,
    isAuthenticated: !!user && !!token,
    isSuperAdmin: user?.role === USER_ROLES.SUPER_ADMIN,
    isCompanyAdmin: user?.role === USER_ROLES.COMPANY_ADMIN,
    isAgent: user?.role === USER_ROLES.AGENT,
    isConsumer: user?.role === USER_ROLES.CONSUMER,
    isInvestor: user?.role === USER_ROLES.INVESTOR,
    
    requestOtp: requestOtpMutation.mutateAsync,
    isRequestingOtp: requestOtpMutation.isPending,
    requestOtpError: requestOtpMutation.error,
    
    verifyOtp: verifyOtpMutation.mutateAsync,
    isVerifyingOtp: verifyOtpMutation.isPending,
    verifyOtpError: verifyOtpMutation.error,
    
    companySignup: companySignupMutation.mutateAsync,
    isSigningUp: companySignupMutation.isPending,
    signupError: companySignupMutation.error,
    
    setAuth,
    signInWithPasskey,
    logout,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
      {twoStep && (
        <TwoStepDialog
          ticket={twoStep.ticket}
          resetAvailableAt={twoStep.resetAvailableAt}
          onDone={(r) => { twoStep.resolve(r); setTwoStep(null); }}
          onCancel={(reason) => { twoStep.reject(new Error(reason)); setTwoStep(null); }}
        />
      )}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
