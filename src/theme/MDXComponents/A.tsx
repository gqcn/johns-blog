import React, {type ComponentProps} from 'react';
import Link from '@docusaurus/Link';
import {useSidebarAwareHref} from '@site/src/sidebarContext';

export default function MDXA(props: ComponentProps<typeof Link>): JSX.Element {
  const href = useSidebarAwareHref(props.href);
  return <Link {...props} href={href} />;
}
