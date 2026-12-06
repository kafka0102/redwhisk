import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  MessageImageLightbox,
  type MessageLightboxImage,
} from "./message-image-lightbox";

const SAMPLE_IMAGES: MessageLightboxImage[] = [
  {
    id: "img-1",
    src: "blob:http://localhost/1",
    alt: "First diagram",
    title: "architecture.png",
    width: 800,
    height: 600,
  },
  {
    id: "img-2",
    src: "blob:http://localhost/2",
    alt: "Second diagram",
    title: "flow.webp",
    width: 1024,
    height: 512,
  },
];

describe("MessageImageLightbox", () => {
  it("renders nothing when images array is empty", () => {
    const { container } = render(
      <MessageImageLightbox images={[]} onClose={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders single image dialog without multi-image counter or navigation buttons", () => {
    render(
      <MessageImageLightbox images={[SAMPLE_IMAGES[0]]} onClose={vi.fn()} />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("architecture.png")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "First diagram" })).toHaveAttribute(
      "src",
      "blob:http://localhost/1",
    );
    expect(screen.queryByText("1 / 1")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Previous image" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Next image" }),
    ).not.toBeInTheDocument();
  });

  it("supports zoom in, zoom out, reset, and clamps within 50%-300%", async () => {
    const user = userEvent.setup();
    render(
      <MessageImageLightbox images={[SAMPLE_IMAGES[0]]} onClose={vi.fn()} />,
    );

    const zoomOut = screen.getByRole("button", { name: "Zoom out" });
    const zoomIn = screen.getByRole("button", { name: "Zoom in" });
    const zoomReset = screen.getByRole("button", { name: "Reset zoom" });
    const zoomStatus = screen.getByRole("status");
    const img = screen.getByRole("img", { name: "First diagram" });

    expect(zoomStatus).toHaveTextContent("100%");
    expect(zoomReset).toBeDisabled();

    await user.click(zoomIn);
    expect(zoomStatus).toHaveTextContent("125%");
    expect(img).toHaveStyle({ transform: "scale(1.25)" });
    expect(zoomReset).toBeEnabled();

    await user.click(zoomReset);
    expect(zoomStatus).toHaveTextContent("100%");

    // Clamp to 50% minimum
    for (let i = 0; i < 4; i += 1) {
      await user.click(zoomOut);
    }
    expect(zoomStatus).toHaveTextContent("50%");
    expect(zoomOut).toBeDisabled();

    // Clamp to 300% maximum
    for (let i = 0; i < 12; i += 1) {
      await user.click(zoomIn);
    }
    expect(zoomStatus).toHaveTextContent("300%");
    expect(zoomIn).toBeDisabled();
  });

  it("navigates multiple images with buttons and ArrowLeft/ArrowRight respecting boundaries", async () => {
    const user = userEvent.setup();
    render(<MessageImageLightbox images={SAMPLE_IMAGES} onClose={vi.fn()} />);

    const prevButton = screen.getByRole("button", { name: "Previous image" });
    const nextButton = screen.getByRole("button", { name: "Next image" });

    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(prevButton).toBeDisabled();
    expect(nextButton).toBeEnabled();

    await user.click(nextButton);
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getByText("flow.webp")).toBeInTheDocument();
    expect(prevButton).toBeEnabled();
    expect(nextButton).toBeDisabled();

    // Modifier keys should not trigger navigation
    fireEvent.keyDown(window, { key: "ArrowLeft", ctrlKey: true });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
  });

  it("closes on Escape key, close button, and backdrop click without closing on panel click", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { container } = render(
      <MessageImageLightbox
        images={SAMPLE_IMAGES}
        initialIndex={1}
        onClose={onClose}
      />,
    );

    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    // Clicking inside dialog panel does not close
    await user.click(screen.getByText("flow.webp"));
    expect(onClose).not.toHaveBeenCalled();

    // Modifier + Escape does not close
    fireEvent.keyDown(window, { key: "Escape", shiftKey: true });
    expect(onClose).not.toHaveBeenCalled();

    // Plain Escape closes
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Backdrop click closes
    const backdrop = container.querySelector(
      ".agents-image-lightbox__backdrop",
    );
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);
    expect(onClose).toHaveBeenCalledTimes(2);

    // Close button closes
    await user.click(
      screen.getByRole("button", { name: "Close image preview" }),
    );
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
