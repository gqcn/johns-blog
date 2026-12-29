
import { GlobExcludeDefault } from '@docusaurus/utils';
import type { Options as IdealImageOptions } from '@docusaurus/plugin-ideal-image';
import type * as Preset from '@docusaurus/preset-classic';
import type { Config } from '@docusaurus/types';
import { themes as prismThemes, type PrismTheme } from 'prism-react-renderer';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import { sidebarItemsGenerator } from './sidebars-base-components';
import {
  MAIN_SIDEBAR_QUERY_VALUE,
  SIDEBAR_PENDING_DATASET_KEY,
  SIDEBAR_QUERY_KEY,
  mainSidebarId,
} from './src/sidebarConstants';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { buildSitemapMetadata } = require('./src/plugins/article-dates.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const remarkTableAutoNowrap = require('./src/plugins/remark-table-auto-nowrap.js');


// CommonMark treats CJK letters as neither spaces nor punctuation, so ** fails
// to open or close when one side is Chinese and the other is a symbol
// (backtick, fullwidth bracket, period, quote). These plugins only relax that
// flanking rule. Docs, blog, and pages each own their Markdown pipeline.
const sharedRemarkPlugins = [
  remarkCjkFriendly,
  remarkCjkFriendlyGfmStrikethrough,
  remarkTableAutoNowrap,
];

// Bundled okaidia/dracula omit token types Prism's own CSS colors.
// YAML keys are `atrule`; booleans, null, and anchors are `important`.
// Dracula also omits `number` and `boolean`, so those values stay plain text.
// Dockerfile flags are `property`. Okaidia paints `variable` the same as plain text.
const prismOkaidia: PrismTheme = {
  ...prismThemes.okaidia,
  styles: [
    ...prismThemes.okaidia.styles,
    { types: ['atrule'], style: { color: '#e6db74' } },
    { types: ['important'], style: { color: '#fd971f', fontWeight: 'bold' } },
    { types: ['variable'], style: { color: '#ae81ff' } },
  ],
};

const prismDracula: PrismTheme = {
  ...prismThemes.dracula,
  styles: [
    ...prismThemes.dracula.styles,
    { types: ['atrule', 'property'], style: { color: '#f1fa8c' } },
    { types: ['number', 'boolean'], style: { color: '#bd93f9' } },
    { types: ['important'], style: { color: '#ffb86c', fontWeight: 'bold' } },
  ],
};

// https://docusaurus.io/docs/api/plugins/@docusaurus/plugin-content-docs#markdown-front-matter
// https://docusaurus.io/zh-CN/docs/api/docusaurus-config
const config: Config = {
  title: "John's Blog",
  tagline: "John's Blog",
  favicon: '/img/favicon.ico',
  url: 'https://johng.cn/',
  baseUrl: '/',
  trailingSlash: false,
  i18n: {
    defaultLocale: 'zh-CN',
    locales: ['zh-CN'],
  },
  headTags: [
    {
      tagName: 'link',
      attributes: {
        rel: 'alternate',
        type: 'application/atom+xml',
        href: 'https://johng.cn/feed.xml',
        title: "John's Blog Full Atom Feed",
      },
    },
    {
      tagName: 'link',
      attributes: {
        rel: 'alternate',
        type: 'application/feed+json',
        href: 'https://johng.cn/feed.json',
        title: "John's Blog Full JSON Feed",
      },
    },
    {
      tagName: 'link',
      attributes: {
        rel: 'alternate',
        type: 'text/plain',
        href: 'https://johng.cn/llms.txt',
        title: "John's Blog LLMs.txt Index",
      },
    },
    {
      tagName: 'script',
      attributes: {},
      innerHTML: `(function(){try{var s=new URLSearchParams(window.location.search).get('${SIDEBAR_QUERY_KEY}');if(s==='${MAIN_SIDEBAR_QUERY_VALUE}'||s==='${mainSidebarId}'){document.documentElement.dataset.${SIDEBAR_PENDING_DATASET_KEY}='1';}}catch(e){}})();`,
    },
    {
      tagName: 'script',
      attributes: {},
      innerHTML: `(function(){try{var d=document.documentElement;d.dataset.mermaidJs='1';var raw=sessionStorage.getItem('johng:mermaid-heights:v1');if(!raw)return;var data=JSON.parse(raw);if(!data||typeof data!=='object'||Math.abs((window.innerWidth||0)-(data.vw||0))>120)return;var map=data.h;if(!map||typeof map!=='object')return;var css='';for(var k in map){var v=map[k];if(/^[a-z0-9]+$/.test(k)&&typeof v==='number'&&v>=60&&v<=3000){css+='html[data-mermaid-js="1"] [data-mermaid-key="'+k+'"]{--mermaid-cached-height:'+Math.round(v)+'px}';}}if(css){var st=document.createElement('style');st.id='mermaid-height-cache';st.textContent=css;document.head.appendChild(st);}}catch(e){}})();`,
    },
  ],
  organizationName: '',
  projectName: '',
  onBrokenLinks: 'warn',
  onBrokenMarkdownLinks: 'warn',
  // https://www.docusaurus.cn/blog/releases/3.6#docusaurus-faster
  future: {
    experimental_faster: true,
  },
  // 启用 Markdown 中的 Mermaid 支持
  markdown: {
    mermaid: true,
  },
  presets: [
    [
      'classic',
      {
        // Will be passed to @docusaurus/plugin-content-docs (false to disable)
        docs: {
          routeBasePath: '/',
          sidebarPath: require.resolve('./sidebars.ts'),
          lastVersion: 'current',
          // Link notes in 350-基础组件 are sidebar refs, not standalone pages.
          exclude: [
            ...GlobExcludeDefault,
            'docs/1000-AI技术/800-基础架构/350-基础组件/**',
          ],
          sidebarItemsGenerator,
          remarkPlugins: sharedRemarkPlugins,
        },
        // Will be passed to @docusaurus/plugin-content-blog (false to disable)
        blog: {
          blogSidebarCount: 100,
          remarkPlugins: sharedRemarkPlugins,
        },
        // Will be passed to @docusaurus/plugin-content-pages (false to disable)
        pages: {
          remarkPlugins: sharedRemarkPlugins,
        },
        // Will be passed to @docusaurus/theme-classic.
        theme: {
          customCss: require.resolve('./src/css/custom.css'),
        },
        // Sitemap configuration for better SEO
        sitemap: {
          lastmod: 'date',
          changefreq: 'weekly',
          priority: 0.5,
          ignorePatterns: [
            '/hidden/**',
            '/goframe/**',
            '/data-structures-and-algorithms/**',
            '/tags/**',
            '/search',
            '/blog/tags/**',
            '/blog/authors',
            '/blog/archive',
          ],
          filename: 'sitemap.xml',
          createSitemapItems: async (params) => {
            const { defaultCreateSitemapItems, ...rest } = params;
            const items = await defaultCreateSitemapItems(rest);
            const { permalinkDates, hiddenPermalinks } = buildSitemapMetadata(__dirname);
            let latestSiteDate: string | undefined;
            for (const d of permalinkDates.values()) {
              if (d.updated && (!latestSiteDate || d.updated > latestSiteDate)) {
                latestSiteDate = d.updated;
              }
            }
            const result = [];
            for (const item of items) {
              let pathname = '/';
              try {
                pathname = new URL(item.url).pathname;
              } catch {
                pathname = '/';
              }
              const normalized =
                pathname.length > 1 && pathname.endsWith('/')
                  ? pathname.slice(0, -1)
                  : pathname;
              if (hiddenPermalinks.has(normalized)) {
                continue;
              }
              const dates = permalinkDates.get(normalized);
              let priority = item.priority;
              let lastmod = dates?.updated;
              if (normalized === '/') {
                priority = 1.0;
                lastmod = lastmod ?? latestSiteDate;
              } else if (normalized === '/updates') {
                priority = 0.8;
                lastmod = latestSiteDate;
              } else if (
                normalized === '/ai/infra' ||
                normalized.startsWith('/ai/infra/') ||
                normalized === '/ai/engineering' ||
                normalized.startsWith('/ai/engineering/')
              ) {
                priority = 0.8;
              } else if (dates) {
                priority = 0.7;
              }
              result.push({
                ...item,
                priority,
                ...(lastmod ? { lastmod } : {}),
              });
            }
            return result;
          },
        },
      } satisfies Preset.Options,
    ],
  ],
  // 添加 Mermaid 主题
  themes: ['@docusaurus/theme-mermaid'],
  plugins: [
    require.resolve('./src/plugins/article-dates.js'),
    require.resolve('./src/plugins/ai-ready.js'),
    "docusaurus-numbered-headings",
    [
      '@docusaurus/plugin-client-redirects',
      {
        redirects: [
          {
            from: ['/ai/thousand-gpu-cluster-knowledge-graph', '/ai-infra'],
            to: '/ai/infra',
          },
          {
            from: [
              '/ai/engineering/harness-and-sdd/day0-harness-infrastructure',
              '/ai/engineering/harness-and-sdd/spec-driven-development',
            ],
            to: '/ai/engineering/harness-and-sdd',
          },
          {
            from: [
              '/ai/engineering/rules-and-static-gates/rules-vs-static-tools',
              '/ai/engineering/rules-and-static-gates/progressive-rules-architecture',
            ],
            to: '/ai/engineering/rules-and-static-gates',
          },
          {
            from: [
              '/ai/engineering/codegen-and-skills/deterministic-codegen-in-ai-era',
              '/ai/engineering/codegen-and-skills/engineering-skills-and-domain-constraints',
            ],
            to: '/ai/engineering/codegen-and-skills',
          },
          {
            from: [
              '/ai/engineering/verification-and-review/automated-testing-and-multimodal-e2e',
              '/ai/engineering/verification-and-review/ai-and-human-code-review',
            ],
            to: '/ai/engineering/verification-and-review',
          },
          {
            from: [
              '/ai/engineering/continuous-delivery-lifecycle/end-to-end-iteration-and-repo-workflow',
              '/ai/engineering/continuous-delivery-lifecycle/ci-quality-gates-and-staged-cd',
            ],
            to: '/ai/engineering/continuous-delivery-lifecycle',
          },
        ],
        createRedirects(existingPath: string) {
          if (existingPath.startsWith('/ai/infra/')) {
            return [
              existingPath.replace('/ai/infra/', '/ai/thousand-gpu-cluster/'),
            ];
          }
          return undefined;
        },
      },
    ],
  ],
  themeConfig: {
    metadata: [
      {
        name: 'keywords',
        content: 'AI技术,GPU虚拟化,NVIDIA,vGPU,RDMA,IB,RoCE,网络拓扑,NUMA,Volcano,Kubernetes,云原生,GoFrame,Golang,容器技术,可观测性,OpenTelemetry',
      },
      {
        name: 'description',
        content: 'John\'s Blog - 专注AI技术、云原生、Kubernetes、Volcano、Go开发的技术博客。分享分布式系统、GPU虚拟化、微服务架构等实战经验与深度技术文章。',
      },
      {
        name: 'author',
        content: 'John Guo',
      },
      {
        property: 'og:image',
        content: 'https://johng.cn/img/favicon.png'
      }
    ],
    colorMode: {
      defaultMode: 'light',
      disableSwitch: true,
      respectPrefersColorScheme: false,
    },
    navbar: {
      title: "John's Blog",
      logo: {
        alt: "",
        src: "/img/avatar.png",
        width: 32,
        height: 32,
      },
      items: [
        {
          type: 'custom-aiSection',
          position: 'left',
          label: 'AI技术',
        },
        {
          type: 'custom-columnLink',
          position: 'left',
          columnId: 'thousand-gpu',
          label: 'AI Infra千卡集群实战',
        },
        {
          type: 'custom-columnLink',
          position: 'left',
          columnId: 'ai-engineering',
          label: 'AI工程化设计与实践',
        },
        {
          type: 'custom-moreDropdown',
          label: '更多',
          position: 'left',
          className: 'navbar-more-dropdown',
          items: [
            {
              type: 'custom-sectionLink',
              label: '云原生',
              to: '/cloud-native',
              activeBasePath: '/cloud-native',
            },
            {
              type: 'custom-sectionLink',
              label: '日常笔记',
              to: '/notes',
              activeBasePath: '/notes',
            },
            {
              type: 'custom-sectionLink',
              label: '开发语言',
              to: '/programming',
              activeBasePath: '/programming',
            },
            {
              type: 'custom-sectionLink',
              label: '技术架构',
              to: '/architecture',
              activeBasePath: '/architecture',
            },
            {
              type: 'custom-sectionLink',
              label: '可观测性',
              to: '/observability',
              activeBasePath: '/observability',
            },
            {
              type: 'custom-sectionLink',
              label: '生活笔记',
              to: '/life',
              activeBasePath: '/life',
            },
          ],
        },

        {
          type: 'custom-sectionLink',
          position: 'right',
          label: '全部更新',
          to: '/updates',
          activeBasePath: '/updates',
        },
        {
          type: 'custom-sectionLink',
          position: 'right',
          label: '博客',
          to: '/blog',
          activeBasePath: '/blog',
        },
        {
          type: 'custom-sectionLink',
          position: 'right',
          label: '关于我',
          to: '/aboutme',
          activeBasePath: '/aboutme',
        },
      ],
    },
    // toc目录层级显示设置
    tableOfContents: {
      minHeadingLevel: 2,
      maxHeadingLevel: 3,
    },
    footer: {
      copyright: `Copyright ${new Date().getFullYear()} johng.cn<br /><a class="footer__beian" href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">蜀ICP备2026020342号-2</a>`,
    },
    // 代码块配置
    prism: {
      theme: prismOkaidia,
      darkTheme: prismDracula,
      defaultLanguage: 'go',
      additionalLanguages: ['python', 'bash', 'javascript', 'toml', 'ini', 'yaml', 'makefile', 'java', 'c', 'docker', 'sql', 'powershell'], // 添加语言
      // 默认支持的语言 https://github.com/FormidableLabs/prism-react-renderer/blob/master/packages/generate-prism-languages/index.ts#L9-L23
      // 默认支持的语言 "markup","jsx","tsx","swift","kotlin","objectivec","js-extras","reason","rust","graphql","yaml","go","cpp","markdown","python","json"
    },
  } satisfies Preset.ThemeConfig,
  scripts: [
    {
      src: 'https://hm.baidu.com/hm.js?6b4ae23dc83ee5efe875b7172af6c7c1',
      async: true,
    },
  ],
};

export default config;
