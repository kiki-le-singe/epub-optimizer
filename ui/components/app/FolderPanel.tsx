import type { ReactNode } from "react";
import type { FolderProblem } from "../../../src/ui/folder-types.js";
import type { FolderControls } from "../../lib/folder.js";
import type { Translate } from "../../lib/i18n.js";
import { Button } from "../ui/button.js";
import { Card, CardContent } from "../ui/card.js";

/** Card of a task on a folder: what it is, how it goes, and what the user can do about it. */
export function FolderPanel({
  id,
  kicker,
  title,
  status,
  live,
  problem,
  controls,
  action,
  t,
  children,
}: {
  id: string;
  kicker: string;
  title: string;
  status: string;
  /** Announces the status: it no longer changes with each book. */
  live: boolean;
  problem: FolderProblem;
  controls: FolderControls;
  action?: ReactNode;
  t: Translate;
  children?: ReactNode;
}): ReactNode {
  return (
    <Card id={id} className="mt-6 rounded-2xl">
      <CardContent className="p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="mb-1 text-[9px] tracking-widest text-primary-text">{kicker}</p>
            <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
            <p className="mt-1 text-xs text-muted-foreground" role={live ? "status" : undefined}>
              {status}
            </p>
            {problem.error && (
              <p className="mt-2 text-xs break-words whitespace-pre-wrap text-destructive">
                {problem.error}
              </p>
            )}
          </div>
          {action}
        </div>
        {problem.locked && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5">
            <p id="unlock-description" className="text-[11px] text-muted-foreground">
              {t("watchUnlockDescription")}
            </p>
            <Button
              id="unlock"
              type="button"
              variant="outline"
              size="sm"
              disabled={controls.busy}
              aria-describedby="unlock-description"
              onClick={() => void controls.unlock()}
            >
              {t("watchUnlock")}
            </Button>
          </div>
        )}
        {children}
      </CardContent>
    </Card>
  );
}
