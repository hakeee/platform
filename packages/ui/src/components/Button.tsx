import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../lib/cn.js";

/**
 * Variant names follow shadcn/ui's own convention (`destructive`, not
 * `danger`) - the two apps this was pulled together from already agreed
 * on primary/secondary/danger-or-destructive/link, just under slightly
 * different names.
 */
export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        // Explicit bg-transparent, not just an absent bg-* class: this
        // relies on shadcn's usual assumption that Tailwind preflight
        // already zeroes out a <button>'s background, which doesn't hold
        // for every consumer - a host app with its own pre-Tailwind
        // global `button {}` rule (as Ebba's legacy CSS layer has) can
        // out-rank preflight and paint this variant's background solid,
        // which combined with `text-primary` renders as an unreadable
        // solid-color button.
        link: "bg-transparent text-primary underline-offset-4 hover:underline",
        // bg-transparent explicit for the same reason as `link`.
        ghost: "bg-transparent hover:bg-accent hover:text-accent-foreground",
      },
      size: {
        default: "h-10 px-4 py-2",
        // py-2 added (shadcn's own upstream default omits it here,
        // relying on the same broken preflight assumption described
        // below for the icon size) - without it a consumer's legacy
        // vertical button padding goes untouched by any utility class
        // and wins outright, same bug as the icon size had, just
        // survivable instead of invisible for a button with text.
        sm: "h-9 rounded-md px-3 py-2 [@media(pointer:coarse)]:min-h-10",
        lg: "h-11 rounded-md px-8 py-2",
        // Square, content-less - for an icon-only button (pair with an
        // aria-label, since there's no visible text for it to replace).
        // p-0 explicit, same reasoning as the link variant's
        // bg-transparent above: every other size here sets its own
        // px-*/py-*, which is what actually out-ranks a consumer's
        // legacy `button { padding: ... }` rule - omitting it isn't
        // "no padding", it's "whatever the consumer's own button
        // styling says", which can be wide enough on its own to squeeze
        // a fixed h-9 w-9 box's content area to nothing and hide the icon.
        icon: "h-9 w-9 p-0 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Render as the single child element instead of a <button> - shadcn/Radix's usual escape hatch for e.g. wrapping a link. */
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
});
Button.displayName = "Button";
