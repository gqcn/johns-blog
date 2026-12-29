/**
 * Ejected from @docusaurus/theme-classic to register custom Prism languages
 * (such as `tree` / `treeview` for directory topology code blocks).
 */
import siteConfig from '@generated/docusaurus.config';
import type * as PrismNamespace from 'prismjs';
import {TREE_PRISM_GRAMMAR} from '@site/src/utils/treeCodeBlock';

export default function prismIncludeLanguages(
  PrismObject: typeof PrismNamespace,
): void {
  const {
    themeConfig: {prism},
  } = siteConfig;
  const {additionalLanguages} = prism as {additionalLanguages: string[]};

  const globalWithPrism = globalThis as typeof globalThis & {
    Prism?: typeof PrismNamespace;
  };
  const PrismBefore = globalWithPrism.Prism;
  globalWithPrism.Prism = PrismObject;

  additionalLanguages.forEach((lang) => {
    if (lang === 'php') {
      // eslint-disable-next-line global-require
      require('prismjs/components/prism-markup-templating.js');
    }
    // eslint-disable-next-line global-require, import/no-dynamic-require
    require(`prismjs/components/prism-${lang}`);
  });

  PrismObject.languages.tree = TREE_PRISM_GRAMMAR;
  PrismObject.languages.treeview = TREE_PRISM_GRAMMAR;

  delete globalWithPrism.Prism;
  if (typeof PrismBefore !== 'undefined') {
    globalWithPrism.Prism = PrismBefore;
  }
}
