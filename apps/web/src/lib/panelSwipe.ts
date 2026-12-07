export type PanelSwipeDirection = "left" | "right";

type Point = { clientX: number; clientY: number };

export function classifyPanelSwipe(start: Point, end: Point): PanelSwipeDirection | null {
  const dx = end.clientX - start.clientX;
  const dy = end.clientY - start.clientY;
  // Leave the browser's edge navigation gesture available.
  if (start.clientX < 20 || Math.abs(dx) < 48 || Math.abs(dx) <= 1.5 * Math.abs(dy)) {
    return null;
  }
  return dx < 0 ? "left" : "right";
}
