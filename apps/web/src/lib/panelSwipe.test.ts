import { expect, it } from "vite-plus/test";
import { classifyPanelSwipe } from "./panelSwipe";

it.each([
  { x: 20, dx: 48, dy: 0, direction: "right" },
  { x: 120, dx: -60, dy: -30, direction: "left" },
  { x: 19, dx: 100, dy: 0, direction: null },
  { x: 120, dx: -47, dy: 0, direction: null },
  { x: 120, dx: 60, dy: 40, direction: null },
  { x: 120, dx: 25, dy: 90, direction: null },
])(
  "classifies a swipe from x=$x with delta ($dx, $dy) as $direction",
  ({ x, dx, dy, direction }) => {
    expect(
      classifyPanelSwipe({ clientX: x, clientY: 100 }, { clientX: x + dx, clientY: 100 + dy }),
    ).toBe(direction);
  },
);
