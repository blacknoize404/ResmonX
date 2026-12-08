import { ShieldAlertIcon, LoaderIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requestAdmin, useAdmin } from "@/lib/admin";
import { useI18n } from "@/lib/i18n";

function useRequest() {
  const { t } = useI18n();
  return () =>
    void requestAdmin({
      ok: t("admin.ok"),
      cancelled: t("admin.cancelled"),
      failed: t("admin.failed"),
    });
}

// Top bar: shown only while monitoring runs without admin rights.
export function AdminButton() {
  const { elevated, busy } = useAdmin();
  const { t } = useI18n();
  const request = useRequest();
  if (elevated !== false) return null;
  return (
    <button className="widget-btn" onClick={request} disabled={busy} title={t("admin.hint")}>
      {busy ? <LoaderIcon className="animate-spin" /> : <ShieldAlertIcon />}
      <span>{t("admin.button")}</span>
    </button>
  );
}

// Notice for a section that needs admin rights, with the button to get them.
// The button only shows while not elevated: with admin rights the section is
// off for another reason, and asking again would change nothing.
export function AdminNotice({ text }: { text: string }) {
  const { elevated, busy } = useAdmin();
  const { t } = useI18n();
  const request = useRequest();
  return (
    <div className="notice notice-action">
      <span>{text}</span>
      {elevated === false && (
        <Button variant="outline" size="sm" onClick={request} disabled={busy}>
          {t("admin.button")}
        </Button>
      )}
    </div>
  );
}
