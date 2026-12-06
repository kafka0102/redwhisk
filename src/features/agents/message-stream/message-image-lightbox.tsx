import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";

export interface MessageLightboxImage {
  id: string;
  src: string;
  alt: string;
  title?: string;
  width?: number | null;
  height?: number | null;
}

export interface MessageImageLightboxProps {
  images: readonly MessageLightboxImage[];
  initialIndex?: number;
  onClose: () => void;
}

const ZOOM_MIN = 50;
const ZOOM_MAX = 300;
const ZOOM_STEP = 25;
const ZOOM_DEFAULT = 100;

function clampIndex(index: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(index, total - 1));
}

function clampZoom(zoom: number): number {
  return Math.max(ZOOM_MIN, Math.min(zoom, ZOOM_MAX));
}

export function MessageImageLightbox({
  images,
  initialIndex = 0,
  onClose,
}: MessageImageLightboxProps) {
  const { t } = useI18n();
  const [currentIndex, setCurrentIndex] = useState(() =>
    clampIndex(initialIndex, images.length),
  );
  const [zoom, setZoom] = useState(ZOOM_DEFAULT);

  const total = images.length;
  const safeIndex = clampIndex(currentIndex, total);
  const currentImage = total > 0 ? images[safeIndex] : null;
  const hasMultiple = total > 1;
  const canGoPrev = hasMultiple && safeIndex > 0;
  const canGoNext = hasMultiple && safeIndex < total - 1;

  const handlePrev = useCallback(() => {
    setCurrentIndex((prev) => {
      const next = clampIndex(prev - 1, total);
      if (next !== prev) {
        setZoom(ZOOM_DEFAULT);
      }
      return next;
    });
  }, [total]);

  const handleNext = useCallback(() => {
    setCurrentIndex((prev) => {
      const next = clampIndex(prev + 1, total);
      if (next !== prev) {
        setZoom(ZOOM_DEFAULT);
      }
      return next;
    });
  }, [total]);

  useEffect(() => {
    if (total === 0) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "ArrowLeft" && canGoPrev) {
        event.preventDefault();
        handlePrev();
        return;
      }
      if (event.key === "ArrowRight" && canGoNext) {
        event.preventDefault();
        handleNext();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [canGoNext, canGoPrev, handleNext, handlePrev, onClose, total]);

  if (currentImage === null) {
    return null;
  }

  const displayTitle =
    currentImage.title !== undefined && currentImage.title.length > 0
      ? currentImage.title
      : currentImage.alt;

  return (
    <div
      className="agents-image-lightbox__backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={displayTitle || t("agentsFeature.imageLightboxDialogLabel")}
        className="agents-image-lightbox__panel"
      >
        <div className="agents-image-lightbox__head">
          <div className="agents-image-lightbox__title-group">
            <h3 className="agents-image-lightbox__title">{displayTitle}</h3>
            {hasMultiple ? (
              <span className="agents-image-lightbox__counter">
                {t("agentsFeature.imageLightboxCounter", {
                  current: safeIndex + 1,
                  total,
                })}
              </span>
            ) : null}
          </div>

          <div className="agents-image-lightbox__controls">
            {hasMultiple ? (
              <div className="agents-image-lightbox__nav-group">
                <button
                  type="button"
                  className="agents-image-lightbox__btn"
                  aria-label={t("agentsFeature.imageLightboxPrev")}
                  disabled={!canGoPrev}
                  onClick={handlePrev}
                >
                  <ChevronLeft aria-hidden="true" size={14} strokeWidth={1.8} />
                </button>
                <button
                  type="button"
                  className="agents-image-lightbox__btn"
                  aria-label={t("agentsFeature.imageLightboxNext")}
                  disabled={!canGoNext}
                  onClick={handleNext}
                >
                  <ChevronRight
                    aria-hidden="true"
                    size={14}
                    strokeWidth={1.8}
                  />
                </button>
              </div>
            ) : null}

            <div className="agents-image-lightbox__zoom-group">
              <button
                type="button"
                className="agents-image-lightbox__btn"
                aria-label={t("agentsFeature.imageLightboxZoomOut")}
                disabled={zoom <= ZOOM_MIN}
                onClick={() => setZoom((prev) => clampZoom(prev - ZOOM_STEP))}
              >
                <ZoomOut aria-hidden="true" size={14} strokeWidth={1.8} />
              </button>
              <output className="agents-image-lightbox__zoom-value">
                {zoom}%
              </output>
              <button
                type="button"
                className="agents-image-lightbox__btn"
                aria-label={t("agentsFeature.imageLightboxZoomIn")}
                disabled={zoom >= ZOOM_MAX}
                onClick={() => setZoom((prev) => clampZoom(prev + ZOOM_STEP))}
              >
                <ZoomIn aria-hidden="true" size={14} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className="agents-image-lightbox__btn agents-image-lightbox__btn--reset"
                aria-label={t("agentsFeature.imageLightboxZoomReset")}
                disabled={zoom === ZOOM_DEFAULT}
                onClick={() => setZoom(ZOOM_DEFAULT)}
              >
                {ZOOM_DEFAULT}%
              </button>
            </div>

            <button
              type="button"
              className="agents-image-lightbox__btn"
              aria-label={t("agentsFeature.imageLightboxClose")}
              onClick={onClose}
            >
              <X aria-hidden="true" size={14} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className="agents-image-lightbox__stage">
          <img
            className="agents-image-lightbox__img"
            src={currentImage.src}
            alt={currentImage.alt}
            width={currentImage.width ?? undefined}
            height={currentImage.height ?? undefined}
            style={{ transform: `scale(${zoom / 100})` }}
          />
        </div>
      </div>
    </div>
  );
}
