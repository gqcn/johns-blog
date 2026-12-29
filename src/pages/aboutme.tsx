import React from 'react';
import Layout from '@theme/Layout';
import Head from '@docusaurus/Head';
import useBaseUrl from '@docusaurus/useBaseUrl';
import styles from './styles.module.css';

function GitHubIcon({className}: {className?: string}): JSX.Element {
    return (
        <svg
            viewBox="0 0 24 24"
            width={24}
            height={24}
            fill="currentColor"
            aria-hidden="true"
            className={className}>
            <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
        </svg>
    );
}

export default function AboutMe(): JSX.Element {
    const goframeImgUrl = useBaseUrl('/img/goframe.svg');
    const linaproImgUrl = useBaseUrl('/img/linapro.svg');
    const mountainImgUrl = useBaseUrl('/img/moutain1.png');
    const wechatQrUrl = useBaseUrl('/img/wechat-qrcode.jpg');

    return (
        <Layout>
            <Head>
                <title>关于我 | John&apos;s Blog</title>
                <meta
                    name="description"
                    content="John Guo 个人简介、开源项目（GoFrame、LinaPro.AI、GitHub）、技术方向与联系方式。"
                />
                <meta property="og:type" content="profile" />
                <meta property="og:title" content="关于我 | John's Blog" />
                <meta
                    property="og:description"
                    content="John Guo 个人简介、开源项目（GoFrame、LinaPro.AI、GitHub）、技术方向与联系方式。"
                />
                <meta property="og:url" content="https://johng.cn/aboutme" />
                <link rel="canonical" href="https://johng.cn/aboutme" />
            </Head>
            <div className="container margin-vert--lg disable_numbered_headings">
                <div className="row">
                    <div className="col col--8 col--offset-2">
                        <div className={styles.aboutSection}>
                            <h2>关于我</h2>
                            <p>
                                从<code>2011</code>年入行，对技术有着浓厚的执着与热情。
                                对<code>Go</code>语言有着深入研究，擅长<code>AI</code>基础架构、云原生、微服务技术。
                                是 <a href="https://goframe.org" target="_blank" rel="noopener noreferrer"><code>GoFrame</code></a>
                                {' '}和{' '}
                                <a href="https://linapro.ai" target="_blank" rel="noopener noreferrer"><code>LinaPro</code></a> 开源项目发起人，
                                在大中小厂都工作过，体会过职场的不易，感受过创业的艰辛。
                                始终坚持在技术方向学习与深耕，不给自己设限。
                            </p>
                        </div>

                        <div className={styles.aboutSection}>
                            <h2>技术方向</h2>
                            <ul>
                                <li><code>AI</code>基础架构 / <code>LLM</code>工程化</li>
                                <li>云原生 / <code>Kubernetes</code></li>
                                <li><code>Go</code>语言 / 开源框架</li>
                                <li>微服务架构 / 分布式系统</li>
                            </ul>
                        </div>

                        <div className={styles.aboutSection}>
                            <h2>兴趣爱好</h2>
                            <p>
                                空闲时喜欢做做开源、登山和跑步。保持对世界的热爱。
                            </p>
                            <p><img src={mountainImgUrl} alt="登山" /></p>
                        </div>

                        <div className={styles.aboutSection}>
                            <h2>开源项目</h2>
                            <div className={styles.openSourceGrid}>
                                <a
                                    href="https://goframe.org/"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={styles.projectCard}>
                                    <img
                                        src={goframeImgUrl}
                                        alt="GoFrame"
                                        className={styles.projectIcon}
                                        width={24}
                                        height={24}
                                    />
                                    <div className={styles.projectBody}>
                                        <div className={styles.projectHeader}>
                                            <span className={styles.projectName}>GoFrame</span>
                                            <span className={styles.projectArrow} aria-hidden="true">↗</span>
                                        </div>
                                        <div className={styles.projectDesc}>
                                            Go 企业级开发框架
                                        </div>
                                    </div>
                                </a>

                                <a
                                    href="https://linapro.ai/"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={styles.projectCard}>
                                    <img
                                        src={linaproImgUrl}
                                        alt="LinaPro.AI"
                                        className={styles.projectIcon}
                                        width={24}
                                        height={24}
                                    />
                                    <div className={styles.projectBody}>
                                        <div className={styles.projectHeader}>
                                            <span className={styles.projectName}>LinaPro.AI</span>
                                            <span className={styles.projectArrow} aria-hidden="true">↗</span>
                                        </div>
                                        <div className={styles.projectDesc}>
                                            AI 原生全栈框架
                                        </div>
                                    </div>
                                </a>

                                <a
                                    href="https://github.com/gqcn"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={styles.projectCard}>
                                    <GitHubIcon className={styles.projectGithubIcon} />
                                    <div className={styles.projectBody}>
                                        <div className={styles.projectHeader}>
                                            <span className={styles.projectName}>GitHub</span>
                                            <span className={styles.projectArrow} aria-hidden="true">↗</span>
                                        </div>
                                        <div className={styles.projectDesc}>
                                            github.com/gqcn
                                        </div>
                                    </div>
                                </a>
                            </div>
                        </div>

                        <div className={styles.aboutSection}>
                            <h2>联系方式</h2>
                            <p>目前定居于成都，欢迎与志同道合的朋友交流：</p>
                            <ul>
                                <li>在文章下方评论区留言</li>
                                <li>个人微信号：<code>389961817</code></li>
                                <li>微信公众号：

                                    <div className={styles.wechatQr}>
                                        <img
                                            src={wechatQrUrl}
                                            alt="微信公众号二维码"
                                            width={200}
                                            height={200}
                                            loading="lazy"
                                            decoding="async"
                                        />
                                    </div>
                                </li>
                            </ul>

                        </div>
                    </div>
                </div>
            </div>
        </Layout>
    );
}
