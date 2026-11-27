import React, {useEffect, useRef} from 'react';
import {useLocation} from '@docusaurus/router';
import type {WrapperProps} from '@docusaurus/types';
import Layout from '@theme-original/Layout';
import type LayoutType from '@theme/Layout';
import {
  isThousandGpuColumnPath,
  leaveThousandGpuColumn,
  useThousandGpuColumnMode,
} from '@site/src/thousandGpuColumnMode';

type Props = WrapperProps<typeof LayoutType>;

function ColumnModeReset(): null {
  const {pathname} = useLocation();
  const columnMode = useThousandGpuColumnMode();
  const pathnameRef = useRef(pathname);

  useEffect(() => {
    const pathChanged = pathnameRef.current !== pathname;
    pathnameRef.current = pathname;
    if (pathChanged && columnMode && !isThousandGpuColumnPath(pathname)) {
      leaveThousandGpuColumn();
    }
  }, [pathname, columnMode]);

  return null;
}

export default function LayoutWrapper(props: Props): JSX.Element {
  return (
    <>
      <ColumnModeReset />
      <Layout {...props} />
    </>
  );
}
