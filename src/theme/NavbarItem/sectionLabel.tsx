import React from 'react';
import {
  getSectionIcon,
  sectionIconForPath,
  type SectionIconName,
} from '@site/src/sectionIcons';

export {sectionIconForPath, type SectionIconName};

export function SectionLabel({
  name,
  text,
}: {
  name: SectionIconName;
  text: string;
}): JSX.Element {
  const Icon = getSectionIcon(name);
  return (
    <>
      <Icon
        className="navbar-column-icon"
        size={15}
        strokeWidth={1.75}
        aria-hidden="true"
      />
      {text}
    </>
  );
}
