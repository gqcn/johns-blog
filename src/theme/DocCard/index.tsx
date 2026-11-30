import React, {type ComponentProps, useMemo} from 'react';
import OriginalDocCard from '@theme-original/DocCard';
import {useSidebarHrefDecorator} from '@site/src/sidebarContext';

type Props = ComponentProps<typeof OriginalDocCard>;
type CardItem = Props['item'];

function decorateCardItem(
  item: CardItem,
  decorateHref: (href: string | undefined) => string | undefined,
): CardItem {
  if (item.type === 'link') {
    const nextHref = decorateHref(item.href);
    return nextHref === item.href ? item : {...item, href: nextHref ?? item.href};
  }
  if (item.type === 'category') {
    const nextHref = item.href ? decorateHref(item.href) : undefined;
    const nextItems = item.items.map((child) =>
      decorateCardItem(child as CardItem, decorateHref),
    );
    const itemsChanged = nextItems.some((child, idx) => child !== item.items[idx]);
    if (nextHref === item.href && !itemsChanged) {
      return item;
    }
    return {
      ...item,
      ...(item.href ? {href: nextHref ?? item.href} : {}),
      items: nextItems,
    };
  }
  return item;
}

export default function DocCardWrapper({item}: Props): JSX.Element {
  const decorateHref = useSidebarHrefDecorator();
  const decoratedItem = useMemo(
    () => decorateCardItem(item, decorateHref),
    [item, decorateHref],
  );
  return <OriginalDocCard item={decoratedItem} />;
}
