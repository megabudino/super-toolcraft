import { cn } from "@/lib/cn";
import { hueFor, initials } from "@/lib/visual";

export function Avatar({
  name,
  seed,
  src,
  size = "md",
  square = false,
  className,
}: {
  name: string;
  seed?: string;
  /** Image URL (e.g. a workspace image). Without it: initials on a gradient. */
  src?: string | null;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  square?: boolean;
  className?: string;
}) {
  const hue = hueFor(seed ?? name);
  const sizes = { xs: "size-4 text-[7px]", sm: "size-5 text-[9px]", md: "size-6 text-[10px]", lg: "size-9 text-[13px]", xl: "size-16 text-xl" };
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- small authenticated image, not worth next/image
      <img aria-hidden alt="" src={src} className={cn("shrink-0 object-cover", square ? (size === "xl" ? "rounded-xl" : "rounded-md") : "rounded-full", sizes[size], className)} />
    );
  }
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center font-semibold tracking-tight text-white/90", square ? (size === "xl" ? "rounded-xl" : "rounded-md") : "rounded-full", sizes[size], className)}
      style={{ background: `linear-gradient(135deg, oklch(0.6 0.15 ${hue}), oklch(0.45 0.14 ${(hue + 50) % 360}))` }}
    >
      {initials(name)}
    </span>
  );
}
