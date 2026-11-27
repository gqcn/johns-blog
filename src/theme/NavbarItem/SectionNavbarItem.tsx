import React from 'react';
import clsx from 'clsx';
import DefaultNavbarItem from '@theme/NavbarItem/DefaultNavbarItem';
import {SectionLabel, sectionIconForPath} from './sectionLabel';

type Props = {
  mobile?: boolean;
  label?: string;
  to?: string;
  className?: string;
  activeBasePath?: string;
  activeBaseRegex?: string;
  isDropdownItem?: boolean;
  activeClassName?: string;
};

export default function SectionNavbarItem({
  mobile,
  label,
  to,
  className,
  activeBasePath,
  activeBaseRegex,
  isDropdownItem,
  activeClassName,
}: Props): JSX.Element {
  const text = label ?? '';
  const icon = sectionIconForPath(to);
  return (
    <DefaultNavbarItem
      mobile={mobile}
      isDropdownItem={isDropdownItem}
      label={icon ? <SectionLabel name={icon} text={text} /> : text}
      to={to}
      className={clsx('navbar-column-link', className)}
      activeBasePath={activeBasePath}
      activeBaseRegex={activeBaseRegex}
      activeClassName={activeClassName}
    />
  );
}
