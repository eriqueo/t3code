import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

/** A section of the work panel that stays folded until it is asked for. */
export function PanelFold(props: {
  title: ReactNode;
  aside?: ReactNode;
  open: boolean;
  /** Null while something inside, such as an unsaved draft, must stay in view. */
  onToggle: (() => void) | null;
  children: ReactNode;
}) {
  const heading = (
    <>
      {props.title}
      {props.aside === undefined ? null : (
        <span className="font-normal text-muted-foreground text-xs">{props.aside}</span>
      )}
    </>
  );
  return (
    <section className="flex min-w-0 flex-col gap-2 border-border border-t pt-2">
      <h3 className="font-medium text-sm">
        {props.onToggle === null ? (
          <span className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">{heading}</span>
        ) : (
          <button
            type="button"
            aria-expanded={props.open}
            className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
            onClick={props.onToggle}
          >
            {heading}
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "ms-auto size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                props.open && "rotate-90",
              )}
            />
          </button>
        )}
      </h3>
      {props.open ? props.children : null}
    </section>
  );
}
