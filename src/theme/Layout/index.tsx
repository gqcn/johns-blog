import React, {useState} from 'react';
import useIsomorphicLayoutEffect from '@docusaurus/useIsomorphicLayoutEffect';
import type {WrapperProps} from '@docusaurus/types';
import Layout from '@theme-original/Layout';
import type LayoutType from '@theme/Layout';
import {
  ClientQueryReadyContext,
  SIDEBAR_PENDING_DATASET_KEY,
  getInitialClientQueryReady,
  markClientQueryReady,
} from '@site/src/sidebarContext';
import SearchMatchLocator from '@site/src/components/SearchMatchLocator';

type Props = WrapperProps<typeof LayoutType>;

export default function LayoutWrapper(props: Props): JSX.Element {
  const [clientQueryReady, setClientQueryReady] = useState(
    getInitialClientQueryReady,
  );

  useIsomorphicLayoutEffect(() => {
    markClientQueryReady();
    if (!clientQueryReady) {
      setClientQueryReady(true);
      return;
    }
    delete document.documentElement.dataset[SIDEBAR_PENDING_DATASET_KEY];
  }, [clientQueryReady]);

  return (
    <ClientQueryReadyContext.Provider value={clientQueryReady}>
      <Layout {...props} />
      <SearchMatchLocator />
    </ClientQueryReadyContext.Provider>
  );
}
