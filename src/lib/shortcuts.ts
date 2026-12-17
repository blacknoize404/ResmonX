// App-wide keyboard shortcuts: Ctrl+1…9 and Ctrl+Tab switch sections, Ctrl+F
// goes to the section's table filter, and typing with nothing editable focused
// starts filtering (the key lands in the filter because focus moves first).
import { useEffect } from "react";
import type { TabId } from "@/lib/tabs";

const editable = (el: Element | null) =>
  !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable);

// the visible section's first table filter
function sectionFilter(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(".content input[data-table-filter]");
}

// an open dialog or menu keeps the keyboard
const overlayOpen = () => !!document.querySelector('[role="dialog"], [role="menu"], [role="alertdialog"]');

export function useShortcuts(order: TabId[], tab: TabId, setTab: (t: TabId) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || overlayOpen()) return;
      const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
      if (ctrl && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        const next = order[Number(e.key) - 1];
        if (next) {
          e.preventDefault();
          setTab(next);
        }
        return;
      }
      if (ctrl && e.key === "Tab") {
        e.preventDefault();
        const i = order.indexOf(tab);
        setTab(order[(i + (e.shiftKey ? order.length - 1 : 1)) % order.length]);
        return;
      }
      if (ctrl && !e.shiftKey && e.key.toLowerCase() === "f") {
        const f = sectionFilter();
        if (f) {
          e.preventDefault();
          f.focus();
          f.select();
        }
        return;
      }
      // type-to-filter: one printable character, no modifiers, nothing editable focused
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== " " && !editable(document.activeElement)) {
        const f = sectionFilter();
        if (f) {
          f.focus();
          f.setSelectionRange(f.value.length, f.value.length);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, tab, setTab]);
}
