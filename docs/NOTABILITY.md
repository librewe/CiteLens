# 知名学者正向引用：实现说明

本文说明 CiteLens 如何实现“被领域知名学者正向引用”这一判定。实现以**可核实的身份**和**可回查的论文级证据**为前提，不把引用者数量、被引量或高 h 指数直接当作“知名学者”，也不把共同署名自动解释为学者个人表态。

## 1. 判定定义

规则标识：`notable-positive-citation-v1`，定义在 [src/notability.js](../src/notability.js)。

一条证据同时满足以下三项，才产生 `notableCitation`：

1. 证据的最终状态 `status === "支持"`；
2. 标签中至少有一个正向影响标签：`方法采用`、`工作扩展`、`数据复用`、`正面评价`；
3. 作者线索 `people` 中至少有一人 `confidence === "verified"`，即已通过名录姓名与 OpenAlex 机构交叉核实。

可写成：

```text
notablePositive(e) =
  e.status == "支持"
  AND e.tags ∩ {方法采用, 工作扩展, 数据复用, 正面评价} ≠ ∅
  AND ∃ p ∈ e.people: p.confidence == "verified"
```

`status` 与标签都检查，是为了对来自归档、回放或未来适配器的输入保持防御性校验；`possible`（同名待核实）永远不算命中。

这不是“只看作者名字里有没有名人”的名单匹配。**正向引用**是这篇后续论文对代表作的证据用途判断；**知名学者身份**是作者级别的交叉核实。两者都成立，才在论文层面命中。

## 2. 数据流

| 阶段                | 文件                                                                                | 具体动作                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 后续论文元数据补全  | [src/sources.js](../src/sources.js) 的 `affiliation`                                | 对能匹配到 OpenAlex 作者记录的作者，把作者记录中的 `author_position` 写入 `authorPosition`，把 `is_corresponding` 写入 `isCorresponding`。 |
| ACL Fellow 名录解析 | [src/fellows.js](../src/fellows.js) 的 `parseFellows`                               | 每条名录记录增加 `honor: "ACL Fellow"`，同时保留 `year`、机构、来源和 `detail`。                                                           |
| 身份核验结果透传    | [src/fellows.js](../src/fellows.js) 的 `matchFellows`                               | 姓名唯一且机构吻合时标为 `verified`，并把作者位置与通讯作者标记带入 `people`；姓名或机构不能确认时只保留 `possible`。                      |
| 最终判读与反方复审  | [src/survey.js](../src/survey.js) 的 `investigate`、[src/agent.js](../src/agent.js) | 模型给出初判；支持性结论可被反方复审 `reject`/`narrow`，由 `applyReview(e, review)` 修改最终状态和标签。                                   |
| 判定计算            | [src/notability.js](../src/notability.js) 的 `assessNotableCitation(e)`             | 在反方复审和状态落定**之后**，用最终 `e.status`、`e.tags`、`e.people` 计算判定并写入 `e.notableCitation`。                                 |
| 报告展示            | [src/report.js](../src/report.js)                                                   | 总览指标、逐代表作综合判断、代表作摘要和证据卡都调用同一个 `assessNotableCitation` 即时计算，因此旧归档没有新字段也能展示。                |
| 工作台展示          | [web/app.js](../web/app.js)                                                         | 浏览器端用无 DOM 依赖的同名谓词 `notableCitation(e)` 从原始字段即时推导，驱动指标、筛选、徽标和详情框。                                    |

顺序很重要：若把判定放在反方复审之前，一条后来被 `reject` 改判为“过滤”的证据会残留旧的“知名学者正向引用”字段。当前实现把计算放在 [src/survey.js](../src/survey.js) 最终事件之后、`return e` 之前；`reject` 后状态不再是支持，`narrow` 后按复审后的标签重新判断。

## 3. 返回的数据契约

命中时，`assessNotableCitation(e)` 返回如下形状；新运行会将该对象写入 `evidence.json` / `run.json` 对应证据的 `notableCitation`：

```json
{
  "criterion": "notable-positive-citation-v1",
  "scope": "paper",
  "paperLevel": true,
  "individualEndorsement": false,
  "level": "lead",
  "positiveTags": ["数据复用"],
  "scholars": [
    {
      "name": "Mohit Bansal",
      "honor": "ACL Fellow",
      "year": 2025,
      "detail": "ACL Fellow · 2025 · ...",
      "source": "https://www.aclweb.org/aclwiki/ACL_Fellows",
      "authorPosition": "first",
      "corresponding": false
    }
  ]
}
```

字段含义：

- `scope: "paper"`、`paperLevel: true`：判定只覆盖“这篇后续论文提供了正向证据”；
- `individualEndorsement: false`：不声明该学者个人给出肯定、背书或明确评价；
- `level`：
  - `lead`：至少一位核实学者是该论文第一作者、通讯作者或末位作者；
  - `coauthor`：有作者位置信息，但核实学者不是上述主要位置；
  - `unpositioned`：历史证据未记录作者位置，保守保留为“署名位置未记录”；
- `scholars`：命中的已核实学者、荣誉、名录年份、来源、作者位置与通讯标记；
- `positiveTags`：这篇论文的正向证据标签，用来区分方法采用、数据复用、正面评价等不同含义。

未命中（过滤、未知、只有 `possible`、没有正向标签）返回 `null`，不写字段，避免用空对象或 `false` 混淆“未判定/未命中”。

辅助函数 `notableSummary(items)` 返回命中条数 `count`、`lead` 条数 `leadCount`、证据编号 `evidenceIds`、学者去重名单 `scholars` 和各正向标签计数 `tags`，便于脚本和测试汇总。

## 4. 作者位置与荣誉年份

- 作者位置来自 OpenAlex `authorships` 的 `author_position`（`first` / `middle` / `last`）；通讯标记来自 `is_corresponding`。
- 历史归档未保存这些字段时，判定不会猜作者位置，而是标为 `unpositioned`。新运行在元数据补全后才会得到 `lead` 或 `coauthor`。
- ACL Fellow 的 `year` 是名录入选年份。若它晚于后续论文的索引年份，报告只提示“后来入选”，仍将其作为当前可核实的荣誉线索；不会声称学者在引用当时已经是 Fellow。判定也不把这一点伪装成时间匹配。
- 报告会用中文显示“第一作者兼通讯作者”“末位作者”“共同署名作者”等，便于读者理解学术角色。

## 5. 与反方复审、引文检索的关系

合入的智能体流程会在支持性初判后执行反方复审。`notableCitation` 使用复审后的最终状态与标签，所以：

- 复审认为初判不成立并改成过滤：不再是“知名学者正向引用”；
- 复审把标签收窄但仍保留支持性标签：按保留下来的正向标签计入，并在 `positiveTags` 中体现；
- 复审维持：按支持证据计入；
- 未知或等待补充材料：不计入。

该判定不改变引文检索、全文定位、模型初判、反方复审、预算和自适应选读的规则。它是在证据最终落定后的**附加、可解释标签**。

## 6. 报告与工作台的具体接入

### 报告

[src/report.js](../src/report.js) 的接入点：

- 页首 `<dl>` 指标增加“知名学者正向”，数值是 `rows.filter(assessNotableCitation).length`；
- `narrative` 在逐代表作综合判断中指出命中数、荣誉名录、`lead` 篇数，以及名录年份晚于论文年份的提示；
- `summarize` 增加金色提示框，列出命中论文和标签；
- `evidenceCard` 在判断依据下增加固定边界说明；
- `methods` 的解读边界新增规则解释，说明这是论文层面、当前仅 ACL Fellow、未命中不代表没有荣誉。

报告调用 `assessNotableCitation` 时始终依赖原始 `people`、`status`、`tags` 推导，所以旧归档不需要改写 `evidence.json` 也能出现新判定。所有报告文本继续经过 HTML 转义。

### 工作台

[web/app.js](../web/app.js) 是普通浏览器脚本，不能直接导入 Node ESM 模块，因此保留一份等价的小谓词 `notableCitation(e)`：

- 只读 `e.people` 中 `confidence === "verified"` 的学者；
- 要求 `status === "支持"` 且至少一个 `positiveImpactTags`；
- 有 `corresponding` / `first` / `last` 记 `lead`，否则按共同署名或位置未记录展示；
- 由该谓词生成首屏“知名学者正向”指标、筛选按钮、证据行的 `tag notable` 徽标；
- 证据详情 `detail()` 增加“知名学者正向引用（论文层面）”提示框，列学者、荣誉、名录年份、作者位置、正向标签和“不等同于个人显性评价”的边界。

工作台不依赖静态 `report.html` 才能看到新标签；即使浏览器只读取旧证据快照，也会按上述规则即时推导。新运行同样会在原始证据里保存 `notableCitation`，方便 API 调用和离线审计。

### 历史归档

- 原始 `evidence.json`、`run.json`、模型输出和判断标签不改写；
- 旧 `report.html` 已用新渲染器重生成，因此显示都是派生展示值；
- 旧证据若没有 `authorPosition`，报告/工作台只显示“署名位置未记录”，不会伪造第一/通讯作者；
- 当前六篇归档 `20261215132642-8960c28e` 命中 E17（Mohit Bansal，数据复用）与 E27（Jianfeng Gao，数据复用），共 2 篇；
- 合入的基线运行 `20261217124017-c2c21981` 命中 E17（Mohit Bansal）；自适应策略运行 `20261217131809-f9c88778` 在 65 条证据中命中 E25（Mohit Bansal）。

## 7. 测试与验证

[test/notability.test.js](../test/notability.test.js) 覆盖：

1. 只有支持状态、正向标签和 `verified` 学者同时成立才命中；过滤/未知、`possible`、无学者都返回 `null`；
2. `first`、`last`、通讯作者为 `lead`；中间作者为 `coauthor`；缺失位置为 `unpositioned`；
3. `matchFellows` 确实把 `honor`、`authorPosition`、`corresponding` 透传到 `people`，`notableSummary` 只汇总命中证据；
4. 对真实归档 `20261215132642-8960c28e` 的推导返回 E17、E27，防止文档/归档结论与代码漂移。

[test/report.test.js](../test/report.test.js) 断言总览指标、逐代表作提示与证据卡说明；[test/web.test.js](../test/web.test.js) 断言工作台的指标、筛选、徽标和详情框。

在仓库根目录运行：

```sh
npm test
```

当前基线为 Windows **69 项通过**；WSL 中保留了一项本地 OpenAlex 回退回归测试，因此为 **70 项通过**。工作台与报告可用最新运行查看，例如：

```text
http://127.0.0.1:4317/#20261217131809-f9c88778
```

也可在 Node 中直接检查归档：

```sh
node --input-type=module -e "import {readFile} from 'node:fs/promises'; import {notableSummary} from './src/notability.js'; const r=JSON.parse(await readFile('runs/20261215132642-8960c28e/run.json','utf8')); console.log(notableSummary(r.evidence))"
```

## 8. 已知边界与扩展

- **名录覆盖**：当前真正接入并作出的命中只基于 ACL Fellow 官方 Wiki。诺奖、图灵奖、院士等名单尚未接入；`honor` 字段和判定代码不把 ACL Fellow 写死为唯一可能，但任何新来源都必须继续提供经过姓名+机构交叉核实的 `confidence: "verified"` 记录，不能把同名搜索或高引用指标直接升级为 `verified`。
- **不是个人评价**：即使作者是 `lead`，论文中的“支持”也只是团队论文的引用用途，不能推断该学者本人明确说过什么。这里明确保存 `individualEndorsement: false` 并在所有界面提示。
- **不是“所有高影响学者”枚举**：OpenAlex h 指数、被引量只用于候选排序线索，不属于此判定；未命中 ACL Fellow 可能是尚未在名录、名字/机构未能消歧或改名，不能下“没有学术声望”的结论。
- **正向标签边界**：`数据复用` 只支持数据集层面的结论；`方法采用`、`工作扩展`、`正面评价` 仍各自保留原标签语义，不能因为命中知名学者就把数据复用升级为方法采用。
- **时间边界**：判定采用当前名录状态并记录/提示晚于论文的入选年份，不声称学者在引用当年已拥有该荣誉。
- **规则版本**：若未来更改正向标签、身份阈值或作者角色规则，应更新 `notableCriterion` 版本号，保留旧归档的可比性，并同步报告、工作台、测试与文档。

## 9. 相关文件索引

- [src/notability.js](../src/notability.js)：判定规则、返回字段与汇总。
- [src/fellows.js](../src/fellows.js)：ACL Fellow 解析、身份核验与作者位置透传。
- [src/sources.js](../src/sources.js)：OpenAlex 作者位置/通讯标记写入。
- [src/survey.js](../src/survey.js)：在最终判读和反方复审之后持久化 `notableCitation`。
- [src/report.js](../src/report.js)：离线 HTML 报告的指标、提示和边界。
- [web/app.js](../web/app.js)、[web/style.css](../web/style.css)：工作台指标、筛选、徽标、详情样式。
- [test/notability.test.js](../test/notability.test.js)、[test/report.test.js](../test/report.test.js)、[test/web.test.js](../test/web.test.js)：判定与展示测试。
- [docs/OPTIMIZATION.md](OPTIMIZATION.md)：优化记录第 12 节及与历史功能的衔接。
