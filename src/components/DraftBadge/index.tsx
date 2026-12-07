import React from 'react';
import clsx from 'clsx';
import {PencilLine} from 'lucide-react';

import styles from './styles.module.css';

type Props = {
  /**
   * default 跟随站点主题。
   * onDark 用于首页深色专栏卡片。
   * onLight 用于始终为白底的知识图谱卡片。
   */
  tone?: 'default' | 'onDark' | 'onLight';
  className?: string;
};

/** 栏目标题末尾的草稿标识：铅笔图标加「草稿」二字。 */
export default function DraftBadge({
  tone = 'default',
  className,
}: Props): JSX.Element {
  return (
    <span
      className={clsx(
        styles.badge,
        tone === 'onDark' && styles.onDark,
        tone === 'onLight' && styles.onLight,
        className,
      )}
      title="本栏目内容仍在编写和修改中">
      <PencilLine className={styles.icon} aria-hidden="true" />
      草稿
    </span>
  );
}
