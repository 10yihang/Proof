import { useState, type ReactNode } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { MagnifyingGlass } from "@phosphor-icons/react";
import { t } from "../i18n";
interface Command {
  label: string;
  icon: ReactNode;
  detail?: string;
  run: () => void;
  disabled?: boolean;
}
export function CommandList({ actions }: { actions: Command[] }) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const filtered = actions
    .filter((action) =>
      `${action.label} ${action.detail ?? ""}`.toLowerCase().includes(term),
    )
    .sort((a, b) => Number(!!a.disabled) - Number(!!b.disabled));
  return (
    <Combobox.Root<Command>
      items={filtered}
      filter={null}
      itemToStringLabel={(action) => action.label}
      value={null}
      onValueChange={(action) => {
        if (action && !action.disabled) action.run();
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      open
      inline
      autoHighlight
    >
      <div className="command-search">
        <MagnifyingGlass size={19} className="text-muted-foreground" />
        <Combobox.Input
          autoFocus
          data-autofocus
          aria-label={t("搜索命令")}
          placeholder={t("搜索命令…")}
          className="min-w-0 flex-1 bg-transparent text-[15px] outline-none"
        />
      </div>
      <Combobox.List className="proof-command-list" aria-label={t("可用命令")}>
        {(action: Command) => (
          <Combobox.Item
            key={action.label}
            value={action}
            disabled={action.disabled}
            className="command-option"
          >
            {action.icon}
            <span>{action.label}</span>
            {action.detail && (
              <small className="ml-auto max-w-48 truncate text-muted-foreground">
                {action.detail}
              </small>
            )}
            {action.disabled && (
              <small className="ml-auto">{t("当前不可用")}</small>
            )}
          </Combobox.Item>
        )}
      </Combobox.List>
      <Combobox.Empty>
        <div className="grid h-[min(360px,55vh)] place-items-center text-[13px] text-muted-foreground">
          {t("没有匹配的命令")}
        </div>
      </Combobox.Empty>
      <footer className="command-hints">
        <kbd>↑</kbd>
        <kbd>↓</kbd>
        {t("切换命令")}
        <kbd>↵</kbd>
        {t("运行命令")}
        <kbd>Esc</kbd>
        {t("关闭")}
      </footer>
    </Combobox.Root>
  );
}
