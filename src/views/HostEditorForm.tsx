import { type ReactNode, useLayoutEffect, useRef } from "react";

import "./HostEditorForm.css";

/** Keep the sheet title and buttons fixed while its fields scroll. */
export function HostEditorForm({ children }: { children: ReactNode }) {
  const edges = useRef<HTMLDivElement>(null);
  const scrollport = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const frame = edges.current;
    const viewport = scrollport.current;
    const content = rows.current;
    if (!frame || !viewport || !content) return;

    const updateShadows = () => {
      const remaining = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      frame.toggleAttribute("data-scroll-above", viewport.scrollTop > 1);
      frame.toggleAttribute("data-scroll-below", remaining > 1);
    };
    updateShadows();
    viewport.addEventListener("scroll", updateShadows, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateShadows);
    observer?.observe(content);
    observer?.observe(viewport);
    return () => {
      viewport.removeEventListener("scroll", updateShadows);
      observer?.disconnect();
    };
  }, []);

  return (
    <div className="host-form-edges" ref={edges}>
      <div className="sheet-form min-h-0 overflow-y-auto px-6 pt-1 pb-[18px]" ref={scrollport}>
        <div className="host-form-rows flex min-w-0 flex-col gap-2.5" ref={rows}>{children}</div>
      </div>
    </div>
  );
}
