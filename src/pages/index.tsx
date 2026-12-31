import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import Layout from '@theme/Layout';
import Head from '@docusaurus/Head';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import {usePluginData} from '@docusaurus/useGlobalData';
import clsx from 'clsx';
import StructuredData from '@site/src/components/StructuredData';
import {getColumnById} from '@site/src/columns';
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

interface HomepageColumn {
  id: string;
  navLabel: string;
  title: string;
  subtitle: string;
  href: string;
  liveCount: number;
  totalCount: number;
  chapters: HomepageColumnChapter[];
}

interface HomepageData {
  stats: {
    docCount: number;
    blogCount: number;
    sectionCount: number;
  };
  column: HomepageColumn;
  columns?: HomepageColumn[];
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
    id: 'thousand-gpu',
    navLabel: 'AI Infra千卡集群实战',
    title: 'AI Infra千卡集群实战：从底层智算集群到云原生训推平台建设',
    subtitle: '',
    href: thousandGpuHomePath,
    liveCount: 0,
    totalCount: 0,
    chapters: [],
  },
  columns: [],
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
      const buttons = Array.from(list.querySelectorAll('button'));
      if (list.clientWidth <= 0) {
        return;
      }
      buttons.forEach((button) => {
        button.hidden = false;
      });
      if (
        typeof window !== 'undefined' &&
        window.matchMedia('(max-width: 768px)').matches
      ) {
        return;
      }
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

function splitColonTitle(raw: string): {lead: string; rest?: string} {
  const idx = raw.search(/[：:]/);
  if (idx <= 0) {
    return {lead: raw};
  }
  const lead = raw.slice(0, idx).trim();
  const rest = raw.slice(idx + 1).trim();
  return rest ? {lead, rest} : {lead: raw};
}

export default function Home(): JSX.Element {
  const pluginData = usePluginData('ai-ready') as AiReadyGlobalData | undefined;
  const homepage = pluginData?.homepage ?? EMPTY_HOMEPAGE;
  const {stats, column: fallbackColumn, columns, recentTabs, recentBlogs} = homepage;
  const availableColumns =
    columns && columns.length > 0 ? columns : [fallbackColumn];

  const [activeColumnId, setActiveColumnId] = useState<string>(
    availableColumns[0]?.id ?? 'thousand-gpu',
  );
  const column =
    availableColumns.find((c) => c.id === activeColumnId) ??
    availableColumns[0] ??
    fallbackColumn;

  const [activeTabId, setActiveTabId] = useState<string>(
    recentTabs[0]?.id ?? 'all',
  );

  const activeTab =
    recentTabs.find((tab) => tab.id === activeTabId) ?? recentTabs[0];

  const wechatQrUrl = useBaseUrl('/img/wechat-qrcode.jpg');
  const mountainImgUrl = useBaseUrl('/img/moutain1.png');
  const goframeImgUrl = useBaseUrl('/img/goframe.svg');
  const linaproImgUrl = useBaseUrl('/img/linapro.svg');
  const feedXmlUrl = useBaseUrl('/feed.xml');
  const llmsTxtUrl = useBaseUrl('/llms.txt');

  const columnHeading = splitColonTitle(column.title);
  const activeColConfig = getColumnById(column.id);
  const activeColStatus = activeColConfig?.writingStatus;
  const activeColCtaLabel = activeColConfig?.ctaLabel ?? '进入专栏全景';
  const firstChapterHref = column.chapters[0]?.href;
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
                <div
                  className={clsx(
                    styles.heroMetaItem,
                    styles.heroMetaDirection,
                  )}>
                  <span className={styles.heroMetaKey}>方向</span>
                  <span className={styles.heroMetaVal}>
                    AI Infra · 云原生 · Go
                  </span>
                </div>
                <div className={styles.heroMetaItem}>
                  <span className={styles.heroMetaKey}>沉淀</span>
                  <span className={clsx(styles.heroMetaVal, styles.heroMetaLinks)}>
                    <Link to="/updates">{stats.docCount} 篇文章</Link>
                    <span className={styles.heroMetaDot}>·</span>
                    <Link to="/blog">{stats.blogCount} 篇随笔</Link>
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

            <aside className={styles.heroAside} aria-label="开源项目与微信公众号">
              <div className={styles.heroProjects} aria-label="开源项目">
                <a
                  href="https://goframe.org"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.heroProjectCard}>
                  <img
                    src={goframeImgUrl}
                    alt="GoFrame"
                    className={styles.heroProjectIcon}
                    width={32}
                    height={32}
                  />
                  <div className={styles.heroProjectBody}>
                    <div className={styles.heroProjectHead}>
                      <span className={styles.heroProjectName}>GoFrame</span>
                      <span className={styles.heroProjectArrow} aria-hidden="true">
                        ↗
                      </span>
                    </div>
                    <div className={styles.heroProjectDesc}>
                      开源框架 · goframe.org
                    </div>
                  </div>
                </a>

                <a
                  href="https://linapro.ai"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.heroProjectCard}>
                  <img
                    src={linaproImgUrl}
                    alt="LinaPro"
                    className={styles.heroProjectIcon}
                    width={32}
                    height={32}
                  />
                  <div className={styles.heroProjectBody}>
                    <div className={styles.heroProjectHead}>
                      <span className={styles.heroProjectName}>LinaPro</span>
                      <span className={styles.heroProjectArrow} aria-hidden="true">
                        ↗
                      </span>
                    </div>
                    <div className={styles.heroProjectDesc}>
                      开源项目 · linapro.ai
                    </div>
                  </div>
                </a>
              </div>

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

        {/* 2. Featured Column Spotlight (Multi-column driven by knowledge graph JSONs) */}
        <section className={styles.columnSection}>
          <div className={styles.inner}>
            <div className={styles.columnSpotlight}>
              {availableColumns.length > 1 && (
                <div className={styles.columnTopBar}>
                  <div className={styles.columnTopHead}>
                    <div className={styles.columnBadge}>
                      <span className={styles.columnBadgeDot} />
                      原创技术专栏 · 体系化沉淀
                    </div>
                    <span className={styles.columnTopCount}>
                      共 {availableColumns.length} 个专栏
                    </span>
                  </div>
                  <div
                    className={styles.columnSwitcher}
                    role="tablist"
                    aria-label="技术专栏切换">
                    {availableColumns.map((colItem) => {
                      const isSelected = colItem.id === column.id;
                      const tabStatus = getColumnById(colItem.id)?.writingStatus;
                      return (
                        <button
                          key={colItem.id}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          title={tabStatus?.summary}
                          onClick={(e) => {
                            setActiveColumnId(colItem.id);
                            const tab = e.currentTarget;
                            const scroller = tab.parentElement;
                            if (
                              scroller &&
                              scroller.scrollWidth > scroller.clientWidth
                            ) {
                              const targetLeft =
                                tab.offsetLeft -
                                (scroller.clientWidth - tab.offsetWidth) / 2;
                              scroller.scrollTo({
                                left: Math.max(0, targetLeft),
                                behavior: 'smooth',
                              });
                            }
                          }}
                          className={clsx(
                            styles.columnSwitchTab,
                            isSelected && styles.columnSwitchTabActive,
                          )}>
                          {tabStatus && (
                            <span
                              className={styles.columnSwitchStatusDot}
                              aria-hidden="true"
                            />
                          )}
                          <span>{colItem.navLabel}</span>
                          {tabStatus && (
                            <DraftBadge
                              tone="onDark"
                              compact
                              label={tabStatus.badge}
                              title={tabStatus.summary}
                              className={styles.columnSwitchBadge}
                            />
                          )}
                          <span className={styles.columnSwitchCount}>
                            {colItem.liveCount}/{colItem.totalCount}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className={styles.columnOverview}>
                <div className={styles.columnOverviewHead}>
                  {availableColumns.length <= 1 && (
                    <div className={styles.columnBadge}>
                      <span className={styles.columnBadgeDot} />
                      原创技术专栏 · 体系化沉淀
                    </div>
                  )}
                  <div className={styles.columnTitleRow}>
                    <h2 className={styles.columnTitle}>
                      《{columnHeading.lead}》
                    </h2>
                    {activeColStatus && (
                      <DraftBadge
                        tone="onDark"
                        label={activeColStatus.badge}
                        title={activeColStatus.summary}
                        className={styles.columnTitleBadge}
                      />
                    )}
                  </div>
                  {columnHeading.rest && (
                    <p className={styles.columnTagline}>{columnHeading.rest}</p>
                  )}
                  {column.subtitle && (
                    <p
                      className={clsx(
                        styles.columnSubtitle,
                        columnHeading.rest && styles.columnSubtitleHideMobile,
                      )}>
                      {column.subtitle}
                    </p>
                  )}
                  {activeColStatus && (
                    <p className={styles.columnStatusNote}>
                      {activeColStatus.notice}
                    </p>
                  )}
                </div>

                <div className={styles.columnOverviewFoot}>
                  <div className={styles.columnProgress}>
                    <div className={styles.columnProgressHead}>
                      <span>共 {column.chapters.length} 大章节</span>
                      <span className={styles.columnProgressVal}>
                        {activeColStatus
                          ? `初稿 ${column.liveCount} / ${column.totalCount} 篇 · 审校中`
                          : `已更新 ${column.liveCount} / ${column.totalCount} 篇 · ${progressPct}%`}
                      </span>
                    </div>
                    <div
                      className={styles.progressTrack}
                      role="progressbar"
                      aria-label={activeColStatus ? '专栏初稿编写进度' : '专栏连载进度'}
                      aria-valuenow={progressPct}
                      aria-valuemin={0}
                      aria-valuemax={100}>
                      <div
                        className={clsx(
                          styles.progressFill,
                          activeColStatus && styles.progressFillWriting,
                        )}
                        style={{width: `${progressPct}%`}}
                      />
                    </div>
                  </div>

                  <div className={styles.columnActions}>
                    <Link to={column.href} className={styles.btnColumnLight}>
                      <span>{activeColCtaLabel}</span>
                      <span aria-hidden="true">→</span>
                    </Link>
                    {firstChapterHref && firstChapterHref !== column.href && (
                      <Link
                        to={firstChapterHref}
                        className={styles.btnColumnGhost}>
                        <span>从第一章开始</span>
                      </Link>
                    )}
                  </div>
                </div>
              </div>

              <div
                className={styles.columnRoadmap}
                role="list"
                aria-label="专栏章节目录">
                {column.chapters.map((chapter) => {
                  const titleParts = splitColonTitle(chapter.title);
                  const isPlanned = chapter.status === 'plan';
                  return (
                    <Link
                      key={chapter.id}
                      to={chapter.href}
                      role="listitem"
                      title={chapter.summary || chapter.title}
                      className={clsx(
                        styles.roadmapRow,
                        titleParts.rest
                          ? styles.roadmapRowSplit
                          : styles.roadmapRowPlain,
                        isPlanned && styles.roadmapRowPlan,
                      )}>
                      <span className={styles.roadmapIndex}>
                        {String(chapter.index).padStart(2, '0')}
                      </span>
                      <span className={styles.roadmapMain}>
                        <span className={styles.roadmapTitle}>
                          <span className={styles.roadmapLeadGroup}>
                            <span className={styles.roadmapLead}>
                              {titleParts.lead}
                            </span>
                            {chapter.draft && (
                              <DraftBadge
                                tone="onDark"
                                className={styles.roadmapDraft}
                              />
                            )}
                          </span>
                          {titleParts.rest && (
                            <>
                              <span
                                className={styles.roadmapColon}
                                aria-hidden="true">
                                ：
                              </span>
                              <span className={styles.roadmapRest}>
                                {titleParts.rest}
                              </span>
                            </>
                          )}
                        </span>
                      </span>
                      <span className={styles.roadmapMeta}>
                        {chapter.status === 'done' &&
                          (activeColStatus ? (
                            <span
                              className={styles.roadmapDraftStatus}
                              title="已产出初稿，仍在审查与修改中">
                              初稿 {chapter.liveCount}/{chapter.totalCount}
                            </span>
                          ) : (
                            <span className={styles.roadmapLive}>
                              已上线 {chapter.liveCount}/{chapter.totalCount}
                            </span>
                          ))}
                        {chapter.status === 'wip' &&
                          (activeColStatus ? (
                            <span
                              className={styles.roadmapDraftStatus}
                              title="本章节正在编写与审校中">
                              编写中 {chapter.liveCount}/{chapter.totalCount}
                            </span>
                          ) : (
                            <span className={styles.roadmapWip}>
                              连载中 {chapter.liveCount}/{chapter.totalCount}
                            </span>
                          ))}
                        {chapter.status === 'plan' && (
                          <span className={styles.roadmapPlan}>
                            规划 {chapter.totalCount} 篇
                          </span>
                        )}
                        <span
                          className={styles.roadmapArrow}
                          aria-hidden="true">
                          →
                        </span>
                      </span>
                    </Link>
                  );
                })}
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

              <Link to="/updates" className={styles.panelFooterLink}>
                <span>查看全部更新 ({stats.docCount} 篇)</span>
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

            {/* Mobile-only WeChat QR card placed at bottom of homepage */}
            <div className={styles.mobileWechatCard} aria-label="微信公众号">
              <img
                src={wechatQrUrl}
                alt="微信公众号二维码"
                className={styles.mobileWechatQr}
                width={80}
                height={80}
                loading="lazy"
                decoding="async"
              />
              <div className={styles.mobileWechatBody}>
                <div className={styles.heroWechatTitle}>
                  <span className={styles.wechatDot} />
                  微信公众号
                </div>
                <div className={styles.mobileWechatDesc}>
                  长按或保存二维码，关注订阅最新技术文章与随笔
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </Layout>
  );
}
