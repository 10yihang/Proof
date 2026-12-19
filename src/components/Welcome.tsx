import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { useClientStorage } from "../api";
import {
  ArrowRight,
  FolderOpen,
  GitBranch,
  MagnifyingGlass,
  PushPin,
  X,
} from "@phosphor-icons/react";
import proofIcon from "../../src-tauri/icons/128x128@2x.png";
import { demoChanges, demoDiff } from "../demo";
import { t } from "../i18n";
import type { Workspace } from "../types";
import { APP_VERSION } from "../version";
import { Button } from "./ui/controls";

export function ProofMark({ large = false }: { large?: boolean }) {
  return (
    <img
      className={`proof-mark ${large ? "large" : ""}`}
      width={large ? 58 : 27}
      height={large ? 58 : 27}
      src={proofIcon}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}

export function Welcome({
  recent,
  removeRecent,
  onError,
  busy,
  chooseFolder,
  openWorkspace,
  startDemo,
}: {
  recent: Workspace[];
  removeRecent: (path: string) => Promise<void>;
  onError: (error: unknown) => void;
  busy: boolean;
  chooseFolder: () => void;
  openWorkspace: (path: string) => void;
  startDemo: () => void;
}) {
  const storage = useClientStorage();
  const [pins, setPins] = useState(new Set<string>());
  const [query, setQuery] = useState("");
  const [home, setHome] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isTauri())
      void homeDir()
        .then((dir) => setHome(dir.replace(/\/?$/, "/")))
        .catch(() => {});
  }, []);
  useEffect(() => {
    if (!recent.length) {
      setQuery("");
      return;
    }
    try {
      setPins(storage.pinnedIds());
    } catch {
      setPins(new Set());
    }
  }, [recent, storage]);
  function togglePin(id: string) {
    try {
      const pin = !pins.has(id);
      storage.setPinned(id, pin);
      setPins(storage.pinnedIds());
      if (pin) list.current?.scrollTo(0, 0);
    } catch (error) {
      onError(error);
    }
  }
  const needle = query
    .trim()
    .replace(/^~\//, () => home || "~/")
    .toLowerCase();
  const projects = recent
    .filter(
      (w) => !needle || `${w.name} ${w.path}`.toLowerCase().includes(needle),
    )
    .sort((a, b) => Number(pins.has(b.id)) - Number(pins.has(a.id)));
  return (
    <main className="welcome">
      <div className="welcome-content">
        <div className="welcome-main">
          <div className="welcome-brand">
            <ProofMark large />
            Proof
          </div>
          <h1>{t("打开仓库，开始工作")}</h1>
          <p className="welcome-description">
            {t("逐行审查修改，选择要提交的代码。")}
          </p>
          <Button
            className="button primary welcome-open"
            onClick={chooseFolder}
            disabled={busy}
          >
            <FolderOpen size={19} />
            {t("打开本地仓库")}
          </Button>
          <Button className="demo-link" onClick={startDemo}>
            {t("体验演示 Worktree ")}
            <ArrowRight size={15} />
          </Button>
        </div>
        {recent.length > 0 ? (
          <section className="recent-projects" aria-label={t("最近打开")}>
            <div className="recent-heading">
              <h2>{t("最近打开")}</h2>
              <div className="recent-search">
                <MagnifyingGlass size={15} />
                <input
                  ref={input}
                  aria-label={t("搜索仓库")}
                  placeholder={t("搜索仓库")}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    list.current?.scrollTo(0, 0);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape") setQuery("");
                    if (e.key === "Enter" && projects.length && !busy)
                      openWorkspace(projects[0].path);
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      list.current
                        ?.querySelector<HTMLButtonElement>(".recent-open")
                        ?.focus();
                    }
                  }}
                />
                {query && (
                  <Button
                    aria-label={t("清除搜索")}
                    onClick={() => {
                      setQuery("");
                      input.current?.focus();
                    }}
                  >
                    <X size={13} />
                  </Button>
                )}
              </div>
            </div>
            <div
              className="recent-list"
              ref={list}
              style={{ "--recent-count": recent.length } as React.CSSProperties}
              onKeyDown={(event) => {
                if (
                  !(event.target instanceof HTMLElement) ||
                  !event.target.matches(".recent-open")
                )
                  return;
                const row = event.target.parentElement;
                if (
                  !row ||
                  (event.key !== "ArrowDown" && event.key !== "ArrowUp")
                )
                  return;
                event.preventDefault();
                const next =
                  event.key === "ArrowDown"
                    ? row.nextElementSibling
                    : row.previousElementSibling;
                if (next)
                  next
                    .querySelector<HTMLButtonElement>(".recent-open")
                    ?.focus();
                else if (event.key === "ArrowUp") input.current?.focus();
              }}
            >
              {!projects.length && <p role="status">{t("没有匹配的仓库")}</p>}
              {projects.map((w) => {
                const pinned = pins.has(w.id);
                const label = pinned ? t("取消固定仓库") : t("固定仓库");
                return (
                  <div key={w.id} className="recent-row">
                    <Button
                      className="recent-open"
                      disabled={busy}
                      onClick={() => openWorkspace(w.path)}
                    >
                      <FolderOpen size={18} weight="duotone" />
                      <span>
                        <strong>{w.name}</strong>
                        <small title={w.path}>
                          {home && w.path.startsWith(home)
                            ? `~/${w.path.slice(home.length)}`
                            : w.path}
                        </small>
                      </span>
                    </Button>
                    <Button
                      className="recent-tool"
                      title={label}
                      aria-label={`${label} ${w.name}`}
                      aria-pressed={pinned}
                      disabled={busy}
                      onClick={() => togglePin(w.id)}
                    >
                      <PushPin size={15} weight={pinned ? "fill" : "regular"} />
                    </Button>
                    <Button
                      className="recent-tool"
                      title={t("从最近项目移除")}
                      aria-label={`${t("从最近项目移除")} ${w.name}`}
                      disabled={busy}
                      onClick={() => void removeRecent(w.path).catch(onError)}
                    >
                      <X size={14} />
                    </Button>
                  </div>
                );
              })}
            </div>
          </section>
        ) : (
          <div className="welcome-diff">
            <div>
              <GitBranch size={16} />
              {demoChanges.files[0].path}
              <span>{t("演示数据")}</span>
            </div>
            <pre>
              {demoDiff(demoChanges.files[0])
                .hunks[0].lines.slice(4)
                .map((line, index) => (
                  <code key={index} data-kind={line.kind}>
                    <span>{line.newLine ?? line.oldLine}</span>
                    {line.kind === "add"
                      ? "+"
                      : line.kind === "delete"
                        ? "−"
                        : " "}
                    {line.content}
                  </code>
                ))}
            </pre>
          </div>
        )}
      </div>
      <footer className="welcome-footer">
        <span>{t("本地代码审查工作台")}</span>
        <span className="version">{APP_VERSION}</span>
      </footer>
    </main>
  );
}
