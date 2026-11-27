import React from 'react';
import clsx from 'clsx';
import {useLocation} from '@docusaurus/router';
import DefaultNavbarItem from '@theme/NavbarItem/DefaultNavbarItem';
import {
  isThousandGpuColumnPath,
  useThousandGpuColumnMode,
} from '@site/src/thousandGpuColumnMode';
import {SectionLabel} from './sectionLabel';

type Props = {
  mobile?: boolean;
  label?: string;
  className?: string;
};

const aiSectionPath = '/ai';

function isAiSectionPath(pathname: string): boolean {
  return pathname === aiSectionPath || pathname.startsWith(`${aiSectionPath}/`);
}

/**
 * Prefix-matches `/ai` like a plain nav link. While the 千卡专栏 item has
 * opened its own sidebar, this item stays inactive. A direct visit or the
 * full AI技术 sidebar still highlights it.
 */
export default function AiNavbarItem({
  mobile,
  label,
  className,
}: Props): JSX.Element {
  const columnMode = useThousandGpuColumnMode();
  const {pathname} = useLocation();
  const openedColumn = columnMode && isThousandGpuColumnPath(pathname);

  return (
    <DefaultNavbarItem
      mobile={mobile}
      label={<SectionLabel name="ai" text={label ?? 'AI技术'} />}
      to={aiSectionPath}
      className={clsx('navbar-column-link', className)}
      isActive={() => !openedColumn && isAiSectionPath(pathname)}
    />
  );
}
