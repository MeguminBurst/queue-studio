# Queue Studio

[下载 v0.1.0](https://github.com/MeguminBurst/queue-studio/releases/tag/v0.1.0)　·　下载源码包，解压后按 README 启动完整服务。单个 HTML 提供离线运行回放。

一个本地运行的工作流调度器。用浏览器把 CSV 或 JSON 编排成任务图，在独立线程里执行，观察分支并发、失败重试、断点恢复和两次运行的结果差异。

![运行中心显示一个正在并行聚合的工作流](docs/running.png)

## 五分钟上手

需要 Node.js 24.14.0 或更高版本。开发和验收使用 Node 24.14.0，启动时可能出现内置 SQLite 的实验性提示。运行服务只依赖 Node 内置模块。

**拿到预构建 ZIP** 后先完整解压，在 Windows 双击 `Start-Queue-Studio.cmd`。也可以在项目根目录运行以下命令。

```sh
node server/main.ts --demo --open
```

**从源码构建** 时先安装开发依赖。

```sh
npm ci
npm run build
npm run demo
```

浏览器打开 [本机控制台](http://127.0.0.1:4617/)。第一次初始化会创建三个工作流。带 `--demo` 时还会各提交一次，重启沿用原有数据。想从头演示，可传入新的 `--db data/second-demo.sqlite`。

1. 打开「接口耗时分析」。读取 240 条合成访问记录，保留 221 条成功请求，按区域和接口分别计算均值，合并为 9 行。区域分支的首次失败会自动重试。
2. 点击「执行时间线」。橙色块是触发重试的尝试。再点「按耗时降序」，导出它的 CSV。
3. 打开「异常处理」里的「故障恢复演练」。查看错误，点击「排除模拟故障并续跑」。已成功的区域统计保留第 1 轮结果，失败的状态码统计和被跳过的合并节点进入第 2 轮。
4. 打开「工作流」编辑任一模板，选择上游后添加节点。点击「试算所选节点」预览当前分支，再保存新版本。试算忽略定时与故障注入。

![按节点查看每一次尝试的执行时间线](docs/timeline.png)

## 用自己的数据做一次回归分析

仓库中的 [演示工作流](examples/ci-workflow.json) 内嵌了 [第一批测试报告](examples/ci-baseline.csv)。全程可以离线复现。

1. 在「工作流 → 导入工作流」选择 `examples/ci-workflow.json`，保存并运行。
2. 回到同一工作流的编辑页，点击「输入数据 → 导入文件」，选择 [第二批报告](examples/ci-current.csv)。再次保存并运行。
3. 在第二次运行详情点击「对比运行」。选择节点「读取测试报告」，按唯一列 `case_id` 对齐。应看到 1 条新增、1 条移除、2 条修改和 5 条不变。
4. 选择节点「模块平均耗时」，按 `key` 对齐。UI 模块的平均值由 423.5 ms 变为 583 ms，定位到 T-002 从 332 ms 增至 651 ms。

![可视化编辑器和本地试算](docs/workflow.png)

### 数据处理规则

| 节点 | 行为 |
| --- | --- |
| 读取数据 | UTF-8 CSV 的首行是表头，单元格按文本读取。JSON 使用扁平对象数组 |
| 清理空格、去重 | 去除字符串首尾空白，或按一个字段保留首次出现的行 |
| 筛选行 | 文本相等、不等、包含、非空和数值大小比较 |
| 分组聚合 | 计数、求和、均值、最大值、最小值，输出 `dimension`、`key`、`rows`、`value` |
| 排序、取前几行 | 数字型文本可按数值排序，再截取前 N 行 |
| 合并分支、原样传递 | 按上游顺序纵向拼接，或维持上游内容不变 |

数值聚合最多保留 4 位小数。缺少数值或混入非数值会让该节点失败。CSV 导出会给疑似表格公式的文本加前导单引号，保留原始类型请导出 JSON。

## 也能用命令行

```sh
# 当前数据库的示例工作流 1，输出 JSON 到标准输出
node scripts/submit.ts --flow 1 --step sorted --key report-001

# 相同请求键复用同一运行，下载格式可以改变
node scripts/submit.ts --flow 1 --step sorted --key report-001 --format csv > result.csv
```

运行编号和幂等键写到标准错误。工作流有多个终点时必须指定 `--step`。用 `--version` 检查调用时的版本。客户端超时只结束等待，服务端继续执行。所有接口与示例见 [本地 API](docs/API.md)。

## 运行模式

| 命令或选项 | 用途 |
| --- | --- |
| `node server/main.ts` | 同一进程提供网页、API 和调度器 |
| `--server-only` | 只提供控制台和 API |
| `--worker` | 只领取并执行数据库中的任务，适合再开几个独立进程 |
| `--db data/team.sqlite` | 选择数据库。同一工作区的所有进程必须指向同一台机器的同一文件 |
| `--port 0` | 自动选择本机可用端口，最终地址打印到终端 |
| `--idle-minutes 60` | 可选的预览清理。无网页连接或请求且没有排队、运行或启用的计划时，到时退出。默认一直运行 |

```sh
# 终端 A
node server/main.ts --server-only --db data/lab.sqlite --demo
# 终端 B 和 C 各运行一次
node server/main.ts --worker --db data/lab.sqlite
```

进程退出可按 Ctrl+C。中断执行中的节点会消耗一次尝试，剩余重试次数不足时需要人工续跑。若没有工作进程在线，队列会保留。定时计划只在工作进程运行时触发。

## 边界和存储

- 面向可信的单机环境，只监听 `127.0.0.1`。未提供账号、租户隔离、TLS 或远程访问控制。避免反向代理到公网。
- 每个工作流 1 至 16 个节点，仅一个输入。最多 5,000 行、64 列，定义总大小 1 MB，每步输出 2 MB。只支持内置操作，不执行上传的代码。
- 默认数据库为 `data/workspace.sqlite`。输入、历史版本、事件和完整输出保存在本地，当前没有自动清理。备份前关闭所有进程，连同同名 WAL 文件一起保存。分享导出的工作流前检查其中的输入数据。
- SQLite 负责单机事务。进程崩溃可能让节点重新执行，旧租约不能覆盖新结果。没有对远程副作用提供恰好一次的保证。
- 定时计划固定版本、以秒为周期，最短 30 秒。错过的周期合并为一次。当前实现按计划避免相邻触发重叠，手动提交和人工续跑独立计算。

## 开发与验证

```sh
npm ci
npm run format:check
npm run build
npm test
npm run test:browser
npm run bench
python scripts/release.py
```

浏览器测试使用本机 Chrome、Edge 或 Chromium。若未自动找到，设置环境变量 `CHROME_PATH` 指向可执行文件。ZIP 构建脚本使用 Python 3.10+ 标准库，产物位于 `dist/`。源码仓库忽略 `public/`，构建生成的页面随 ZIP 提供。

- [调度设计与失效场景](docs/ARCHITECTURE.md)
- [测试、性能记录与复现](docs/VALIDATION.md)
- [接口和命令行](docs/API.md)
- [贡献说明](docs/CONTRIBUTING.md)

## 许可

采用 [MIT](LICENSE) 许可。预构建界面包含 Vue 和 Lucide，许可文本见 [第三方声明](THIRD_PARTY_NOTICES.txt)。
