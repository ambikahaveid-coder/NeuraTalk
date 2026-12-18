import { useQuery } from "@tanstack/react-query";

/**
 * Languages that can be spoken on a call, from the server's one list
 * (server/call-language.ts via /api/group-chats/languages?include=text).
 * Text-only chat languages (Odia, Italian, Dutch) are never returned.
 *
 * There is deliberately no built-in fallback list: if the server can't be
 * reached, only "Auto-detect" (when asked for) is offered and `isError` is
 * set, so a page never shows a language whose voice hasn't been verified.
 */
export type VoiceLanguage = { code: string; name: string; native: string };

const NATIVE: Record<string, string> = {
  en: "English", es: "Español", hi: "हिन्दी", te: "తెలుగు", ta: "தமிழ்", kn: "ಕನ್ನಡ",
  ml: "മലയാളം", mr: "मराठी", gu: "ગુજરાતી", bn: "বাংলা", pa: "ਪੰਜਾਬੀ", ur: "اردو",
  fr: "Français", de: "Deutsch", ja: "日本語", ko: "한국어", zh: "中文", ar: "العربية",
  pt: "Português", ru: "Русский",
};

export const AUTO_DETECT: VoiceLanguage = { code: "auto", name: "Auto-detect", native: "Automatic" };

type ServerLanguage = { code: string; name: string; text?: boolean; voice?: boolean };

export function voiceOnly(list: ServerLanguage[]): VoiceLanguage[] {
  return list
    .filter((l) => l && typeof l.code === "string" && l.voice === true)
    .map((l) => ({ code: l.code, name: l.name, native: NATIVE[l.code] ?? l.name }));
}

async function fetchVoiceLanguages(apiBase: string): Promise<VoiceLanguage[]> {
  const res = await fetch(`${apiBase}/api/group-chats/languages?include=text`);
  if (!res.ok) throw new Error(`Languages request failed (${res.status})`);
  const body = await res.json();
  if (!Array.isArray(body)) throw new Error("Unexpected languages response");
  const list = voiceOnly(body);
  if (list.length === 0) throw new Error("No call languages returned");
  return list;
}

export function useVoiceLanguages(options: { includeAuto?: boolean; apiBase?: string } = {}) {
  const apiBase = options.apiBase ?? "";
  const query = useQuery({
    queryKey: ["voice-languages", apiBase],
    queryFn: () => fetchVoiceLanguages(apiBase),
    staleTime: 60 * 60 * 1000,
    retry: 2,
  });
  const fromServer = query.data ?? [];
  const languages = options.includeAuto ? [AUTO_DETECT, ...fromServer] : fromServer;
  return {
    languages,
    isLoading: query.isLoading,
    isError: query.isError,
    retry: () => query.refetch(),
    isVoiceLanguage: (code: string) => code === "auto" ? Boolean(options.includeAuto) : fromServer.some((l) => l.code === code),
  };
}
