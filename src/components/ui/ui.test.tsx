import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Button } from "./button";
import { Chip } from "./chip";
import { Switch } from "./switch";

describe("Button", () => {
  it("fires its handler and exposes its label", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Save key</Button>);
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("cannot be clicked while disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Save key
      </Button>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("Switch", () => {
  it("is named by its label and toggles", async () => {
    let checked = false;
    const { rerender } = render(
      <Switch checked={checked} onCheckedChange={(next) => (checked = next)} label="Keep a request log" />,
    );
    const toggle = screen.getByRole("switch", { name: "Keep a request log" });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await userEvent.click(toggle);
    expect(checked).toBe(true);

    rerender(<Switch checked onCheckedChange={() => {}} label="Keep a request log" />);
    expect(screen.getByRole("switch", { name: "Keep a request log" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("Chip", () => {
  it("keeps the remove control as a sibling, not a nested button", async () => {
    const onRemove = vi.fn();
    render(<Chip onRemove={onRemove}>Ready to use</Chip>);

    const remove = screen.getByRole("button", { name: "Remove Ready to use filter" });
    await userEvent.click(remove);
    expect(onRemove).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  it("reports selection state", () => {
    render(<Chip selected>Free</Chip>);
    expect(screen.getByRole("button", { name: "Free" })).toHaveAttribute("aria-pressed", "true");
  });
});
