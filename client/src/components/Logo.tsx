import { cn } from "@/lib/utils";

interface LogoProps {
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
  /** Force white text, for logos placed on the navy brand panel in either theme. */
  onDark?: boolean;
  /** Show the "AI COMMUNICATION PLATFORM" tagline under the wordmark. */
  tagline?: boolean;
}

const textSizes = {
  sm: "text-lg",
  md: "text-xl",
  lg: "text-3xl md:text-4xl",
  xl: "text-4xl md:text-5xl",
};

const markHeights = { sm: 20, md: 24, lg: 38, xl: 48 };

/** The NeuraTalk mark: blue ribbon "N" over two silver pills with voice bars
 * (public/logo-mark.svg, same artwork as the app icon; source in docs/brand/). */
export function LogoMark({ height = 24, className }: { height?: number; className?: string }) {
  return <img src="/logo-mark.svg" height={height} width={height} className={className} alt="NeuraTalk" draggable={false} />;
}

/** "NeuraTalk" wordmark: "Neura" in white (or ink on light backgrounds), "Talk" in brand blue. */
export function Logo({ size = "md", className, onDark = false, tagline = false }: LogoProps) {
  return (
    <span className={cn("inline-flex flex-col leading-none", className)} data-testid="logo-neuratalk">
      <span
        className={cn("font-extrabold tracking-tight", textSizes[size])}
        style={{ fontFamily: "'Inter', system-ui, sans-serif", letterSpacing: "-0.02em" }}
      >
        <span className={onDark ? "text-white" : "text-foreground"}>Neura</span>
        <span className="text-[#2788F5]">Talk</span>
      </span>
      {tagline && (
        <span
          className={cn(
            "mt-1 text-[0.6rem] font-semibold tracking-[0.32em]",
            onDark ? "text-white/70" : "text-muted-foreground",
          )}
        >
          AI COMMUNICATION PLATFORM
        </span>
      )}
    </span>
  );
}

export function LogoWithIcon({ size = "md", className, onDark, tagline }: LogoProps) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <LogoMark height={markHeights[size]} />
      <Logo size={size} onDark={onDark} tagline={tagline} />
    </div>
  );
}
