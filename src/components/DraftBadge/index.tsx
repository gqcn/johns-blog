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
  /** 自定义徽章文案，默认「草稿」。 */
  label?: string;
  /** 自定义悬停说明文案。 */
  title?: string;
  /** 紧凑尺寸，适合首页切换 Tab、侧边栏眉栏等窄空间。 */
  compact?: boolean;
  className?: string;
};

/** 栏目标题末尾的状态标识：铅笔图标加状态短语（默认「草稿」）。 */
export default function DraftBadge({
  tone = 'default',
  label = '草稿',
  title = '本栏目内容仍在编写和修改中',
  compact = false,
  className,
}: Props): JSX.Element {
  return (
    <span
      className={clsx(
        styles.badge,
        tone === 'onDark' && styles.onDark,
        tone === 'onLight' && styles.onLight,
        compact && styles.compact,
        className,
      )}
      title={title}>
      <PencilLine className={styles.icon} aria-hidden="true" />
      {label}
    </span>
  );
}
