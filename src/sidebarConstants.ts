/** Default full-site sidebar for normal sections under `docs/docs`. */
export const mainSidebarId = 'mainSidebar';

/** Query parameter key used to override a doc's default sidebar. */
export const SIDEBAR_QUERY_KEY = 'sidebar';

/** Query parameter value selecting `mainSidebar` when opening column docs from normal sections. */
export const MAIN_SIDEBAR_QUERY_VALUE = 'main';

/**
 * `document.documentElement.dataset` key set by the inline `<head>` script
 * when a query parameter overrides the statically pre-rendered sidebar.
 */
export const SIDEBAR_PENDING_DATASET_KEY = 'sidebarOverridePending';
