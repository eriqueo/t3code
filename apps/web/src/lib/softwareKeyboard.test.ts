import { describe, expect, it, vi } from "vite-plus/test";

import {
  createSoftwareKeyboardStore,
  syncDocumentVisualViewportKeyboard,
} from "./softwareKeyboard";

function fixture(options: { native?: boolean; overlay?: boolean; desktop?: boolean } = {}) {
  const viewport = Object.assign(new EventTarget(), { width: 390, height: 844, scale: 1 });
  const keyboard = Object.assign(new EventTarget(), {
    boundingRect: { height: 0 },
    overlaysContent: options.overlay ?? false,
  });
  const win = {
    innerHeight: 844,
    visualViewport: viewport,
    navigator: options.native ? { virtualKeyboard: keyboard } : {},
  };
  const store = createSoftwareKeyboardStore(win as unknown as Window, options.desktop ?? false);
  const resize = (height: number, width = viewport.width, scale = viewport.scale) => {
    Object.assign(viewport, { height, width, scale });
    viewport.dispatchEvent(new Event("resize"));
  };
  const geometry = (height: number) => {
    keyboard.boundingRect.height = height;
    keyboard.dispatchEvent(new Event("geometrychange"));
  };
  return { store, viewport, keyboard, win, resize, geometry };
}

describe("software keyboard detection", () => {
  it("follows native keyboard geometry even when the viewport does not resize", () => {
    const { store, geometry } = fixture({ native: true, overlay: true });
    const observed: boolean[] = [];
    const unsubscribe = store.subscribe(() => observed.push(store.getSnapshot()));
    expect(store.getSnapshot()).toBe(false);

    geometry(300);
    expect(store.getSnapshot()).toBe(true);
    geometry(0);
    expect(store.getSnapshot()).toBe(false);
    expect(observed).toEqual([true, false]);

    unsubscribe();
    geometry(300);
    expect(observed).toEqual([true, false]);
  });

  it.each([false, true])("falls back to viewport changes with native API present: %s", (native) => {
    const { store, resize, keyboard } = fixture({ native });
    const unsubscribe = store.subscribe(() => {});

    resize(500);
    expect(store.getSnapshot()).toBe(true);
    resize(550);
    expect(store.getSnapshot()).toBe(true);
    resize(844);
    expect(store.getSnapshot()).toBe(false);
    expect(keyboard.overlaysContent).toBe(false);
    unsubscribe();
  });

  // regression: #21763 composer Enter sent instead of inserting a newline on software keyboards
  it("detects a docked keyboard when subscribing after it has opened", () => {
    const { store, resize } = fixture();
    resize(500);
    const unsubscribe = store.subscribe(() => {});
    expect(store.getSnapshot()).toBe(true);
    resize(844);
    expect(store.getSnapshot()).toBe(false);
    unsubscribe();
  });

  it("ignores small height changes such as the browser toolbar", () => {
    const { store, resize } = fixture();
    const unsubscribe = store.subscribe(() => {});
    resize(750);
    expect(store.getSnapshot()).toBe(false);
    resize(700);
    expect(store.getSnapshot()).toBe(false);
    unsubscribe();
  });

  it("detects a keyboard that opens in incremental viewport resize steps", () => {
    const { store, resize } = fixture();
    const unsubscribe = store.subscribe(() => {});

    resize(760);
    expect(store.getSnapshot()).toBe(false);
    resize(660);
    expect(store.getSnapshot()).toBe(true);
    resize(500);
    expect(store.getSnapshot()).toBe(true);
    resize(780);
    expect(store.getSnapshot()).toBe(false);
    unsubscribe();
  });

  it("bypasses both native geometry and viewport detection on desktop", () => {
    const { store, geometry, resize } = fixture({ native: true, overlay: true, desktop: true });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    geometry(300);
    resize(500);
    expect(store.getSnapshot()).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe("visual viewport keyboard sync", () => {
  it("tracks height and top offset while the keyboard overlays the layout viewport", () => {
    const viewport = Object.assign(new EventTarget(), {
      width: 390,
      height: 844,
      offsetTop: 0,
      scale: 1,
    });
    const win = Object.assign(new EventTarget(), {
      innerHeight: 844,
      visualViewport: viewport,
      navigator: {},
    });
    const attrs = new Map<string, string>();
    const styles = new Map<string, string>();
    const root = {
      getAttribute: (name: string) => attrs.get(name) ?? null,
      hasAttribute: (name: string) => attrs.has(name),
      setAttribute: (name: string, value: string) => {
        attrs.set(name, value);
      },
      removeAttribute: (name: string) => {
        attrs.delete(name);
      },
      style: {
        setProperty: (name: string, value: string) => {
          styles.set(name, value);
        },
        removeProperty: (name: string) => {
          styles.delete(name);
        },
      },
    } as unknown as HTMLElement;

    const dispose = syncDocumentVisualViewportKeyboard(win as unknown as Window, false, root);
    expect(attrs.has("data-visual-viewport-keyboard")).toBe(false);

    viewport.height = 460;
    viewport.offsetTop = 24;
    viewport.dispatchEvent(new Event("resize"));
    expect(attrs.get("data-visual-viewport-keyboard")).toBe("true");
    expect(styles.get("--visual-viewport-height")).toBe("460px");
    expect(styles.get("--visual-viewport-top")).toBe("24px");

    viewport.offsetTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
    expect(styles.get("--visual-viewport-top")).toBe("0px");

    // Pinch-zoom shrinks visualViewport.height by scale without an overlaying keyboard.
    viewport.height = 422;
    viewport.scale = 2;
    viewport.dispatchEvent(new Event("resize"));
    expect(attrs.has("data-visual-viewport-keyboard")).toBe(false);
    expect(styles.has("--visual-viewport-height")).toBe(false);

    viewport.height = 460;
    viewport.scale = 1;
    viewport.dispatchEvent(new Event("resize"));
    expect(attrs.get("data-visual-viewport-keyboard")).toBe("true");

    dispose();
    expect(attrs.has("data-visual-viewport-keyboard")).toBe(false);
    expect(styles.has("--visual-viewport-height")).toBe(false);
  });
});
