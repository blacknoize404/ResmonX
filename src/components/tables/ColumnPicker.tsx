import type { Table } from "@tanstack/react-table";
import { Columns3Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useI18n } from "@/lib/i18n";

// "Columns" button: a checkbox per column that can be hidden. The table owns
// the visibility state (DataTable persists it in settings).
export function ColumnPicker<T>({ table, onReset }: { table: Table<T>; onReset: () => void }) {
  const { t } = useI18n();
  const columns = table.getAllLeafColumns().filter((c) => c.getCanHide());
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <Columns3Icon />
          {t("table.columns")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-2">
        <div className="col-picker" role="group" aria-label={t("table.columns")}>
          {columns.map((c) => {
            const label = typeof c.columnDef.header === "string" ? c.columnDef.header : c.id;
            return (
              <label key={c.id} className="col-pick">
                <input
                  type="checkbox"
                  className="opt-switch"
                  checked={c.getIsVisible()}
                  onChange={c.getToggleVisibilityHandler()}
                />
                {label}
              </label>
            );
          })}
        </div>
        <div className="col-picker-foot">
          <Button variant="ghost" size="sm" onClick={onReset}>
            {t("table.columnsReset")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
