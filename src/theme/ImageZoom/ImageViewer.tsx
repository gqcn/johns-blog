import React, {useCallback, useEffect, useRef, useState} from 'react';
import type {PointerEvent as ReactPointerEvent} from 'react';
import {createPortal} from 'react-dom';
import {Scan, X, ZoomIn, ZoomOut} from 'lucide-react';
import {TransformComponent, TransformWrapper} from 'react-zoom-pan-pinch';
import type {ReactZoomPanPinchRef} from 'react-zoom-pan-pinch';

import styles from './styles.module.css';

/** Space kept between the fitted image and the canvas edge. */
const PAGE_INSET_PX = 16;
const ZOOM_STEP = 0.35;
const MIN_SCALE = 0.05;
const MAX_SCALE = 32;

type Size = {
  width: number;
  height: number;
};

type Props = {
  src: string;
  alt: string;
  width: number;
  height: number;
  onClose: () => void;
};

type ModeFlags = {
  canZoomIn: boolean;
  canZoomOut: boolean;
  fit: boolean;
  natural: boolean;
};

function motionTime(ms: number): number {
  if (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return 0;
  }
  return ms;
}

function nearScale(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * 0.02);
}

function readFitScale(ref: ReactZoomPanPinchRef): number | null {
  const wrapper = ref.instance.wrapperComponent;
  const content = ref.instance.contentComponent;
  if (!wrapper || !content) {
    return null;
  }
  const contentWidth = content.offsetWidth;
  const contentHeight = content.offsetHeight;
  if (
    wrapper.clientWidth < 2 ||
    wrapper.clientHeight < 2 ||
    contentWidth < 1 ||
    contentHeight < 1
  ) {
    return null;
  }
  const availW = Math.max(wrapper.clientWidth - PAGE_INSET_PX * 2, 1);
  const availH = Math.max(wrapper.clientHeight - PAGE_INSET_PX * 2, 1);
  return Math.min(availW / contentWidth, availH / contentHeight);
}

function estimateFit(width: number, height: number): number {
  const viewW = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const viewH = typeof window === 'undefined' ? 800 : window.innerHeight;
  const availW = Math.max(viewW - PAGE_INSET_PX * 2, 1);
  const availH = Math.max(viewH - PAGE_INSET_PX * 2, 1);
  return Math.min(availW / width, availH / height);
}

function flagsFor(scale: number, fitScale: number): ModeFlags {
  return {
    canZoomOut: scale > MIN_SCALE + 0.001,
    canZoomIn: scale < MAX_SCALE - 0.001,
    fit: nearScale(scale, fitScale),
    natural: nearScale(scale, 1),
  };
}

function ImageStage({
  src,
  alt,
  natural,
  onClose,
}: {
  src: string;
  alt: string;
  natural: Size;
  onClose: () => void;
}): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const apiRef = useRef<ReactZoomPanPinchRef | null>(null);
  const fitScaleRef = useRef(estimateFit(natural.width, natural.height));
  const movedRef = useRef(false);
  const trackingRef = useRef(false);
  const originRef = useRef({x: 0, y: 0});
  const [modes, setModes] = useState<ModeFlags>(() =>
    flagsFor(fitScaleRef.current, fitScaleRef.current),
  );

  const syncModes = useCallback((scale: number) => {
    const next = flagsFor(scale, fitScaleRef.current);
    setModes((prev) =>
      prev.canZoomIn === next.canZoomIn &&
      prev.canZoomOut === next.canZoomOut &&
      prev.fit === next.fit &&
      prev.natural === next.natural
        ? prev
        : next,
    );
  }, []);

  const applyFit = useCallback(
    (ref: ReactZoomPanPinchRef, animationTime: number) => {
      const fitScale = readFitScale(ref);
      if (fitScale == null) {
        return;
      }
      fitScaleRef.current = fitScale;
      ref.centerView(fitScale, motionTime(animationTime));
    },
    [],
  );

  useEffect(() => {
    const dialog = dialogRef.current!;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = 'hidden';

    // showModal runs before paint. Measure the real canvas then, and once
    // more on the next frame in case the first layout pass was still 0.
    const fitNow = () => {
      const api = apiRef.current;
      if (api) {
        applyFit(api, 0);
      }
    };
    fitNow();
    const raf = requestAnimationFrame(fitNow);

    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = previousOverflow;
      if (dialog.open) {
        dialog.close();
      }
    };
  }, [applyFit]);

  useEffect(() => {
    const onResize = () => {
      const api = apiRef.current;
      if (!api) {
        return;
      }
      const next = readFitScale(api);
      if (next == null) {
        return;
      }
      const wasFit = nearScale(api.state.scale, fitScaleRef.current);
      fitScaleRef.current = next;
      if (wasFit) {
        api.centerView(next, 0);
      }
      syncModes(wasFit ? next : api.state.scale);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [syncModes]);

  const onCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    trackingRef.current = true;
    movedRef.current = false;
    originRef.current = {x: event.clientX, y: event.clientY};
  };

  const onCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!trackingRef.current || movedRef.current) {
      return;
    }
    if (
      Math.hypot(
        event.clientX - originRef.current.x,
        event.clientY - originRef.current.y,
      ) > 6
    ) {
      movedRef.current = true;
    }
  };

  const onCanvasPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const moved = movedRef.current;
    trackingRef.current = false;
    if (moved || event.target !== event.currentTarget) {
      return;
    }
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className={styles.viewer}
      aria-label={alt ? `图片：${alt}` : '图片查看'}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}>
      <TransformWrapper
        initialScale={fitScaleRef.current}
        minScale={MIN_SCALE}
        maxScale={MAX_SCALE}
        centerOnInit
        limitToBounds={false}
        centerZoomedOut={false}
        wheel={{step: 0.08}}
        doubleClick={{disabled: true}}
        autoAlignment={{disabled: true}}
        panning={{allowLeftClickPan: true, velocityDisabled: true}}
        onInit={(ref) => {
          apiRef.current = ref;
        }}
        onTransform={(ref) => {
          syncModes(ref.state.scale);
        }}>
        {({zoomIn, zoomOut, centerView}) => (
          <div className={styles.stage}>
            <TransformComponent
              wrapperClass={styles.viewport}
              contentClass={styles.photoFrame}
              wrapperProps={{
                onPointerDown: onCanvasPointerDown,
                onPointerMove: onCanvasPointerMove,
                onPointerUp: onCanvasPointerUp,
                onPointerCancel: onCanvasPointerUp,
              }}>
              {/*
                Laid out at the file's pixel size so scale 1 is 正常大小.
                与页面对齐 scales that box to fit inside the canvas.
              */}
              <img
                className={styles.photo}
                src={src}
                alt={alt}
                width={natural.width}
                height={natural.height}
                draggable={false}
                style={{width: natural.width, height: natural.height}}
              />
            </TransformComponent>
            <div className={styles.toolbar} role="toolbar" aria-label="图片查看菜单">
              <button
                type="button"
                className={styles.iconButton}
                aria-label="缩小"
                title="缩小"
                disabled={!modes.canZoomOut}
                onClick={() => zoomOut(ZOOM_STEP)}>
                <ZoomOut aria-hidden="true" />
              </button>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="放大"
                title="放大"
                disabled={!modes.canZoomIn}
                onClick={() => zoomIn(ZOOM_STEP)}>
                <ZoomIn aria-hidden="true" />
              </button>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="与页面对齐"
                title="与页面对齐"
                aria-pressed={modes.fit}
                onClick={() => {
                  const api = apiRef.current;
                  if (api) {
                    applyFit(api, 200);
                  }
                }}>
                <Scan aria-hidden="true" />
              </button>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="正常大小展示"
                title="正常大小展示"
                aria-pressed={modes.natural}
                onClick={() => centerView(1, motionTime(200))}>
                <span className={styles.ratioMark} aria-hidden="true">
                  1:1
                </span>
              </button>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="关闭"
                title="关闭"
                onClick={onClose}>
                <X aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </TransformWrapper>
    </dialog>
  );
}

export default function ImageViewer({
  src,
  alt,
  width,
  height,
  onClose,
}: Props): JSX.Element | null {
  const [natural, setNatural] = useState<Size | null>(
    width > 0 && height > 0 ? {width, height} : null,
  );
  const [failed, setFailed] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (natural) {
      return undefined;
    }
    let cancelled = false;
    const probe = new Image();
    const apply = () => {
      if (cancelled) {
        return;
      }
      if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
        setNatural({width: probe.naturalWidth, height: probe.naturalHeight});
      } else {
        setFailed(true);
      }
    };
    probe.onload = apply;
    probe.onerror = () => {
      if (!cancelled) {
        setFailed(true);
      }
    };
    probe.src = src;
    if (probe.complete) {
      apply();
    }
    return () => {
      cancelled = true;
    };
  }, [natural, src]);

  useEffect(() => {
    if (natural) {
      return undefined;
    }
    const dialog = dialogRef.current;
    if (!dialog) {
      return undefined;
    }
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
      if (dialog.open) {
        dialog.close();
      }
    };
  }, [natural]);

  if (typeof document === 'undefined') {
    return null;
  }

  if (!natural) {
    return createPortal(
      <dialog
        ref={dialogRef}
        className={styles.viewer}
        aria-label={alt ? `图片：${alt}` : '图片查看'}
        onCancel={(event) => {
          event.preventDefault();
          onClose();
        }}>
        <div className={styles.stage}>
          <div className={styles.pending}>
            {failed ? '这张图片无法打开' : '正在打开图片'}
          </div>
          <div className={styles.toolbar} role="toolbar" aria-label="图片查看菜单">
            <button
              type="button"
              className={styles.iconButton}
              aria-label="关闭"
              title="关闭"
              onClick={onClose}>
              <X aria-hidden="true" />
            </button>
          </div>
        </div>
      </dialog>,
      document.body,
    );
  }

  return createPortal(
    <ImageStage src={src} alt={alt} natural={natural} onClose={onClose} />,
    document.body,
  );
}
