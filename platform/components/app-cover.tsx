import { cn } from "@/lib/cn";
import { coverStyle } from "@/lib/visual";

/**
 * Cover of an app: its cover image (apps/<slug>/cover.*) when it has one, otherwise a generative
 * gradient "canvas" with the Toolcraft dot grid on top.
 */
export function AppCover({
  seed,
  title,
  src,
  className,
  compact = false,
}: {
  seed: string;
  title: string;
  src?: string;
  className?: string;
  compact?: boolean;
}) {
  if (src) {
    return (
      <div aria-hidden data-title={title} className={cn("relative overflow-hidden bg-[oklch(0.19_0_0)]", className)}>
        {/* eslint-disable-next-line @next/next/no-img-element -- served by the /a route behind auth, not by next/image */}
        <img src={src} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
      </div>
    );
  }
  return (
    <div aria-hidden data-title={title} className={cn("relative overflow-hidden", className)} style={coverStyle(seed)}>
      <div
        aria-hidden
        className="absolute inset-0 opacity-60"
        style={{
          backgroundImage: "radial-gradient(circle at 1.5px 1.5px, rgb(255 255 255 / 0.22) 1.2px, transparent 0)",
          backgroundSize: compact ? "10px 10px" : "16px 16px",
        }}
      />
    </div>
  );
}
