import React from 'react';
import clsx from 'clsx';
import {useLocation} from '@docusaurus/router';
import DefaultNavbarItem from '@theme/NavbarItem/DefaultNavbarItem';
import {thousandGpuSidebarId} from '@site/src/thousandGpuColumn';
import {useEffectiveSidebarName} from '@site/src/sidebarContext';
import {SectionLabel, sectionIconForPath} from './sectionLabel';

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
 * Prefix-matches `/ai` like a plain nav link, except when the active page is
 * rendered inside the 千卡专栏 sidebar (which highlights the column item).
 */
export default function AiNavbarItem({
  mobile,
  label,
  className,
}: Props): JSX.Element {
  const {pathname} = useLocation();
  const inColumn = useEffectiveSidebarName() === thousandGpuSidebarId;

  return (
    <DefaultNavbarItem
      mobile={mobile}
      label={
        <SectionLabel
          name={sectionIconForPath(aiSectionPath) ?? 'ai'}
          text={label ?? 'AI技术'}
        />
      }
      to={aiSectionPath}
      className={clsx('navbar-column-link', className)}
      isActive={() => !inColumn && isAiSectionPath(pathname)}
    />
  );
}
