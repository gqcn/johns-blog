import React, {type ReactNode} from 'react';
import {useThemeConfig} from '@docusaurus/theme-common';
import {useNavbarSecondaryMenu} from '@docusaurus/theme-common/internal';

function SecondaryMenuBackButton({
  onClick,
}: {
  onClick: () => void;
}): JSX.Element {
  return (
    <button type="button" className="clean-btn navbar-sidebar__back" onClick={onClick}>
      ← 返回主导航
    </button>
  );
}

export default function NavbarMobileSidebarSecondaryMenu(): JSX.Element {
  const isPrimaryMenuEmpty = useThemeConfig().navbar.items.length === 0;
  const secondaryMenu = useNavbarSecondaryMenu();
  return (
    <>
      {!isPrimaryMenuEmpty && (
        <SecondaryMenuBackButton onClick={() => secondaryMenu.hide()} />
      )}
      {secondaryMenu.content as ReactNode}
    </>
  );
}
