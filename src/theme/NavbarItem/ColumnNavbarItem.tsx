import React from 'react';
import clsx from 'clsx';
import {useLocation} from '@docusaurus/router';
import DefaultNavbarItem from '@theme/NavbarItem/DefaultNavbarItem';
import {thousandGpuHomePath} from '@site/src/thousandGpuColumn';
import {
  enterThousandGpuColumn,
  isThousandGpuColumnPath,
  useThousandGpuColumnMode,
} from '@site/src/thousandGpuColumnMode';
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
  const columnMode = useThousandGpuColumnMode();
  const {pathname} = useLocation();
  const active = columnMode && isThousandGpuColumnPath(pathname);

  return (
    <DefaultNavbarItem
      mobile={mobile}
      label={
        <SectionLabel name="cluster" text={label ?? 'AI Infra千卡集群实战'} />
      }
      to={thousandGpuHomePath}
      className={clsx('navbar-column-link', className)}
      isActive={() => active}
      onClick={() => enterThousandGpuColumn()}
    />
  );
}
