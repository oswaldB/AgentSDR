import Image from "next/image";
import { cn } from "@/utils/cn";
import { brandDisplayClass } from "./font";
import type { MascotCycle } from "./mascotFrames";

/** The Rahan badge is shared by the app chrome, favicon and Apple touch icon. */
const LOGO_SIZE = 1254;
const LOGO_SRC = "/rahan-logo.png";

/** Retained for call-site compatibility; the supplied badge is a static mark. */
export type Walk = { walk?: MascotCycle; walkOn?: "always" | "hover" };

export function AppIcon({ className }: { className?: string; small?: boolean } & Walk) {
  return (
    <Image
      src={LOGO_SRC}
      alt=""
      aria-hidden="true"
      width={LOGO_SIZE}
      height={LOGO_SIZE}
      sizes="32px"
      className={cn("block shrink-0 object-contain", className)}
    />
  );
}

/** The badge without a wordmark. */
export function AgentMark({ className }: { className?: string }) {
  return (
    <Image
      src={LOGO_SRC}
      alt=""
      aria-hidden="true"
      width={LOGO_SIZE}
      height={LOGO_SIZE}
      className={cn("block object-contain", className)}
    />
  );
}

/**
 * Tile and name together. The name takes the surrounding text colour, so
 * it follows the theme; pass a colour in `className` on fixed backgrounds.
 */
export function Logo({
  className,
  iconClassName = "size-7",
  textClassName = "text-[19px]",
  walk,
  walkOn,
}: {
  className?: string;
  iconClassName?: string;
  textClassName?: string;
} & Walk) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <AppIcon small className={iconClassName} walk={walk} walkOn={walkOn} />
      <span className={cn(brandDisplayClass, "leading-none tracking-[-0.025em]", textClassName)}>Rahan</span>
    </span>
  );
}
