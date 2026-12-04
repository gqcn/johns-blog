---
title: "阅读《架构简洁之道》的思考"
url: "https://johng.cn/architecture/clean-architecture-thoughts"
markdown_url: "https://johng.cn/architecture/clean-architecture-thoughts.md"
type: "doc"
section: "技术架构"
category: "技术架构 / 软件架构"
published: "2026-09-18"
updated: "2026-09-18"
description: "分享阅读《架构简洁之道》一书的心得体会，深入探讨编程范式、设计原则和架构设计的核心思想"
keywords: ["架构简洁之道", "软件架构", "架构设计", "编程范式", "设计原则"]
---

# 阅读《架构简洁之道》的思考

<table>
    <tr>
      <th>类型</th>
      <th>范式/原则</th>
      <th>对类/架构的意义</th>
    </tr>
    <tr>
      <td rowspan="3">
        <p>
          <br/>
        </p>
        <p>编程范式</p>
        <p>（如何组织代码）</p>
      </td>
      <td>结构化编程</td>
      <td>拆分不同的函数、模块、组件</td>
    </tr>
    <tr>
      <td colspan="1">面向对象编程</td>
      <td colspan="1">依赖倒置基础</td>
    </tr>
    <tr>
      <td colspan="1">函数式编程</td>
      <td colspan="1">拆分可变和不可变</td>
    </tr>
    <tr>
      <td rowspan="5">
        <p>
          <br/>
        </p>
        <p>
          <br/>
        </p>
        <p>设计原则</p>
        <p>（如何组织类）</p>
      </td>
      <td colspan="1">单一职责原则</td>
      <td colspan="1">分隔不同"角色"依赖的代码</td>
    </tr>
    <tr>
      <td colspan="1">里氏替换原则</td>
      <td colspan="1">指导接口和实现方式</td>
    </tr>
    <tr>
      <td colspan="1">接口隔离原则</td>
      <td colspan="1">指导接口设计</td>
    </tr>
    <tr>
      <td colspan="1">依赖倒置原则</td>
      <td colspan="1">指导设计组件间依赖的方向</td>
    </tr>
    <tr>
      <td colspan="1">开闭原则</td>
      <td colspan="1">指导整体的类设计</td>
    </tr>
    <tr>
      <td rowspan="3">
        <p>
          <br/>
        </p>
        <p>组件聚合原则</p>
        <p>（类归入哪些模块）</p>
      </td>
      <td colspan="1">复用、发布等同原则（REP）</td>
      <td rowspan="3">
        <p>
          <br/>
        </p>
        <p>指导组件拆分的粒度</p>
      </td>
    </tr>
    <tr>
      <td colspan="1">共同封闭原则（CCP）</td>
    </tr>
    <tr>
      <td colspan="1">共同复用原则（CRP）</td>
    </tr>
    <tr>
      <td rowspan="3">
        <p>
          <br/>
        </p>
        <p>组件依赖原则</p>
        <p>（模块相互依赖）</p>
      </td>
      <td colspan="1">无循环依赖原则</td>
      <td colspan="1">指导分层</td>
    </tr>
    <tr>
      <td colspan="1">稳定依赖原则</td>
      <td colspan="1">指导分层</td>
    </tr>
    <tr>
      <td colspan="1">依赖抽象原则</td>
      <td colspan="1">有利于组件扩展</td>
    </tr>
</table>
