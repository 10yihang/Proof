import { ArrowRight, FolderOpen, GitBranch } from "@phosphor-icons/react";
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
  busy,
  chooseFolder,
  openWorkspace,
  startDemo,
}: {
  recent: Workspace[];
  busy: boolean;
  chooseFolder: () => void;
  openWorkspace: (path: string) => void;
  startDemo: () => void;
}) {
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
          <div className="recent-projects">
            <h2>{t("最近打开")}</h2>
            {recent.map((w) => (
              <Button key={w.id} onClick={() => openWorkspace(w.path)}>
                <FolderOpen size={18} />
                <span>
                  <strong>{w.name}</strong>
                  <small>{w.path}</small>
                </span>
                <ArrowRight size={15} />
              </Button>
            ))}
          </div>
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
