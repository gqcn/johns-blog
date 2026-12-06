import React, {useState} from 'react';
import clsx from 'clsx';
import type {Props} from '@theme/MDXComponents/Img';

import ImageViewer from '../../ImageZoom/ImageViewer';
import styles from './styles.module.css';

type OpenImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

export default function MDXImg({
  onClick,
  className,
  alt,
  ...rest
}: Props): JSX.Element {
  const [view, setView] = useState<OpenImage | null>(null);

  return (
    <>
      <img
        decoding="async"
        loading="lazy"
        {...rest}
        alt={alt ?? ''}
        className={clsx(className, styles.img)}
        onClick={(event) => {
          onClick?.(event);
          if (event.defaultPrevented) {
            return;
          }
          if (
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          ) {
            return;
          }
          if (event.currentTarget.parentElement?.tagName === 'EM') {
            return;
          }
          const src = event.currentTarget.currentSrc || event.currentTarget.src;
          if (!src) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          setView({
            src,
            alt: alt ?? '',
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          });
        }}
      />
      {view && (
        <ImageViewer
          src={view.src}
          alt={view.alt}
          width={view.width}
          height={view.height}
          onClose={() => setView(null)}
        />
      )}
    </>
  );
}
