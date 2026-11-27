import React from 'react';
import clsx from 'clsx';
import DropdownNavbarItem from '@theme/NavbarItem/DropdownNavbarItem';
import {SectionLabel, type SectionIconName} from './sectionLabel';

type Props = React.ComponentProps<typeof DropdownNavbarItem> & {
  icon?: SectionIconName;
};

export default function MoreNavbarItem({
  label,
  className,
  icon = 'more',
  ...props
}: Props): JSX.Element {
  const text = typeof label === 'string' ? label : '更多';
  return (
    <DropdownNavbarItem
      {...props}
      className={clsx('navbar-column-link', className)}
      label={<SectionLabel name={icon} text={text} />}
    />
  );
}
