import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import Layout from '@theme/Layout';
import Head from '@docusaurus/Head';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import {usePluginData} from '@docusaurus/useGlobalData';
import clsx from 'clsx';
import StructuredData from '@site/src/components/StructuredData';
import {thousandGpuHomePath} from '@site/src/thousandGpuColumn';
import DraftBadge from '@site/src/components/DraftBadge';
import styles from './index.module.css';

interface HomepageColumnChapter {
  id: string;
  index: number;
  code: string;
  title: string;
  summary: string;
  href: string;
  liveCount: number;
  totalCount: number;
  status: 'done' | 'wip' | 'plan';
  draft?: boolean;
}

interface HomepageArticleItem {
  title: string;
  permalink: string;
  excerpt: string;
  category: string;
  subCategory: string;
  tone: 'cluster' | 'ai-app' | 'infra' | 'other';
  date: string;
}

interface HomepageTab {
  id: string;
  label: string;
  articles: HomepageArticleItem[];
}

interface HomepageBlogItem {
  title: string;
  permalink: string;
  excerpt: string;
  date: string;
}

interface HomepageData {
  stats: {
    docCount: number;
    blogCount: number;
    sectionCount: number;
  };
  column: {
    title: string;
    subtitle: string;
    href: string;
    liveCount: number;
    totalCount: number;
    chapters: HomepageColumnChapter[];
  };
  recentTabs: HomepageTab[];
  recentBlogs: HomepageBlogItem[];
}

interface AiReadyGlobalData {
  homepage?: HomepageData;
}

const structuredData = {
  '@context': 'https://schema.org',
  '@type': 'Blog',
  name: "John's Blog",
  description: '专注AI技术、云原生技术、Kubernetes、Volcano、Go开发的技术博客',
  url: 'https://johng.cn',
  author: {
    '@type': 'Person',
    name: 'John Guo',
    url: 'https://johng.cn/aboutme',
  },
  inLanguage: 'zh-CN',
  keywords:
    'AI技术,GPU虚拟化,Volcano,Kubernetes,云原生,GoFrame,Golang,微服务架构,分布式系统',
};

const EMPTY_HOMEPAGE: HomepageData = {
  stats: {docCount: 0, blogCount: 0, sectionCount: 0},
  column: {
    title: 'AI Infra千卡集群实战：从底层智算集群到云原生训推平台建设',
    subtitle: '',
    href: thousandGpuHomePath,
    liveCount: 0,
    totalCount: 0,
    chapters: [],
  },
  recentTabs: [{id: 'all', label: '全部', articles: []}],
  recentBlogs: [],
};

const useIsoLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

function RecentFilterPills({
  tabs,
  activeId,
  onSelect,
}: {
  tabs: HomepageTab[];
  activeId: string;
  onSelect: (id: string) => void;
}): JSX.Element {
  const listRef = useRef<HTMLDivElement>(null);

  useIsoLayoutEffect(() => {
    const list = listRef.current;
    if (!list) {
      return undefined;
    }

    const fit = () => {
      const buttons = [...list.querySelectorAll('button')];
      if (list.clientWidth <= 0) {
        return;
      }
      buttons.forEach((button) => {
        button.hidden = false;
      });
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const maxWidth = list.clientWidth;
      let used = 0;
      buttons.forEach((button, index) => {
        const next = index === 0 ? button.offsetWidth : used + gap + button.offsetWidth;
        const fits = index === 0 || next <= maxWidth + 0.5;
        button.hidden = !fits;
        if (fits) {
          used = next;
        }
      });
      const active = buttons.find(
        (button) => button.getAttribute('aria-selected') === 'true',
      );
      if (active?.hidden) {
        onSelect(tabs[0]?.id ?? 'all');
      }
    };

    fit();
    let cancelled = false;
    const observed = list.parentElement ?? list;
    const observer = new ResizeObserver(() => {
      if (!cancelled) {
        fit();
      }
    });
    observer.observe(observed);
    const fonts = document.fonts;
    if (fonts) {
      fonts.ready.then(() => {
        if (!cancelled) {
          fit();
        }
      }).catch(() => undefined);
    }
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [tabs, activeId, onSelect]);

  return (
    <div
      ref={listRef}
      className={styles.filterPills}
      role="tablist"
      aria-label="文档分类筛选">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={activeId === tab.id}
          className={clsx(
            styles.filterPill,
            activeId === tab.id && styles.filterPillActive,
          )}
          onClick={() => onSelect(tab.id)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}

function getCategoryToneClass(tone: HomepageArticleItem['tone']): string {
  switch (tone) {
    case 'ai-app':
      return styles.catAiApp;
    case 'infra':
      return styles.catInfra;
    case 'other':
      return styles.catOther;
    default:
      return '';
  }
}

export default function Home(): JSX.Element {
  const pluginData = usePluginData('ai-ready') as AiReadyGlobalData | undefined;
  const homepage = pluginData?.homepage ?? EMPTY_HOMEPAGE;
  const {stats, column, recentTabs, recentBlogs} = homepage;

  const [activeTabId, setActiveTabId] = useState<string>(
    recentTabs[0]?.id ?? 'all',
  );

  const activeTab =
    recentTabs.find((tab) => tab.id === activeTabId) ?? recentTabs[0];

  const wechatQrUrl = useBaseUrl('/img/wechat-qrcode.jpg');
  const mountainImgUrl = useBaseUrl('/img/moutain1.png');
  const feedXmlUrl = useBaseUrl('/feed.xml');
  const llmsTxtUrl = useBaseUrl('/llms.txt');

  const chapterRemainder = column.chapters.length % 3;
  const progressPct =
    column.totalCount > 0
      ? Math.round((column.liveCount / column.totalCount) * 100)
      : 0;

  return (
    <Layout>
      <Head>
        <title>John&apos;s Blog</title>
        <meta
          name="description"
          content="专注AI技术、云原生技术、Kubernetes、Volcano、Go开发的技术博客。分享分布式系统、GPU虚拟化、微服务架构等实战经验与深度技术文章。"
        />
        <meta property="og:type" content="website" />
        <meta
          property="og:title"
          content="John's Blog - AI技术与云原生技术博客"
        />
        <meta
          property="og:description"
          content="专注AI技术、云原生技术、Kubernetes、Volcano、Go开发。分享分布式系统、GPU虚拟化、微服务架构等实战经验。"
        />
        <meta property="og:url" content="https://johng.cn/" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta
          name="twitter:title"
          content="John's Blog - AI技术与云原生技术博客"
        />
        <meta
          name="twitter:description"
          content="专注AI技术、云原生技术、Kubernetes、Volcano、Go开发。"
        />
        <link rel="canonical" href="https://johng.cn/" />
      </Head>
      <StructuredData data={structuredData} />

      <div className={clsx(styles.page, 'disable_numbered_headings')}>
        {/* 1. Editorial Author Intro + WeChat QR */}
        <section className={styles.hero}>
          <div className={clsx(styles.inner, styles.heroGrid)}>
            <div className={styles.heroIntro}>
              <div className={styles.heroIdentity}>
                <span className={styles.heroIdentityRule} aria-hidden="true" />
                <span className={styles.heroIdentityName}>John Guo</span>
                <span className={styles.heroIdentitySep}>·</span>
                <span>成都</span>
              </div>

              <h1 className={styles.heroStatement}>
                记录技术探索、工程笔记与生活感悟。
              </h1>

              <p className={styles.heroBio}>
                在 AI 基础架构、云原生调度与 Go 工程方向持续学习与实践，维护{' '}
                <a
                  href="https://goframe.org"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.heroInlineLink}>
                  GoFrame
                </a>{' '}
                与{' '}
                <a
                  href="https://linapro.ai"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.heroInlineLink}>
                  LinaPro
                </a>{' '}
                等开源项目。
                <br className={styles.heroBioBr} />
                代码之外，喜欢登山、跑步与阅读；这里留作阶段性的思考备忘，也分享给同行的朋友。
              </p>

              <div className={styles.heroMetaBar} aria-label="站点概览">
                <div className={styles.heroMetaItem}>
                  <span className={styles.heroMetaKey}>方向</span>
                  <span className={styles.heroMetaVal}>
                    AI Infra · 云原生 · Go
                  </span>
                </div>
                <div className={styles.heroMetaItem}>
                  <span className={styles.heroMetaKey}>沉淀</span>
                  <span className={styles.heroMetaVal}>
                    {stats.docCount} 篇文章 · {stats.blogCount} 篇随笔
                  </span>
                </div>
                <div className={styles.heroMetaItem}>
                  <span className={styles.heroMetaKey}>订阅</span>
                  <span className={clsx(styles.heroMetaVal, styles.heroMetaLinks)}>
                    <a
                      href={feedXmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="全站 Atom / RSS 订阅">
                      RSS
                    </a>
                    <span className={styles.heroMetaDot}>·</span>
                    <a
                      href={llmsTxtUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="面向 AI 与 Agent 的全站索引">
                      llms.txt
                    </a>
                  </span>
                </div>
              </div>
            </div>

            <aside className={styles.heroWechatPane} aria-label="微信公众号二维码">
              <div className={styles.heroWechatCard}>
                <img
                  src={wechatQrUrl}
                  alt="微信公众号二维码"
                  className={styles.heroWechatQr}
                  width={124}
                  height={124}
                />
                <div>
                  <div className={styles.heroWechatTitle}>
                    <span className={styles.wechatDot} />
                    微信公众号
                  </div>
                  <div className={styles.heroWechatDesc}>
                    扫码订阅最新文章与随笔
                  </div>
                </div>
              </div>
            </aside>
          </div>
        </section>

        {/* 2. Featured Column Spotlight (Auto-driven by thousandGpuKnowledgeGraph.json) */}
        <section className={styles.columnSection}>
          <div className={styles.inner}>
            <div className={styles.columnSpotlight}>
              <div className={styles.columnTop}>
                <div className={styles.columnTopCopy}>
                  <div className={styles.columnBadge}>
                    <span className={styles.columnBadgeDot} />
                    体系化长篇技术专栏 · 已更新 {column.liveCount} /{' '}
                    {column.totalCount} 篇 · 附交互式知识图谱
                  </div>
                  <h2 className={styles.columnTitle}>《{column.title}》</h2>
                  <p className={styles.columnSubtitle}>{column.subtitle}</p>
                </div>
                <div className={styles.columnActions}>
                  <Link to={column.href} className={styles.btnColumnLight}>
                    <span>打开交互式知识图谱</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                </div>
              </div>

              <div className={styles.columnRoadmap}>
                {column.chapters.map((chapter) => (
                  <Link
                    key={chapter.id}
                    to={chapter.href}
                    className={styles.roadmapStep}>
                    <div>
                      <div className={styles.roadmapNum}>
                        <span>{chapter.code}</span>
                        {chapter.status === 'done' && (
                          <span className={styles.roadmapLive}>
                            已上线 · {chapter.liveCount}/{chapter.totalCount}
                          </span>
                        )}
                        {chapter.status === 'wip' && (
                          <span className={styles.roadmapWip}>
                            连载中 · {chapter.liveCount}/{chapter.totalCount}
                          </span>
                        )}
                        {chapter.status === 'plan' && (
                          <span className={styles.roadmapPlan}>
                            连载规划 · {chapter.totalCount} 篇
                          </span>
                        )}
                      </div>
                      <div className={styles.roadmapName}>
                        <span className={styles.roadmapTitle}>
                          {chapter.title}
                          {chapter.draft && <DraftBadge tone="onDark" />}
                        </span>
                        <span className={styles.roadmapArrow} aria-hidden="true">
                          →
                        </span>
                      </div>
                      <p className={styles.roadmapDesc}>{chapter.summary}</p>
                    </div>
                  </Link>
                ))}

                {chapterRemainder !== 0 && (
                  <Link
                    to={column.href}
                    className={clsx(
                      styles.roadmapStep,
                      chapterRemainder === 1
                        ? styles.roadmapStepSpan2
                        : styles.roadmapStepSpan1,
                    )}>
                    <div>
                      <div className={styles.roadmapNum}>
                        <span>FULL KNOWLEDGE GRAPH</span>
                        <span className={styles.roadmapWip}>
                          总进度 {column.liveCount}/{column.totalCount} ({progressPct}%)
                        </span>
                      </div>
                      <div className={styles.roadmapName}>
                        <span>查看完整 {column.chapters.length} 章全栈知识图谱</span>
                        <span className={styles.roadmapArrow} aria-hidden="true">
                          →
                        </span>
                      </div>
                      <div
                        className={styles.progressTrack}
                        role="progressbar"
                        aria-valuenow={progressPct}
                        aria-valuemin={0}
                        aria-valuemax={100}>
                        <div
                          className={styles.progressFill}
                          style={{width: `${progressPct}%`}}
                        />
                      </div>
                      <p className={styles.roadmapDesc}>
                        覆盖 {column.chapters.length} 大章节、共规划{' '}
                        {column.totalCount} 篇深度专题，点击进入交互式思维导图浏览全局脉络与核心重点。
                      </p>
                    </div>
                  </Link>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* 3. Balanced Dual Column: Recent Tech Docs + Recent Outdoor & Life Blogs */}
        <section className={styles.feedSection}>
          <div className={clsx(styles.inner, styles.feedGrid)}>
            {/* Left: Recent Technical Docs */}
            <div className={styles.feedPanel}>
              <div className={styles.feedPanelHeader}>
                <div className={styles.sectionEyebrow}>Recent Updates</div>
                <div className={styles.sectionTitleRow}>
                  <h2 className={styles.sectionTitle}>近期更新</h2>
                  <RecentFilterPills
                    tabs={recentTabs}
                    activeId={activeTab?.id ?? 'all'}
                    onSelect={setActiveTabId}
                  />
                </div>
              </div>

              <div className={styles.articleList}>
                {(activeTab?.articles ?? []).map((article) => (
                  <Link
                    key={article.permalink}
                    to={article.permalink}
                    className={styles.articleItem}>
                    <div className={styles.articleMeta}>
                      <span
                        className={clsx(
                          styles.articleCat,
                          getCategoryToneClass(article.tone),
                        )}>
                        {article.category}
                      </span>
                      {article.subCategory && (
                        <span className={styles.articleSubCat}>
                          {article.subCategory}
                        </span>
                      )}
                      <span className={styles.articleDate}>{article.date}</span>
                    </div>
                    <div className={styles.articleTitle}>{article.title}</div>
                    {article.excerpt && (
                      <p className={styles.articleExcerpt}>{article.excerpt}</p>
                    )}
                  </Link>
                ))}
              </div>

              <Link to="/ai" className={styles.panelFooterLink}>
                <span>浏览全部技术文档 ({stats.docCount} 篇)</span>
                <span aria-hidden="true">→</span>
              </Link>
            </div>

            {/* Right: Recent Blog Posts */}
            <aside className={styles.sideStack}>
              <div className={styles.outdoorCard}>
                <div className={styles.outdoorCover}>
                  <img
                    src={mountainImgUrl}
                    alt="登山徒步"
                    loading="lazy"
                    decoding="async"
                  />
                  <div className={styles.outdoorOverlay}>
                    <span className={styles.outdoorEyebrow}>
                      Outdoor &amp; Essays
                    </span>
                    <h3>代码之外 · 走向山野</h3>
                    <p>近期博客 · 徒步穿越、越野跑与人生随笔</p>
                  </div>
                </div>
                <div className={styles.outdoorBody}>
                  <ul className={styles.essayMiniList}>
                    {recentBlogs.map((post) => (
                      <li key={post.permalink}>
                        <Link
                          to={post.permalink}
                          className={styles.essayMiniLink}>
                          <div className={styles.essayMiniHead}>
                            <span className={styles.essayMiniTitle}>
                              {post.title}
                            </span>
                            <span className={styles.essayMiniDate}>
                              {post.date}
                            </span>
                          </div>
                          {post.excerpt && (
                            <p className={styles.essayMiniDesc}>
                              {post.excerpt}
                            </p>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>

                  <Link to="/blog" className={styles.panelFooterLink}>
                    <span>查看全部博客文章 ({stats.blogCount} 篇)</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                </div>
              </div>
            </aside>
          </div>
        </section>
      </div>
    </Layout>
  );
}
