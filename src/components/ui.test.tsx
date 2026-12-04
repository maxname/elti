import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Segmented, Switch } from "./ui";

describe("Segmented", () => {
  const options = [
    { value: "list", label: "List" },
    { value: "grid", label: "Grid" },
  ] as const;

  it("is a radio group with the current value checked", () => {
    render(<Segmented label="View" value="grid" onChange={() => {}} options={[...options]} />);
    expect(screen.getByRole("radiogroup", { name: "View" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Grid" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "List" })).toHaveAttribute("aria-checked", "false");
  });

  it("reports the option that was clicked", () => {
    const onChange = vi.fn();
    render(<Segmented label="View" value="grid" onChange={onChange} options={[...options]} />);
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(onChange).toHaveBeenCalledWith("list");
  });
});

describe("Switch", () => {
  it("flips its state when clicked", () => {
    const onChange = vi.fn();
    render(<Switch label="Tunnel" on={false} onChange={onChange} />);
    const control = screen.getByRole("switch", { name: "Tunnel" });
    expect(control).toHaveAttribute("aria-checked", "false");
    fireEvent.click(control);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});
