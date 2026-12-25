---
title: "国内服务器经新加坡访问 GitHub"
url: "https://johng.cn/notes/gz-sg-socks-github"
markdown_url: "https://johng.cn/notes/gz-sg-socks-github.md"
type: "doc"
section: "日常笔记"
category: "日常笔记 / Git与GitHub"
published: "2026-09-18"
updated: "2026-12-24"
description: "广州腾讯云轻量经新加坡 Hysteria2 访问 GitHub。只代理 GitHub，SOCKS 只绑本机。说明为何弃用原来的 SSH TCP 隧道。"
keywords: ["GitHub", "Hysteria2", "SOCKS", "UDP", "正向代理", "腾讯云", "轻量应用服务器", "新加坡", "广州", "systemd", "git", "www"]
---

# 国内服务器经新加坡访问 GitHub

## 背景

广州轻量应用服务器直连 `github.com` 会超时（`curl` 约 `8s` 无响应）。同账号下另有一台新加坡轻量，出网访问 `GitHub` 正常，`git clone` 大约每秒十多 MB。

目标：让广州机上的 `git` / `curl` / `www` 用户访问 `GitHub`，同时：

- 不把整机出网都绕到新加坡（避免腾讯云元数据、`apt`、云 `API` 被劫持）
- 不开 `TUN`
- `SOCKS` 只绑 `127.0.0.1`，安全组不放行 `7890`
- 广州或新加坡重启后自动恢复

当前实现是 **Hysteria2（QUIC / UDP）**。广州本机仍是 `127.0.0.1:7890` 的 `SOCKS`，`/etc/gitconfig` 不用改。2026-09 先做过 `SSH -D` 的 TCP 隧道，2026-12-24 弃用，原因见下一节。

## 为什么不用原来的 TCP 隧道

原来的做法是广州 `ssh -N -D 127.0.0.1:7890` 连新加坡 `8122`，`git` 的 HTTPS 再套进这一条 TCP。新加坡到 `GitHub` 很快，慢的只有广州到新加坡这一跳。

2026-12-24 对着正在下载的套接字采样，两边都已经是 `BBR`，`IPQoS none` 也加过：

- 往返大约 85–110ms
- 这条长连接累计发出约 27.6MB，其中约 8.4MB 是重传，大约三成
- 发送端 `cwnd` 在 10 和 1 之间来回掉。窗口为 1 时，一个报文段一个来回，大约 12KB/s
- 随后出现约 1 秒的重传超时，这两秒里几乎没有新数据被确认
- `git fetch` 因此先有大约 100KB/s，随后停在十几 KB/s。再慢下去，`HTTP/2` 流被取消，表现为 `CANCEL`、`early EOF`、`Error decoding the received TLS packet`

`BBR`、改加密算法、加大缓冲区、重启 `sshd`，都改变不了「丢包把这一条 TCP 的窗口打回去」。`git` 的包只有一条流，嵌在这一条 SSH 里，所以跟着掉。腾讯云轻量的云联网也不能用来绕开：官方说明轻量实例不支持跨境内网互联。

Hysteria2 走 UDP，按设定速率发送并补丢包，不靠 TCP 拥塞窗口。客户端速率设为 `8 mbps`。同日经新隧道下载 11MB 的 Git 源码包用了 16.5 秒，大约 670KB/s，文件下完了。这是跨境链路的速度，不是新加坡直连 `GitHub` 的十多 MB/s。

## 机器一览

| | 广州（国内） | 新加坡 |
|---|---|---|
| 腾讯云轻量 ID | `lhins-mm4v2lbb` | `lhins-6medeied` |
| 地域 | `ap-guangzhou` | `ap-singapore` |
| 主机名 | `VM-0-11-ubuntu` | `VM-0-17-ubuntu` |
| 系统 | `Ubuntu 26.04` | `Ubuntu 24.04` |
| 常用用户 | `ubuntu`（`sudo`）、`www`、`root` | 登录用户 `ubuntu`，维护用 `root` |
| 公网 | `119.91.199.161`（写进新加坡防火墙） | `43.133.55.70` |
| GitHub 隧道 | `hysteria-client`，`127.0.0.1:7890` | `hysteria-server`，UDP `24443` |
| 管理 SSH | 控制台 `OrcaTerm` | 仍监听 `8122`（`22` 已关），只给人登录，不再转发 GitHub |

域名 `goframe.org` 走 `Cloudflare` 橙云。橙云只代理 `80/443`，**不能**把 `ssh goframe.org -p 8122` 打到源站。管理 SSH 的 `HostName` 必须写新加坡源站公网 IP。

## 拓扑

```mermaid
flowchart LR
  subgraph gz ["广州 lhins-mm4v2lbb"]
    git["git HTTPS / git SSH"]
    curl["with-github-proxy curl"]
    socks["127.0.0.1:7890<br/>hysteria-client"]
    git --> socks
    curl --> socks
  end
  subgraph sg ["新加坡 lhins-6medeied"]
    hy["hysteria-server<br/>UDP 24443"]
  end
  socks -->|"QUIC，速率 8 mbps"| hy
  hy --> gh["github.com"]
```

广州本机只开 `SOCKS`。真正出网发生在新加坡。未配置代理的进程（`apt`、网站对外访问、腾讯云 `API`）仍直连。

## 哪些流量会走新加坡

| 流量 | 是否走 Hysteria2 | 配置位置 |
|---|---|---|
| `git clone/pull` HTTPS：`github.com`、`api.github.com`、`codeload.github.com`、`gist.github.com`、`objects.githubusercontent.com`、`ghcr.io` | 是 | `/etc/gitconfig` |
| `www` 的 `git@github.com` SSH | 是 | `/home/www/.ssh/config` 的 `ProxyCommand` 指向 `7890` |
| `root` 的 `git@github.com` SSH | 否，仍是 `ProxyJump sg` 的 TCP | `/root/.ssh/config`。要快就用 HTTPS |
| `curl` / `wget` / `pip` | 否，除非显式包一层 | `/usr/local/bin/with-github-proxy` |
| `apt`、腾讯云 API、`169.254.169.254`、国内镜像 | 否 | — |

`curl https://github.com` 不加 `-x` 仍然直连，在广州通常超时。

## 落地配置

程序是 [Hysteria2](https://v2.hysteria.network/) `v2.14.1`，两边都放在 `/usr/local/bin/hysteria`。密码只在两台机器的 `/etc/hysteria/` 里，权限 `600`，不写进这份笔记。

### 新加坡

`/etc/hysteria/config.yaml` 监听 `:24443`，自签证书，`CN` 为 `sg-git-proxy`。证书和私钥在 `/etc/hysteria/server.crt`、`server.key`。

两层防火墙都要有，缺一不可：

- 腾讯云轻量防火墙：UDP `24443` 允许。控制台这条当前是「全部 IPv4」。规则在云平台上，重启虚拟机不会丢。
- 虚拟机 `iptables`：只放行广州 `119.91.199.161` 访问 UDP `24443`，其它来源丢弃。规则在 `/etc/iptables/rules.v4`，开机由 `hysteria-iptables.service` 恢复。

```bash
iptables -C INPUT -p udp --dport 24443 -s 119.91.199.161 -j ACCEPT
iptables -C INPUT -p udp --dport 24443 -j DROP
```

`/etc/systemd/system/hysteria-server.service` 已 `enable`，`Restart=always`。

### 广州

`/etc/hysteria/client.yaml`：

- `server`：`43.133.55.70:24443`
- `socks5.listen`：`127.0.0.1:7890`
- `bandwidth`：上行、下行都是 `8 mbps`。删掉这段会退回 `BBR`，在这条丢包链路上只有大约 30KB/s
- `tls.insecure: true`，并用 `pinSHA256` 钉住新加坡那张自签证书。指纹可以用 `openssl x509 -noout -fingerprint -sha256 -in server.crt` 核对
- `lazy: true`：有流量才拨号

`/etc/systemd/system/hysteria-client.service` 已 `enable`，`Restart=always`。原来的 `sg-socks.service` 已 `disable`，unit 文件可以留着，开机不会再占 `7890`。

系统 `git` 仍是 `/etc/gitconfig` 里的 `socks5h://127.0.0.1:7890`。`h` 表示 DNS 在新加坡侧解析。

`www` 的 `/home/www/.ssh/config` 不变：`GitHub SSH` 经 `nc -X 5 -x 127.0.0.1:7890`。`/usr/local/bin/with-github-proxy` 也不变。

`root` 登录新加坡仍用 `/root/.ssh/config` 的 `Host sg`（`43.133.55.70:8122`，密钥 `/root/.ssh/id_ed25519_sg`）。这只是管理 SSH，不再承载 GitHub 数据。

## 重启之后

广州或新加坡重启，正在传的那一次连接会断。服务起来之后，下一次 `git fetch` 会重新连上，不用改 `git` 配置。

- 广州 `hysteria-client` 继续听 `127.0.0.1:7890`
- 新加坡 `hysteria-server` 继续听 UDP `24443`
- 新加坡 `iptables` 由 `hysteria-iptables.service` 恢复
- 腾讯云轻量防火墙上的 UDP `24443` 不在虚拟机里，重启不会消失

前提是广州公网地址一直是 `119.91.199.161`。轻量重启通常不会变。如果以后换了公网地址，云防火墙那条「全部 IPv4」仍然放行，但新加坡的 `iptables` 会把新地址丢掉。把新地址写进 `/etc/iptables/rules.v4`，再执行 `systemctl restart hysteria-iptables.service`。

## 日常使用

```bash
# 任意用户，HTTPS
git clone https://github.com/NVIDIA/nvidia-resiliency-ext.git

# curl / pip 等
with-github-proxy curl -I https://github.com

# 等价
curl -I -x socks5h://127.0.0.1:7890 https://github.com
```

```bash
sudo -iu www
cd ~/johng.cn
git fetch --depth=1 origin +gh-pages:refs/remotes/origin/gh-pages
```

## 自检

广州：

```bash
systemctl is-enabled hysteria-client.service   # enabled
systemctl is-active hysteria-client.service    # active
systemctl is-enabled sg-socks.service          # disabled
ss -lnt | grep 7890                            # 127.0.0.1:7890
curl -sI --max-time 12 -x socks5h://127.0.0.1:7890 https://github.com | head
```

新加坡：

```bash
systemctl is-active hysteria-server.service
ss -lunp | grep 24443
iptables -S INPUT | grep 24443
```

`sg-socks-health.timer` 每 2 分钟探测一次。已经有程序连着 `7890` 时不探测、不重启，避免把正在进行的 `git fetch` 掐断。空闲时，`7890` 没在听，或连续两次经代理访问 `https://github.com` 失败，才重启 `hysteria-client.service`。

## 如果地址变了

新加坡公网 IP 变了：只改广州 `/etc/hysteria/client.yaml` 的 `server`，然后 `systemctl restart hysteria-client.service`。`git` 配置和 `7890` 不用改。管理 SSH 另改 `/root/.ssh/config` 里 `Host sg` 的 `HostName`，并更新 `known_hosts`。

广州公网 IP 变了：改新加坡 `/etc/iptables/rules.v4` 里原来的 `119.91.199.161`，再 `systemctl restart hysteria-iptables.service`。

## 刻意没做的事

- 未再把 GitHub 数据放进 `ssh -D` 的那条 TCP
- 未装 `Clash` / `mihomo TUN`
- 未设全局 `http_proxy`
- 未把 `7890` 暴露到公网
- 未把 Hysteria2 密码写进这份笔记
- 未用云联网把两台轻量接成内网。轻量不支持跨境内网互联

## 文件清单

广州：

| 路径 | 作用 |
|---|---|
| `/etc/systemd/system/hysteria-client.service` | 开机拉起本机 SOCKS |
| `/etc/hysteria/client.yaml` | 服务器地址、证书指纹、`8 mbps`、`127.0.0.1:7890` |
| `/etc/hysteria/password` | 与新加坡相同的密码，`600` |
| `/usr/local/bin/hysteria` | `v2.14.1` |
| `/usr/local/bin/sg-socks-health` | 空闲时探测，失败两次才重启客户端 |
| `/etc/systemd/system/sg-socks-health.timer` | 每 2 分钟 |
| `/etc/gitconfig` | 全用户 GitHub HTTPS 走 `7890` |
| `/usr/local/bin/with-github-proxy` | 给 `curl` / `pip` 临时套代理 |
| `/home/www/.ssh/config` | `www` 的 GitHub SSH 走 `7890` |
| `/root/.ssh/config` | 只用于登录新加坡，`Host sg` |
| `/etc/systemd/system/sg-socks.service` | 旧 TCP 隧道，已停用 |

新加坡：

| 路径 | 作用 |
|---|---|
| `/etc/systemd/system/hysteria-server.service` | 开机听 UDP `24443` |
| `/etc/hysteria/config.yaml` | 监听、证书路径、密码 |
| `/etc/hysteria/server.crt`、`server.key` | 自签证书 |
| `/etc/iptables/rules.v4` | 只放行广州访问 `24443` |
| `/etc/systemd/system/hysteria-iptables.service` | 开机恢复上面的规则 |
| `/usr/local/bin/hysteria` | `v2.14.1` |
