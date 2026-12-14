
# Markdown文档编写要求
- 编写时遵循指示文件，文件路径：`.agents/instructions/doc-format.instructions.md`

# 终端交互的内容展示要求
- 引用本仓库文件时，只写文件名或「第 N 篇」加行号，例如 `2000-企业级训推一体平台顶层架构与控制面研发.md:41`。不要输出 file:// 链接，也不要把类似 docs/docs/1000-AI技术/ 整条目录写进回复。

# 静态页面生成的额外要求
- 站点与`CI`构建时的文章日期展示与排序（首页最近更新、`/updates`全部更新页、`RSS/JSON Feed`、`Sitemap`与结构化数据）完全从文章顶部`frontmatter`读取，严格禁止读取`Git`提交历史作为排序元数据来源。
