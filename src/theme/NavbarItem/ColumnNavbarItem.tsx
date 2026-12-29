import React from 'react';
import clsx from 'clsx';
import DefaultNavbarItem from '@theme/NavbarItem/DefaultNavbarItem';
import {
  SITE_COLUMNS,
  THOUSAND_GPU_COLUMN,
  type SiteColumnConfig,
} from '@site/src/columns';
import DraftBadge from '@site/src/components/DraftBadge';
import {useEffectiveSidebarName} from '@site/src/sidebarContext';
import {SectionLabel} from './sectionLabel';

type Props = {
  mobile?: boolean;
  label?: string;
  className?: string;
  columnId?: SiteColumnConfig['id'];
};

export default function ColumnNavbarItem({
  mobile,
  label,
  className,
  columnId,
}: Props): JSX.Element {
  const column =
    SITE_COLUMNS.find((col) => col.id === columnId) ?? THOUSAND_GPU_COLUMN;
  const active = useEffectiveSidebarName() === column.sidebarId;
  const status = column.writingStatus;

  return (
    <DefaultNavbarItem
      mobile={mobile}
      label={
        <>
          <SectionLabel name={column.icon} text={label ?? column.title} />
          {mobile && status && (
            <DraftBadge label={status.badge} title={status.summary} />
          )}
        </>
      }
      to={column.homePath}
      title={status ? `${column.title}（${status.summary}）` : undefined}
      className={clsx('navbar-column-link', className)}
      isActive={() => active}
    />
  );
}
