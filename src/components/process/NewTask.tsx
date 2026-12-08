import { useState, type FormEvent } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import { runTask } from "@/lib/tauri";

// "New task" (Task Manager's Run new task): a program, document, folder or URL,
// opened from the window process so it never inherits the helper's admin rights.
export function NewTaskButton() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [cmd, setCmd] = useState("");
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!cmd.trim() || busy) return;
    setBusy(true);
    try {
      await runTask(cmd, admin);
      setOpen(false);
      setCmd("");
    } catch (err) {
      if (String(err) !== "cancelled") toast.error(t("task.failed", { e: String(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <PlusIcon />
        {t("task.button")}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <form onSubmit={(e) => void submit(e)} className="contents">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("task.title")}</AlertDialogTitle>
              <AlertDialogDescription>{t("task.desc")}</AlertDialogDescription>
            </AlertDialogHeader>
            <Input
              autoFocus
              aria-label={t("task.title")}
              placeholder="notepad, cmd, C:\…, https://…"
              value={cmd}
              onChange={(e) => setCmd(e.target.value)}
              className="mono"
            />
            <label className="task-admin">
              <input
                type="checkbox"
                className="opt-switch"
                checked={admin}
                onChange={(e) => setAdmin(e.target.checked)}
              />
              {t("task.admin")}
            </label>
            <AlertDialogFooter>
              <AlertDialogCancel type="button">{t("confirm.cancel")}</AlertDialogCancel>
              <Button type="submit" disabled={!cmd.trim() || busy}>
                {t("task.run")}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
