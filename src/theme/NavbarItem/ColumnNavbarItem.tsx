import React from 'react';
import clsx from 'clsx';
import DefaultNavbarItem from '@theme/NavbarItem/DefaultNavbarItem';
import {thousandGpuSidebarId} from '@site/src/thousandGpuColumn';
import {
  thousandGpuColumnHomeHref,
  useEffectiveSidebarName,
} from '@site/src/sidebarContext';
import {SectionLabel} from './sectionLabel';

type Props = {
  mobile?: boolean;
  label?: string;
  className?: string;
};

export default function ColumnNavbarItem({
  mobile,
  label,
  className,
}: Props): JSX.Element {
  const active = useEffectiveSidebarName() === thousandGpuSidebarId;

  return (
    <DefaultNavbarItem
      mobile={mobile}
      label={
        <SectionLabel name="cluster" text={label ?? 'AI Infra千卡集群实战'} />
      }
      to={thousandGpuColumnHomeHref}
      className={clsx('navbar-column-link', className)}
      isActive={() => active}
    />
  );
}
