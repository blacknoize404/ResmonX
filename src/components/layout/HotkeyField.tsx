import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { getHotkey, setHotkey, type Hotkey } from "@/lib/tauri";

// Win32 RegisterHotKey modifier bits
const MOD = { alt: 1, ctrl: 2, shift: 4, win: 8 };
const MODIFIER_KEYS = ["Control", "Alt", "Shift", "Meta", "AltGraph"];

// "KeyK" -> "K", "Digit5" -> "5", "Insert" stays
const keyName = (code: string) => code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad/, "Num ");

/** Options row control: shows the show/hide hotkey and records a new one. */
export function HotkeyField() {
  const { t } = useI18n();
  const [hk, setHk] = useState<Hotkey | null>(null);
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    void getHotkey().then(setHk);
  }, []);

  const save = async (next: Hotkey | null) => {
    try {
      await setHotkey(next);
      setHk(next);
      if (next) toast.success(t("hotkey.saved", { k: next.label }));
    } catch (e) {
      toast.error(String(e) === "taken" ? t("hotkey.taken", { k: next?.label ?? "" }) : `Error: ${e}`);
    }
  };

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(false);
      if (MODIFIER_KEYS.includes(e.key)) return; // wait for the actual key
      const fkey = /^F\d{1,2}$/.test(e.code);
      const mods =
        (e.ctrlKey ? MOD.ctrl : 0) | (e.altKey ? MOD.alt : 0) | (e.shiftKey ? MOD.shift : 0) | (e.metaKey ? MOD.win : 0);
      // a bare letter would steal it from every app: require a modifier, except F-keys
      if (!mods && !fkey) return;
      const label = [
        e.ctrlKey && "Ctrl",
        e.altKey && "Alt",
        e.shiftKey && t("hotkey.shift"),
        e.metaKey && "Win",
        keyName(e.code),
      ]
        .filter(Boolean)
        .join("+");
      setRecording(false);
      // keyCode is the Windows virtual-key code RegisterHotKey wants
      void save({ mods, vk: e.keyCode, label });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording]);

  return (
    <span className="hotkey-field">
      <span className={recording ? "hotkey-rec" : "mono"}>
        {recording ? t("hotkey.press") : (hk?.label ?? t("hotkey.none"))}
      </span>
      <Button variant="outline" size="sm" onClick={() => setRecording((r) => !r)}>
        {recording ? t("confirm.cancel") : t("hotkey.change")}
      </Button>
      {hk && !recording && (
        <Button variant="ghost" size="sm" onClick={() => void save(null)}>
          {t("hotkey.clear")}
        </Button>
      )}
    </span>
  );
}
