import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { forwardRef, useEffect, useRef, useState, type ComponentPropsWithoutRef, type ComponentRef, type HTMLAttributes } from "react";
import { cn } from "../lib/cn.js";
import { DialogOverlay, DialogPortal } from "./Dialog.js";

/**
 * Browser-history integration for sheets: opening one pushes a history entry (same URL), so the
 * platform back button (Android gesture/button, browser back) closes the sheet instead of leaving
 * the page under it. Sheets stack: one back press closes the topmost. Closing a sheet any other way
 * steps back over its entry silently (suppressed), unless the entry is already gone (the sheet's own
 * link navigated somewhere), which the `uiSheet` state marker identifies.
 */
interface OpenSheet {
  viaPop: boolean;
  close: () => void;
}
const openSheets: OpenSheet[] = [];
let suppressPops = 0;
let listenerAttached = false;
function attachPopListener() {
  if (listenerAttached || typeof window === "undefined") return;
  listenerAttached = true;
  window.addEventListener("popstate", () => {
    if (suppressPops > 0) {
      suppressPops--;
      return;
    }
    const top = openSheets.at(-1);
    if (top) {
      top.viaPop = true;
      top.close();
    }
  });
}

/**
 * A dialog that slides up from the bottom on phones (thumb reach, like a
 * native action sheet) and is a centred dialog from `sm` up. Same parts and
 * behaviour as `Dialog` (Radix), so focus trapping and Escape work alike —
 * plus back-button support (see above).
 */
export function Sheet(props: ComponentPropsWithoutRef<typeof DialogPrimitive.Root>) {
  const [uncontrolled, setUncontrolled] = useState(props.defaultOpen ?? false);
  const open = props.open ?? uncontrolled;
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    if (!open) return;
    attachPopListener();
    const entry: OpenSheet = {
      viaPop: false,
      close: () => {
        if (latest.current.open === undefined) setUncontrolled(false);
        latest.current.onOpenChange?.(false);
      },
    };
    openSheets.push(entry);
    window.history.pushState({ uiSheet: true }, "");
    return () => {
      const i = openSheets.indexOf(entry);
      if (i >= 0) openSheets.splice(i, 1);
      if (!entry.viaPop && (window.history.state as { uiSheet?: boolean } | null)?.uiSheet) {
        suppressPops++;
        window.history.back();
      }
    };
  }, [open]);

  return (
    <DialogPrimitive.Root
      {...props}
      open={open}
      onOpenChange={(value) => {
        if (props.open === undefined) setUncontrolled(value);
        props.onOpenChange?.(value);
      }}
    />
  );
}
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;

export const SheetContent = forwardRef<ComponentRef<typeof DialogPrimitive.Content>, ComponentPropsWithoutRef<typeof DialogPrimitive.Content>>(
  ({ className, children, ...props }, ref) => (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col gap-4 overflow-y-auto rounded-t-2xl border-t border-border bg-background p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-lg",
          "sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:pb-5",
          className,
        )}
        {...props}
      >
        {/* Grab handle: a visual cue that this is a sheet, on phones only. */}
        <div aria-hidden className="mx-auto -mt-2 h-1.5 w-10 shrink-0 rounded-full bg-muted sm:hidden" />
        {children}
        <DialogPrimitive.Close className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2">
          <X className="h-5 w-5" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  ),
);
SheetContent.displayName = "SheetContent";

export function SheetHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col gap-1 pr-8", className)} {...props} />;
}

export const SheetTitle = forwardRef<ComponentRef<typeof DialogPrimitive.Title>, ComponentPropsWithoutRef<typeof DialogPrimitive.Title>>(
  ({ className, ...props }, ref) => (
    <DialogPrimitive.Title ref={ref} className={cn("text-lg font-semibold leading-none tracking-tight", className)} {...props} />
  ),
);
SheetTitle.displayName = "SheetTitle";

export const SheetDescription = forwardRef<ComponentRef<typeof DialogPrimitive.Description>, ComponentPropsWithoutRef<typeof DialogPrimitive.Description>>(
  ({ className, ...props }, ref) => <DialogPrimitive.Description ref={ref} className={cn("text-sm text-muted-foreground", className)} {...props} />,
);
SheetDescription.displayName = "SheetDescription";
