import { classifyPanelSwipe, type PanelSwipeDirection } from "../lib/panelSwipe";
import { useStableCallback } from "./useStableCallback";

export function usePanelSwipe(
  enabled: boolean,
  direction: PanelSwipeDirection,
  onSwipe: () => void,
) {
  const handleSwipe = useStableCallback(onSwipe);
  return (element: HTMLElement | null) => {
    if (!enabled || !element) return;
    const document = element.ownerDocument;
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    let start: Touch | undefined;

    document.addEventListener(
      "touchstart",
      (event) => {
        start = undefined;
        if (event.touches.length !== 1 || document.getSelection()?.isCollapsed === false) return;
        const path = event.composedPath();
        if (!path.includes(element)) return;
        for (const target of path) {
          if (target instanceof Element) {
            if (target.matches("input, textarea, select, [role='textbox']")) return;
            if (target instanceof HTMLElement && target.isContentEditable) return;
            if (
              target.scrollWidth > target.clientWidth &&
              /^(auto|scroll|overlay)$/.test(getComputedStyle(target).overflowX)
            ) {
              return;
            }
          }
          if (target === element) break;
        }
        start = event.touches[0];
      },
      options,
    );
    document.addEventListener(
      "touchend",
      (event) => {
        const origin = start;
        start = undefined;
        const end = event.changedTouches[0];
        if (
          origin &&
          end &&
          end.identifier === origin.identifier &&
          event.changedTouches.length === 1 &&
          event.touches.length === 0 &&
          document.getSelection()?.isCollapsed !== false &&
          classifyPanelSwipe(origin, end) === direction
        ) {
          handleSwipe();
        }
      },
      options,
    );
    document.addEventListener(
      "touchcancel",
      () => {
        start = undefined;
      },
      options,
    );
    return () => controller.abort();
  };
}
