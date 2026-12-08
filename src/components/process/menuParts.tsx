import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

// Building blocks shared by the right-click menus (processes, services).

export function Item({
  onClick,
  onMouseEnter,
  destructive,
  disabled,
  active,
  sub,
  title,
  children,
}: {
  onClick?: (e: ReactMouseEvent<HTMLDivElement>) => void;
  onMouseEnter?: (e: ReactMouseEvent<HTMLDivElement>) => void;
  destructive?: boolean;
  disabled?: boolean;
  active?: boolean; // its submenu is open
  sub?: boolean; // opens a submenu
  title?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative flex cursor-pointer items-center rounded-sm px-2 py-1.5 text-sm select-none",
        !disabled && "hover:bg-accent hover:text-accent-foreground",
        active && "bg-accent text-accent-foreground",
        destructive && "text-destructive hover:bg-destructive/10 hover:text-destructive",
        disabled && "cursor-default opacity-50",
      )}
      title={title}
      data-sub={sub ? "" : undefined}
      aria-haspopup={sub ? "menu" : undefined}
      aria-expanded={sub ? !!active : undefined}
      onClick={disabled ? undefined : onClick}
      onMouseEnter={onMouseEnter}
    >
      {children}
      {sub && <ChevronRight className="ml-auto size-4 opacity-60" aria-hidden="true" />}
    </div>
  );
}

export const Separator = () => <div className="-mx-1 my-1 h-px bg-border" />;

export const PANEL =
  "fixed z-[1000] max-h-[calc(100vh-8px)] min-w-52 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md";


/** Keep a menu opened at (x, y) inside the window. */
export function fitMenu(x: number, y: number, el: HTMLElement) {
  return {
    left: Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 4)),
    top: Math.max(4, Math.min(y, window.innerHeight - el.offsetHeight - 4)),
  };
}

/** A submenu beside its item: right of it, or left when that leaves the window. */
export function fitFlyout(anchor: DOMRect, el: HTMLElement) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const right = anchor.right - 2;
  return {
    left: right + w <= window.innerWidth - 4 ? right : Math.max(4, anchor.left - w + 2),
    top: Math.max(4, Math.min(anchor.top - 5, window.innerHeight - h - 4)),
  };
}
