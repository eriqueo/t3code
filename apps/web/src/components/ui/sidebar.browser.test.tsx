import { page, userEvent } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { SidebarProvider, SidebarTrigger } from "./sidebar";

it("restores collapsed and expanded desktop state after remounting", async () => {
  await page.viewport(1280, 800);
  const storageKey = "sidebar_persistence_test";
  localStorage.removeItem(storageKey);
  const layout = () => (
    <SidebarProvider storageKey={storageKey}>
      <SidebarTrigger />
    </SidebarProvider>
  );
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(trigger);
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  }
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(trigger);
  }
  await using screen = await render(layout(), { router: false /* no routes involved */ });
  await expect
    .element(screen.getByRole("button", { name: "Toggle Sidebar" }))
    .toHaveAttribute("aria-pressed", "true");
  localStorage.removeItem(storageKey);
});

it("opens the phone sidebar on a chat swipe but leaves the editor and browser edge alone", async () => {
  await page.viewport(390, 844);
  await using _size = { [Symbol.asyncDispose]: () => page.viewport(1280, 800) };
  await using screen = await render(
    <SidebarProvider openOnMobileSwipe>
      <SidebarTrigger />
      <div data-testid="history">
        <textarea aria-label="Draft" />
      </div>
    </SidebarProvider>,
    { router: false /* no routes involved */ },
  );
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  const swipe = (target: Element, x: number) => {
    const point = (clientX: number) => new Touch({ identifier: 1, target, clientX, clientY: 100 });
    target.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [point(x)] }));
    target.dispatchEvent(
      new TouchEvent("touchend", { bubbles: true, changedTouches: [point(x + 100)] }),
    );
  };
  const history = screen.getByTestId("history").element();
  swipe(screen.getByRole("textbox").element(), 50);
  swipe(history, 5);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  swipe(history, 50);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
});
