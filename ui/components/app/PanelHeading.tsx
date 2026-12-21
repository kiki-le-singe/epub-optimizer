import type { ReactNode } from "react";

export function PanelHeading({
  number,
  children,
}: {
  number: string;
  children: ReactNode;
}): ReactNode {
  return (
    <div className="mb-5 flex items-center gap-3">
      <span className="grid size-6 place-items-center rounded-full border text-[10px] text-muted-foreground">
        {number}
      </span>
      <h2 className="text-sm font-semibold tracking-tight">{children}</h2>
    </div>
  );
}
